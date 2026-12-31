package security

import (
	"context"
	"database/sql"
	"errors"
	"net"
	"strings"
	"sync"
	"time"

	"github.com/liuxia/server/internal/store"
)

var (
	ErrInvalidIP = errors.New("请输入合法的 IPv4/IPv6 地址、CIDR 网段（如 123.6.49.0/24）或设备标识（device:设备ID）")
	ErrNotFound  = errors.New("未找到该封禁记录")
)

type BlockedIP struct {
	ID        int64  `json:"id"`
	IP        string `json:"ip"`
	Reason    string `json:"reason"`
	HitCount  int64  `json:"hitCount"`
	LastHitAt string `json:"lastHitAt"`
	ExpiresAt string `json:"expiresAt"`
	CreatedAt string `json:"createdAt"`
	Expired   bool   `json:"expired"`
	IsCIDR    bool   `json:"isCidr"`
	IsDevice  bool   `json:"isDevice"`
}

type cachedBlock struct {
	id        int64
	expiresAt time.Time
}

type cachedCIDR struct {
	id        int64
	rule      string
	ipNet     *net.IPNet
	expiresAt time.Time
}

type BlocklistService struct {
	db      *store.DB
	mu      sync.RWMutex
	exact   map[string]cachedBlock
	devices map[string]cachedBlock
	cidrs   []cachedCIDR
}

func NewBlocklistService(db *store.DB) *BlocklistService {
	svc := &BlocklistService{
		db:      db,
		exact:   make(map[string]cachedBlock),
		devices: make(map[string]cachedBlock),
	}
	svc.reloadCache()
	return svc
}

// NormalizeDeviceID validates a client/visitor device identifier (4..64 safe ASCII chars).
func NormalizeDeviceID(raw string) (string, bool) {
	s := strings.TrimSpace(raw)
	if strings.HasPrefix(strings.ToLower(s), "device:") {
		s = strings.TrimSpace(s[len("device:"):])
	}
	if len(s) < 4 || len(s) > 64 {
		return "", false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		ok := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '-' || c == '.'
		if !ok {
			return "", false
		}
	}
	return s, true
}

// ExtractDeviceRuleID returns the bare device ID if raw is a "device:<id>" rule.
func ExtractDeviceRuleID(raw string) (string, bool) {
	s := strings.TrimSpace(raw)
	if !strings.HasPrefix(strings.ToLower(s), "device:") {
		return "", false
	}
	return NormalizeDeviceID(s)
}

func NormalizeIP(raw string) (string, bool) {
	s := strings.TrimSpace(raw)
	if host, _, err := net.SplitHostPort(s); err == nil {
		s = host
	}
	s = strings.Trim(s, "[]")
	parsed := net.ParseIP(s)
	if parsed == nil || parsed.IsLoopback() || parsed.IsUnspecified() {
		return "", false
	}
	return parsed.String(), true
}

// NormalizeRule accepts a single IPv4/IPv6 address, a CIDR prefix (e.g. 123.6.49.0/24 or 2409:8900::/64),
// or a device-ID rule ("device:<id>").
// Single-host CIDRs (/32 or /128) collapse to single IPs; loopback, unspecified, and dangerously broad prefixes (< /8 IPv4 or < /16 IPv6) are rejected.
func NormalizeRule(raw string) (string, *net.IPNet, bool, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", nil, false, ErrInvalidIP
	}
	if strings.HasPrefix(strings.ToLower(s), "device:") {
		devID, ok := NormalizeDeviceID(s)
		if !ok {
			return "", nil, false, ErrInvalidIP
		}
		return "device:" + devID, nil, false, nil
	}
	if strings.Contains(s, "/") {
		_, ipNet, err := net.ParseCIDR(s)
		if err != nil || ipNet == nil {
			return "", nil, false, ErrInvalidIP
		}
		ones, bits := ipNet.Mask.Size()
		if bits == 32 {
			if ones < 8 {
				return "", nil, false, ErrInvalidIP
			}
			if ones == 32 {
				ip, ok := NormalizeIP(ipNet.IP.String())
				if !ok {
					return "", nil, false, ErrInvalidIP
				}
				return ip, nil, false, nil
			}
		} else if bits == 128 {
			if ones < 16 {
				return "", nil, false, ErrInvalidIP
			}
			if ones == 128 {
				ip, ok := NormalizeIP(ipNet.IP.String())
				if !ok {
					return "", nil, false, ErrInvalidIP
				}
				return ip, nil, false, nil
			}
		} else {
			return "", nil, false, ErrInvalidIP
		}
		if ipNet.IP.IsLoopback() || ipNet.IP.IsUnspecified() ||
			ipNet.Contains(net.ParseIP("127.0.0.1")) || ipNet.Contains(net.ParseIP("::1")) {
			return "", nil, false, ErrInvalidIP
		}
		return ipNet.String(), ipNet, true, nil
	}

	ip, ok := NormalizeIP(s)
	if !ok {
		return "", nil, false, ErrInvalidIP
	}
	return ip, nil, false, nil
}

// MatchesRule reports whether candidateIP matches a normalized or raw single-IP or CIDR rule.
// Device-ID rules ("device:<id>") never match an IP address.
func MatchesRule(rule, candidateIP string) bool {
	if _, isDev := ExtractDeviceRuleID(rule); isDev {
		return false
	}
	candStr, ok := NormalizeIP(candidateIP)
	if !ok {
		return false
	}
	canonical, ipNet, isCIDR, err := NormalizeRule(rule)
	if err != nil {
		return false
	}
	if isCIDR && ipNet != nil {
		parsed := net.ParseIP(candStr)
		return parsed != nil && ipNet.Contains(parsed)
	}
	return canonical == candStr
}

func (s *BlocklistService) reloadCache() {
	rows, err := s.db.SQL().Query(`SELECT id, ip, expires_at FROM ip_blocklist;`)
	if err != nil {
		return
	}
	defer rows.Close()
	nextExact := make(map[string]cachedBlock)
	nextDevices := make(map[string]cachedBlock)
	nextCIDRs := make([]cachedCIDR, 0)
	now := time.Now().UTC()
	for rows.Next() {
		var id int64
		var rawRule, expStr string
		if err := rows.Scan(&id, &rawRule, &expStr); err != nil {
			continue
		}
		var exp time.Time
		if expStr != "" {
			if t, e := time.Parse(time.RFC3339, expStr); e == nil {
				if now.After(t) {
					continue
				}
				exp = t
			}
		}
		canonical, ipNet, isCIDR, normErr := NormalizeRule(rawRule)
		if normErr != nil {
			continue
		}
		if devID, isDev := ExtractDeviceRuleID(canonical); isDev {
			nextDevices[devID] = cachedBlock{id: id, expiresAt: exp}
		} else if isCIDR && ipNet != nil {
			nextCIDRs = append(nextCIDRs, cachedCIDR{
				id:        id,
				rule:      canonical,
				ipNet:     ipNet,
				expiresAt: exp,
			})
		} else {
			nextExact[canonical] = cachedBlock{id: id, expiresAt: exp}
		}
	}
	s.mu.Lock()
	s.exact = nextExact
	s.devices = nextDevices
	s.cidrs = nextCIDRs
	s.mu.Unlock()
}

func (s *BlocklistService) matchID(rawIP string) (int64, bool) {
	if s == nil {
		return 0, false
	}
	ipStr, ok := NormalizeIP(rawIP)
	if !ok {
		return 0, false
	}
	now := time.Now().UTC()

	s.mu.RLock()
	entry, foundExact := s.exact[ipStr]
	if foundExact {
		s.mu.RUnlock()
		if !entry.expiresAt.IsZero() && now.After(entry.expiresAt) {
			s.mu.Lock()
			if cur, exists := s.exact[ipStr]; exists && cur.id == entry.id {
				delete(s.exact, ipStr)
			}
			s.mu.Unlock()
		} else {
			return entry.id, true
		}
		s.mu.RLock()
	}

	var parsedIP net.IP
	var matchedID int64
	hasExpiredCIDR := false
	if len(s.cidrs) > 0 {
		parsedIP = net.ParseIP(ipStr)
		for _, c := range s.cidrs {
			if !c.expiresAt.IsZero() && now.After(c.expiresAt) {
				hasExpiredCIDR = true
				continue
			}
			if parsedIP != nil && c.ipNet.Contains(parsedIP) {
				matchedID = c.id
				break
			}
		}
	}
	s.mu.RUnlock()

	if hasExpiredCIDR {
		s.pruneExpiredCacheLocked(now)
	}
	if matchedID > 0 {
		return matchedID, true
	}
	return 0, false
}

func (s *BlocklistService) matchDeviceID(rawID string) (int64, bool) {
	if s == nil {
		return 0, false
	}
	devID, ok := NormalizeDeviceID(rawID)
	if !ok {
		return 0, false
	}
	now := time.Now().UTC()
	s.mu.RLock()
	entry, found := s.devices[devID]
	s.mu.RUnlock()
	if !found {
		return 0, false
	}
	if !entry.expiresAt.IsZero() && now.After(entry.expiresAt) {
		s.mu.Lock()
		if cur, exists := s.devices[devID]; exists && cur.id == entry.id {
			delete(s.devices, devID)
		}
		s.mu.Unlock()
		return 0, false
	}
	return entry.id, true
}

func (s *BlocklistService) pruneExpiredCacheLocked(now time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for k, v := range s.exact {
		if !v.expiresAt.IsZero() && now.After(v.expiresAt) {
			delete(s.exact, k)
		}
	}
	for k, v := range s.devices {
		if !v.expiresAt.IsZero() && now.After(v.expiresAt) {
			delete(s.devices, k)
		}
	}
	kept := s.cidrs[:0]
	for _, c := range s.cidrs {
		if c.expiresAt.IsZero() || !now.After(c.expiresAt) {
			kept = append(kept, c)
		}
	}
	s.cidrs = kept
}

func (s *BlocklistService) recordHitAsync(matchedID int64) {
	nowStr := time.Now().UTC().Format(time.RFC3339)
	go func(id int64, ts string) {
		_, _ = s.db.SQL().Exec(`UPDATE ip_blocklist SET hit_count = hit_count + 1, last_hit_at = ? WHERE id = ?;`, ts, id)
	}(matchedID, nowStr)
}

// IsBlocked checks if rawIP matches any active exact-IP or CIDR block rule and increments hit counter asynchronously.
func (s *BlocklistService) IsBlocked(rawIP string) bool {
	matchedID, blocked := s.matchID(rawIP)
	if !blocked {
		return false
	}
	s.recordHitAsync(matchedID)
	return true
}

// IsDeviceBlocked checks whether any of the provided device/visitor IDs matches an active device block rule.
func (s *BlocklistService) IsDeviceBlocked(deviceIDs ...string) bool {
	if s == nil {
		return false
	}
	for _, raw := range deviceIDs {
		if matchedID, blocked := s.matchDeviceID(raw); blocked {
			s.recordHitAsync(matchedID)
			return true
		}
	}
	return false
}

// Check evaluates whether rawIP would be blocked right now without mutating hit counters.
func (s *BlocklistService) Check(ctx context.Context, rawIP string) (*BlockedIP, bool) {
	matchedID, blocked := s.matchID(rawIP)
	if !blocked {
		return nil, false
	}
	return s.loadRuleByID(ctx, matchedID), true
}

// CheckDevice evaluates whether rawDeviceID would be blocked right now without mutating hit counters.
func (s *BlocklistService) CheckDevice(ctx context.Context, rawDeviceID string) (*BlockedIP, bool) {
	matchedID, blocked := s.matchDeviceID(rawDeviceID)
	if !blocked {
		return nil, false
	}
	return s.loadRuleByID(ctx, matchedID), true
}

func (s *BlocklistService) loadRuleByID(ctx context.Context, matchedID int64) *BlockedIP {
	var item BlockedIP
	err := s.db.SQL().QueryRowContext(
		ctx,
		`SELECT id, ip, reason, hit_count, last_hit_at, expires_at, created_at FROM ip_blocklist WHERE id = ?;`,
		matchedID,
	).Scan(&item.ID, &item.IP, &item.Reason, &item.HitCount, &item.LastHitAt, &item.ExpiresAt, &item.CreatedAt)
	if err != nil {
		return &BlockedIP{ID: matchedID}
	}
	_, isDev := ExtractDeviceRuleID(item.IP)
	item.IsDevice = isDev
	item.IsCIDR = !isDev && strings.Contains(item.IP, "/")
	item.Expired = false
	return &item
}

func (s *BlocklistService) Add(ctx context.Context, rawRule, reason string, ttlHours int) (BlockedIP, error) {
	canonical, ipNet, isCIDR, err := NormalizeRule(rawRule)
	if err != nil {
		return BlockedIP{}, err
	}
	devID, isDevice := ExtractDeviceRuleID(canonical)
	reason = strings.TrimSpace(reason)
	if r := []rune(reason); len(r) > 200 {
		reason = string(r[:200])
	}
	if reason == "" {
		reason = "管理员手动封禁"
	}
	now := time.Now().UTC()
	expStr := ""
	var expTime time.Time
	if ttlHours > 0 {
		if ttlHours > 24*365 {
			ttlHours = 24 * 365
		}
		expTime = now.Add(time.Duration(ttlHours) * time.Hour)
		expStr = expTime.Format(time.RFC3339)
	}
	nowStr := now.Format(time.RFC3339)
	_, err = s.db.SQL().ExecContext(
		ctx,
		`INSERT INTO ip_blocklist (ip, reason, hit_count, last_hit_at, expires_at, created_at)
		 VALUES (?, ?, 0, '', ?, ?)
		 ON CONFLICT(ip) DO UPDATE SET reason = excluded.reason, expires_at = excluded.expires_at;`,
		canonical, reason, expStr, nowStr,
	)
	if err != nil {
		return BlockedIP{}, err
	}
	var item BlockedIP
	err = s.db.SQL().QueryRowContext(
		ctx,
		`SELECT id, ip, reason, hit_count, last_hit_at, expires_at, created_at FROM ip_blocklist WHERE ip = ?;`,
		canonical,
	).Scan(&item.ID, &item.IP, &item.Reason, &item.HitCount, &item.LastHitAt, &item.ExpiresAt, &item.CreatedAt)
	if err != nil {
		return BlockedIP{}, err
	}
	item.IsDevice = isDevice
	item.IsCIDR = isCIDR
	item.Expired = false

	s.mu.Lock()
	if isDevice {
		s.devices[devID] = cachedBlock{id: item.ID, expiresAt: expTime}
	} else if isCIDR && ipNet != nil {
		updated := false
		for i := range s.cidrs {
			if s.cidrs[i].rule == canonical {
				s.cidrs[i].id = item.ID
				s.cidrs[i].expiresAt = expTime
				updated = true
				break
			}
		}
		if !updated {
			s.cidrs = append(s.cidrs, cachedCIDR{
				id:        item.ID,
				rule:      canonical,
				ipNet:     ipNet,
				expiresAt: expTime,
			})
		}
	} else {
		s.exact[canonical] = cachedBlock{id: item.ID, expiresAt: expTime}
	}
	s.mu.Unlock()
	return item, nil
}

func (s *BlocklistService) Remove(ctx context.Context, id int64) (string, error) {
	var ip string
	err := s.db.SQL().QueryRowContext(ctx, `SELECT ip FROM ip_blocklist WHERE id = ?;`, id).Scan(&ip)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", err
	}
	_, err = s.db.SQL().ExecContext(ctx, `DELETE FROM ip_blocklist WHERE id = ?;`, id)
	if err != nil {
		return "", err
	}
	s.mu.Lock()
	delete(s.exact, ip)
	if devID, isDev := ExtractDeviceRuleID(ip); isDev {
		delete(s.devices, devID)
	}
	kept := s.cidrs[:0]
	for _, c := range s.cidrs {
		if c.id != id && c.rule != ip {
			kept = append(kept, c)
		}
	}
	s.cidrs = kept
	s.mu.Unlock()
	return ip, nil
}

// PruneExpired removes expired blocklist rules from SQLite and memory cache.
func (s *BlocklistService) PruneExpired(ctx context.Context) (int64, error) {
	rows, err := s.db.SQL().QueryContext(ctx, `SELECT id, expires_at FROM ip_blocklist WHERE expires_at != '';`)
	if err != nil {
		return 0, err
	}
	now := time.Now().UTC()
	var expiredIDs []int64
	for rows.Next() {
		var id int64
		var expStr string
		if scanErr := rows.Scan(&id, &expStr); scanErr != nil {
			continue
		}
		if t, parseErr := time.Parse(time.RFC3339, expStr); parseErr == nil && now.After(t) {
			expiredIDs = append(expiredIDs, id)
		}
	}
	_ = rows.Close()

	var deleted int64
	for _, id := range expiredIDs {
		if res, delErr := s.db.SQL().ExecContext(ctx, `DELETE FROM ip_blocklist WHERE id = ?;`, id); delErr == nil {
			if n, _ := res.RowsAffected(); n > 0 {
				deleted += n
			}
		}
	}
	s.reloadCache()
	return deleted, nil
}

func (s *BlocklistService) List(ctx context.Context) ([]BlockedIP, error) {
	rows, err := s.db.SQL().QueryContext(
		ctx,
		`SELECT id, ip, reason, hit_count, last_hit_at, expires_at, created_at
		 FROM ip_blocklist ORDER BY id DESC LIMIT 300;`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	now := time.Now().UTC()
	out := make([]BlockedIP, 0)
	for rows.Next() {
		var it BlockedIP
		if err := rows.Scan(&it.ID, &it.IP, &it.Reason, &it.HitCount, &it.LastHitAt, &it.ExpiresAt, &it.CreatedAt); err == nil {
			_, isDev := ExtractDeviceRuleID(it.IP)
			it.IsDevice = isDev
			it.IsCIDR = !isDev && strings.Contains(it.IP, "/")
			if it.ExpiresAt != "" {
				if t, parseErr := time.Parse(time.RFC3339, it.ExpiresAt); parseErr == nil && now.After(t) {
					it.Expired = true
				}
			}
			out = append(out, it)
		}
	}
	return out, nil
}

func (s *BlocklistService) CountActive() int {
	if s == nil {
		return 0
	}
	now := time.Now().UTC()
	s.mu.RLock()
	defer s.mu.RUnlock()
	n := 0
	for _, b := range s.exact {
		if b.expiresAt.IsZero() || now.Before(b.expiresAt) {
			n++
		}
	}
	for _, b := range s.devices {
		if b.expiresAt.IsZero() || now.Before(b.expiresAt) {
			n++
		}
	}
	for _, c := range s.cidrs {
		if c.expiresAt.IsZero() || now.Before(c.expiresAt) {
			n++
		}
	}
	return n
}
