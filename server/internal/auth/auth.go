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
	"net/http"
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
)

type ctxKey string

const adminUserKey ctxKey = "liuxia_admin_user"

type failBucket struct {
	count   int
	resetAt time.Time
}

type Manager struct {
	db      *store.DB
	secret  []byte
	mu      sync.Mutex
	failed  map[string]*failBucket
	revoked map[string]time.Time
}

func NewManager(db *store.DB, secret []byte) *Manager {
	return &Manager{
		db:      db,
		secret:  append([]byte(nil), secret...),
		failed:  make(map[string]*failBucket),
		revoked: make(map[string]time.Time),
	}
}

func (m *Manager) EnsureAdmin(ctx context.Context, username, password string) (string, bool, error) {
	if strings.TrimSpace(username) == "" {
		username = "admin"
	}
	var existing int
	err := m.db.SQL().QueryRowContext(ctx, `SELECT COUNT(*) FROM admin_users WHERE username = ?;`, username).Scan(&existing)
	if err != nil {
		return "", false, err
	}
	if existing > 0 {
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
	err := m.db.SQL().QueryRowContext(
		ctx,
		`SELECT password_hash FROM admin_users WHERE username = ?;`,
		username,
	).Scan(&hash)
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

	return m.issueToken(username)
}

func (m *Manager) issueToken(username string) (string, error) {
	nonce := make([]byte, 12)
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	exp := time.Now().UTC().Add(sessionTTL).Unix()
	payload := username + "|" + strconv.FormatInt(exp, 10) + "|" + hex.EncodeToString(nonce)
	sig := m.sign(payload)
	return base64.RawURLEncoding.EncodeToString([]byte(payload)) + "." + sig, nil
}

func (m *Manager) VerifySession(token string) (string, error) {
	if token == "" {
		return "", ErrInvalidSession
	}
	parts := strings.Split(token, ".")
	if len(parts) != 2 {
		return "", ErrInvalidSession
	}
	rawPayload, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return "", ErrInvalidSession
	}
	payload := string(rawPayload)
	expectedSig := m.sign(payload)
	if !hmac.Equal([]byte(parts[1]), []byte(expectedSig)) {
		return "", ErrInvalidSession
	}
	fields := strings.Split(payload, "|")
	if len(fields) != 3 {
		return "", ErrInvalidSession
	}
	expUnix, err := strconv.ParseInt(fields[1], 10, 64)
	if err != nil || time.Now().UTC().Unix() > expUnix {
		return "", ErrInvalidSession
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	if _, isRevoked := m.revoked[token]; isRevoked {
		return "", ErrInvalidSession
	}
	return fields[0], nil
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
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cookie, err := r.Cookie(SessionCookieName)
		if err != nil {
			http.Error(w, `{"error":"未登录或会话已过期"}`, http.StatusUnauthorized)
			return
		}
		user, err := m.VerifySession(cookie.Value)
		if err != nil {
			http.Error(w, `{"error":"未登录或会话已过期"}`, http.StatusUnauthorized)
			return
		}
		ctx := context.WithValue(r.Context(), adminUserKey, user)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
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
