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
	ErrInvalidIP = errors.New("请输入合法的 IPv4 或 IPv6 地址（不允许封禁本地回环地址）")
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
}

type cachedBlock struct {
	id        int64
	expiresAt time.Time
}

type BlocklistService struct {
	db    *store.DB
	mu    sync.RWMutex
	cache map[string]cachedBlock
}

func NewBlocklistService(db *store.DB) *BlocklistService {
	svc := &BlocklistService{
		db:    db,
		cache: make(map[string]cachedBlock),
	}
	svc.reloadCache()
	return svc
}

func NormalizeIP(raw string) (string, bool) {
	s := strings.TrimSpace(raw)
	if host, _, err := net.SplitHostPort(s); err == nil {
		s = host
	}
	parsed := net.ParseIP(s)
	if parsed == nil || parsed.IsLoopback() || parsed.IsUnspecified() {
		return "", false
	}
	return parsed.String(), true
}

func (s *BlocklistService) reloadCache() {
	rows, err := s.db.SQL().Query(`SELECT id, ip, expires_at FROM ip_blocklist;`)
	if err != nil {
		return
	}
	defer rows.Close()
	next := make(map[string]cachedBlock)
	now := time.Now().UTC()
	for rows.Next() {
		var id int64
		var ip, expStr string
		if err := rows.Scan(&id, &ip, &expStr); err != nil {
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
		next[ip] = cachedBlock{id: id, expiresAt: exp}
	}
	s.mu.Lock()
	s.cache = next
	s.mu.Unlock()
}

// IsBlocked checks if rawIP is currently blocked and increments hit counter asynchronously.
func (s *BlocklistService) IsBlocked(rawIP string) bool {
	if s == nil {
		return false
	}
	ip, ok := NormalizeIP(rawIP)
	if !ok {
		return false
	}
	s.mu.RLock()
	entry, found := s.cache[ip]
	s.mu.RUnlock()
	if !found {
		return false
	}
	now := time.Now().UTC()
	if !entry.expiresAt.IsZero() && now.After(entry.expiresAt) {
		s.mu.Lock()
		delete(s.cache, ip)
		s.mu.Unlock()
		return false
	}
	go func(id int64, ts string) {
		_, _ = s.db.SQL().Exec(`UPDATE ip_blocklist SET hit_count = hit_count + 1, last_hit_at = ? WHERE id = ?;`, ts, id)
	}(entry.id, now.Format(time.RFC3339))
	return true
}

func (s *BlocklistService) Add(ctx context.Context, rawIP, reason string, ttlHours int) (BlockedIP, error) {
	ip, ok := NormalizeIP(rawIP)
	if !ok {
		return BlockedIP{}, ErrInvalidIP
	}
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
	_, err := s.db.SQL().ExecContext(
		ctx,
		`INSERT INTO ip_blocklist (ip, reason, hit_count, last_hit_at, expires_at, created_at)
		 VALUES (?, ?, 0, '', ?, ?)
		 ON CONFLICT(ip) DO UPDATE SET reason = excluded.reason, expires_at = excluded.expires_at;`,
		ip, reason, expStr, nowStr,
	)
	if err != nil {
		return BlockedIP{}, err
	}
	var item BlockedIP
	err = s.db.SQL().QueryRowContext(
		ctx,
		`SELECT id, ip, reason, hit_count, last_hit_at, expires_at, created_at FROM ip_blocklist WHERE ip = ?;`,
		ip,
	).Scan(&item.ID, &item.IP, &item.Reason, &item.HitCount, &item.LastHitAt, &item.ExpiresAt, &item.CreatedAt)
	if err != nil {
		return BlockedIP{}, err
	}
	s.mu.Lock()
	s.cache[ip] = cachedBlock{id: item.ID, expiresAt: expTime}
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
	delete(s.cache, ip)
	s.mu.Unlock()
	return ip, nil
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
	out := make([]BlockedIP, 0)
	for rows.Next() {
		var it BlockedIP
		if err := rows.Scan(&it.ID, &it.IP, &it.Reason, &it.HitCount, &it.LastHitAt, &it.ExpiresAt, &it.CreatedAt); err == nil {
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
	for _, b := range s.cache {
		if b.expiresAt.IsZero() || now.Before(b.expiresAt) {
			n++
		}
	}
	return n
}
