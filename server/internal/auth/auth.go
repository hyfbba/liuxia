package auth

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/bcrypt"

	"github.com/liuxia/server/internal/store"
)

const (
	SessionCookieName = "liuxia_admin_session"
	sessionTTL        = 24 * time.Hour
	maxLoginFailures  = 5
	rateLimitWindow   = 15 * time.Minute
)

var (
	ErrInvalidCredentials = errors.New("invalid credentials")
	ErrRateLimited        = errors.New("too many login attempts")
	ErrInvalidSession     = errors.New("invalid session")
	ErrInvalidUsername    = errors.New("用户名需为 3~32 位字母、数字、下划线或短横线")
	ErrWeakPassword       = errors.New("新密码长度至少需要 8 位")
	ErrPasswordTooLong    = errors.New("新密码长度不能超过 72 字节")
	ErrUsernameTaken      = errors.New("该管理员用户名已存在")

	validUsernameRegexp = regexp.MustCompile(`^[a-zA-Z0-9._-]{3,32}$`)
)

type ctxKey string

const adminUserKey ctxKey = "liuxia_admin_user"

type failBucket struct {
	count   int
	resetAt time.Time
}

type ActiveSession struct {
	ID         string `json:"id"`
	Username   string `json:"username"`
	IP         string `json:"ip"`
	LastSeenAt string `json:"lastSeenAt"`
	ExpiresAt  string `json:"expiresAt"`
}

type SessionSummary struct {
	Username     string          `json:"username"`
	TokenVersion int64           `json:"tokenVersion"`
	LastLoginAt  string          `json:"lastLoginAt"`
	ActiveCount  int             `json:"activeCount"`
	Sessions     []ActiveSession `json:"sessions"`
}

type activeSessionEntry struct {
	username  string
	ip        string
	tokenVer  int64
	lastSeen  time.Time
	expiresAt time.Time
}

type Manager struct {
	db      *store.DB
	secret  []byte
	mu      sync.Mutex
	failed  map[string]*failBucket
	revoked map[string]time.Time
	active  map[string]activeSessionEntry
}

func NewManager(db *store.DB, secret []byte) *Manager {
	return &Manager{
		db:      db,
		secret:  append([]byte(nil), secret...),
		failed:  make(map[string]*failBucket),
		revoked: make(map[string]time.Time),
		active:  make(map[string]activeSessionEntry),
	}
}

func (m *Manager) EnsureAdmin(ctx context.Context, username, password string) (string, bool, error) {
	if strings.TrimSpace(username) == "" {
		username = "admin"
	}
	var totalAdmins int
	if err := m.db.SQL().QueryRowContext(ctx, `SELECT COUNT(*) FROM admin_users;`).Scan(&totalAdmins); err != nil {
		return "", false, err
	}
	if totalAdmins > 0 {
		return "", false, nil
	}

	generated := password
	if strings.TrimSpace(generated) == "" {
		buf := make([]byte, 18)
		if _, err := rand.Read(buf); err != nil {
			return "", false, err
		}
		generated = base64.RawURLEncoding.EncodeToString(buf)
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(generated), bcrypt.DefaultCost)
	if err != nil {
		return "", false, err
	}
	now := time.Now().UTC().Format(time.RFC3339)
	if _, err := m.db.SQL().ExecContext(
		ctx,
		`INSERT INTO admin_users (username, password_hash, created_at, last_login_at) VALUES (?, ?, ?, '');`,
		username, string(hash), now,
	); err != nil {
		return "", false, err
	}
	return generated, true, nil
}

func (m *Manager) Login(ctx context.Context, username, password, clientIP string) (string, error) {
	if m.isRateLimited(clientIP) {
		return "", ErrRateLimited
	}

	var hash string
	var tokenVer int64
	err := m.db.SQL().QueryRowContext(
		ctx,
		`SELECT password_hash, token_version FROM admin_users WHERE username = ?;`,
		username,
	).Scan(&hash, &tokenVer)
	if errors.Is(err, sql.ErrNoRows) {
		m.recordFailure(clientIP)
		return "", ErrInvalidCredentials
	}
	if err != nil {
		return "", err
	}

	if err := bcrypt.CompareHashAndPassword([]byte(hash), []byte(password)); err != nil {
		m.recordFailure(clientIP)
		return "", ErrInvalidCredentials
	}

	m.clearFailure(clientIP)
	now := time.Now().UTC().Format(time.RFC3339)
	_, _ = m.db.SQL().ExecContext(ctx, `UPDATE admin_users SET last_login_at = ? WHERE username = ?;`, now, username)
	_ = m.RecordAudit(ctx, username, "admin.login", username, map[string]any{"status": "ok"}, clientIP)

	tok, err := m.issueToken(username, tokenVer)
	if err != nil {
		return "", err
	}
	m.trackActiveSession(tok, username, clientIP, tokenVer)
	return tok, nil
}

func (m *Manager) UpdateCredentials(
	ctx context.Context,
	currentUsername, currentPassword, newUsername, newPassword, oldToken, clientIP string,
) (string, string, error) {
	var hash string
	var tokenVer int64
	err := m.db.SQL().QueryRowContext(
		ctx,
		`SELECT password_hash, token_version FROM admin_users WHERE username = ?;`,
		currentUsername,
	).Scan(&hash, &tokenVer)
	if errors.Is(err, sql.ErrNoRows) {
		return "", "", ErrInvalidCredentials
	}
	if err != nil {
		return "", "", err
	}
	if err := bcrypt.CompareHashAndPassword([]byte(hash), []byte(currentPassword)); err != nil {
		return "", "", ErrInvalidCredentials
	}

	targetUser := strings.TrimSpace(newUsername)
	if targetUser == "" {
		targetUser = currentUsername
	}
	if !validUsernameRegexp.MatchString(targetUser) {
		return "", "", ErrInvalidUsername
	}
	if targetUser != currentUsername {
		var exists int
		if err := m.db.SQL().QueryRowContext(ctx, `SELECT COUNT(*) FROM admin_users WHERE username = ?;`, targetUser).Scan(&exists); err != nil {
			return "", "", err
		}
		if exists > 0 {
			return "", "", ErrUsernameTaken
		}
	}

	targetHash := hash
	passwordChanged := false
	if newPassword != "" {
		if len([]rune(newPassword)) < 8 {
			return "", "", ErrWeakPassword
		}
		if len(newPassword) > 72 {
			return "", "", ErrPasswordTooLong
		}
		b, err := bcrypt.GenerateFromPassword([]byte(newPassword), bcrypt.DefaultCost)
		if err != nil {
			return "", "", err
		}
		targetHash = string(b)
		passwordChanged = true
	}

	nextVer := tokenVer + 1
	if _, err := m.db.SQL().ExecContext(
		ctx,
		`UPDATE admin_users SET username = ?, password_hash = ?, token_version = ? WHERE username = ?;`,
		targetUser, targetHash, nextVer, currentUsername,
	); err != nil {
		return "", "", err
	}

	if oldToken != "" {
		m.RevokeSession(oldToken)
	}
	_ = m.RecordAudit(ctx, targetUser, "admin.credentials.update", targetUser, map[string]any{
		"usernameChanged": targetUser != currentUsername,
		"passwordChanged": passwordChanged,
	}, clientIP)

	freshToken, err := m.issueToken(targetUser, nextVer)
	if err != nil {
		return "", "", err
	}
	m.clearUserActiveSessions(currentUsername)
	m.clearUserActiveSessions(targetUser)
	m.trackActiveSession(freshToken, targetUser, clientIP, nextVer)
	return freshToken, targetUser, nil
}

func (m *Manager) SessionInfo(ctx context.Context, username string) (SessionSummary, error) {
	var out SessionSummary
	out.Username = username
	out.Sessions = []ActiveSession{}
	if err := m.db.SQL().QueryRowContext(
		ctx,
		`SELECT token_version, last_login_at FROM admin_users WHERE username = ?;`,
		username,
	).Scan(&out.TokenVersion, &out.LastLoginAt); err != nil {
		return out, err
	}

	now := time.Now().UTC()
	m.mu.Lock()
	for id, entry := range m.active {
		if now.After(entry.expiresAt) {
			delete(m.active, id)
			continue
		}
		if entry.username == username && entry.tokenVer == out.TokenVersion {
			out.Sessions = append(out.Sessions, ActiveSession{
				ID:         id,
				Username:   entry.username,
				IP:         entry.ip,
				LastSeenAt: entry.lastSeen.Format(time.RFC3339),
				ExpiresAt:  entry.expiresAt.Format(time.RFC3339),
			})
		}
	}
	m.mu.Unlock()
	out.ActiveCount = len(out.Sessions)
	return out, nil
}

func (m *Manager) RevokeOtherSessions(ctx context.Context, username, currentToken, clientIP string) (string, int64, error) {
	var tokenVer int64
	if err := m.db.SQL().QueryRowContext(
		ctx,
		`SELECT token_version FROM admin_users WHERE username = ?;`,
		username,
	).Scan(&tokenVer); err != nil {
		return "", 0, err
	}
	nextVer := tokenVer + 1
	if _, err := m.db.SQL().ExecContext(
		ctx,
		`UPDATE admin_users SET token_version = ? WHERE username = ?;`,
		nextVer, username,
	); err != nil {
		return "", 0, err
	}
	if currentToken != "" {
		m.RevokeSession(currentToken)
	}
	m.clearUserActiveSessions(username)
	freshToken, err := m.issueToken(username, nextVer)
	if err != nil {
		return "", 0, err
	}
	m.trackActiveSession(freshToken, username, clientIP, nextVer)
	_ = m.RecordAudit(ctx, username, "admin.sessions.revoke_others", username, map[string]any{"tokenVersion": nextVer}, clientIP)
	return freshToken, nextVer, nil
}

func sessionHashID(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:6])
}

// SessionID returns the stable masked identifier for a session token so UI can highlight the current browser.
func SessionID(token string) string {
	if strings.TrimSpace(token) == "" {
		return ""
	}
	return sessionHashID(token)
}

func (m *Manager) trackActiveSession(token, username, ip string, tokenVer int64) {
	m.trackActiveSessionWithExp(token, username, ip, tokenVer, time.Now().UTC().Add(sessionTTL))
}

func (m *Manager) trackActiveSessionWithExp(token, username, ip string, tokenVer int64, expAt time.Time) {
	if token == "" {
		return
	}
	id := sessionHashID(token)
	now := time.Now().UTC()
	m.mu.Lock()
	if len(m.active) > 256 {
		for k, v := range m.active {
			if now.After(v.expiresAt) {
				delete(m.active, k)
			}
		}
	}
	if prev, ok := m.active[id]; ok && !prev.expiresAt.IsZero() && prev.expiresAt.Before(expAt) {
		expAt = prev.expiresAt
	}
	m.active[id] = activeSessionEntry{
		username:  username,
		ip:        ip,
		tokenVer:  tokenVer,
		lastSeen:  now,
		expiresAt: expAt,
	}
	m.mu.Unlock()
}

func (m *Manager) clearUserActiveSessions(username string) {
	m.mu.Lock()
	for id, entry := range m.active {
		if entry.username == username {
			delete(m.active, id)
		}
	}
	m.mu.Unlock()
}

func (m *Manager) issueToken(username string, tokenVersion int64) (string, error) {
	nonce := make([]byte, 12)
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	exp := time.Now().UTC().Add(sessionTTL).Unix()
	payload := username + "|" + strconv.FormatInt(exp, 10) + "|" + hex.EncodeToString(nonce) + "|" + strconv.FormatInt(tokenVersion, 10)
	sig := m.sign(payload)
	return base64.RawURLEncoding.EncodeToString([]byte(payload)) + "." + sig, nil
}

func (m *Manager) verifySessionDetails(token string) (string, int64, time.Time, error) {
	if token == "" {
		return "", 0, time.Time{}, ErrInvalidSession
	}
	parts := strings.Split(token, ".")
	if len(parts) != 2 {
		return "", 0, time.Time{}, ErrInvalidSession
	}
	rawPayload, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return "", 0, time.Time{}, ErrInvalidSession
	}
	payload := string(rawPayload)
	expectedSig := m.sign(payload)
	if !hmac.Equal([]byte(parts[1]), []byte(expectedSig)) {
		return "", 0, time.Time{}, ErrInvalidSession
	}
	fields := strings.Split(payload, "|")
	if len(fields) != 3 && len(fields) != 4 {
		return "", 0, time.Time{}, ErrInvalidSession
	}
	expUnix, err := strconv.ParseInt(fields[1], 10, 64)
	if err != nil || time.Now().UTC().Unix() > expUnix {
		return "", 0, time.Time{}, ErrInvalidSession
	}
	expAt := time.Unix(expUnix, 0).UTC()

	m.mu.Lock()
	if _, isRevoked := m.revoked[token]; isRevoked {
		m.mu.Unlock()
		return "", 0, time.Time{}, ErrInvalidSession
	}
	m.mu.Unlock()

	username := fields[0]
	var dbVer int64
	if err := m.db.SQL().QueryRow(`SELECT token_version FROM admin_users WHERE username = ?;`, username).Scan(&dbVer); err != nil {
		return "", 0, time.Time{}, ErrInvalidSession
	}
	if len(fields) == 4 {
		tokVer, err := strconv.ParseInt(fields[3], 10, 64)
		if err != nil || tokVer != dbVer {
			return "", 0, time.Time{}, ErrInvalidSession
		}
	} else if dbVer > 1 {
		return "", 0, time.Time{}, ErrInvalidSession
	}
	return username, dbVer, expAt, nil
}

func (m *Manager) VerifySession(token string) (string, error) {
	user, _, _, err := m.verifySessionDetails(token)
	return user, err
}

func (m *Manager) RevokeSession(token string) {
	if token == "" {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now().UTC()
	for k, exp := range m.revoked {
		if now.After(exp) {
			delete(m.revoked, k)
		}
	}
	m.revoked[token] = now.Add(sessionTTL)
	delete(m.active, sessionHashID(token))
}

func (m *Manager) RecordAudit(ctx context.Context, adminUser, action, target string, detail any, ip string) error {
	detailBytes, err := json.Marshal(detail)
	if err != nil {
		detailBytes = []byte("{}")
	}
	_, err = m.db.SQL().ExecContext(
		ctx,
		`INSERT INTO audit_logs (admin_user, action, target, detail_json, ip, created_at) VALUES (?, ?, ?, ?, ?, ?);`,
		adminUser, action, target, string(detailBytes), ip, time.Now().UTC().Format(time.RFC3339),
	)
	return err
}

func (m *Manager) Middleware(next http.Handler) http.Handler {
	return m.MiddlewareWithIP(nil)(next)
}

func (m *Manager) MiddlewareWithIP(ipExtractor func(*http.Request) string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			cookie, err := r.Cookie(SessionCookieName)
			if err != nil {
				w.Header().Set("Content-Type", "application/json; charset=utf-8")
				w.WriteHeader(http.StatusUnauthorized)
				_, _ = w.Write([]byte(`{"error":"未登录或会话已过期"}`))
				return
			}
			user, dbVer, expAt, err := m.verifySessionDetails(cookie.Value)
			if err != nil {
				w.Header().Set("Content-Type", "application/json; charset=utf-8")
				w.WriteHeader(http.StatusUnauthorized)
				_, _ = w.Write([]byte(`{"error":"未登录或会话已过期"}`))
				return
			}
			var ip string
			if ipExtractor != nil {
				ip = strings.TrimSpace(ipExtractor(r))
			}
			if ip == "" {
				host, _, splitErr := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
				if splitErr == nil && host != "" {
					ip = host
				} else {
					ip = strings.TrimSpace(r.RemoteAddr)
				}
			}
			m.trackActiveSessionWithExp(cookie.Value, user, ip, dbVer, expAt)
			ctx := context.WithValue(r.Context(), adminUserKey, user)
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
}

func AdminUserFromContext(ctx context.Context) string {
	if v, ok := ctx.Value(adminUserKey).(string); ok {
		return v
	}
	return ""
}

func (m *Manager) sign(payload string) string {
	mac := hmac.New(sha256.New, m.secret)
	mac.Write([]byte(payload))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func (m *Manager) isRateLimited(ip string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	b, ok := m.failed[ip]
	if !ok {
		return false
	}
	if time.Now().After(b.resetAt) {
		delete(m.failed, ip)
		return false
	}
	return b.count >= maxLoginFailures
}

func (m *Manager) recordFailure(ip string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now()
	if len(m.failed) > 256 {
		for k, v := range m.failed {
			if now.After(v.resetAt) {
				delete(m.failed, k)
			}
		}
	}
	b, ok := m.failed[ip]
	if !ok || now.After(b.resetAt) {
		m.failed[ip] = &failBucket{count: 1, resetAt: now.Add(rateLimitWindow)}
		return
	}
	b.count++
}

func (m *Manager) clearFailure(ip string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.failed, ip)
}
