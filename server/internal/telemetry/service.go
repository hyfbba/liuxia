package telemetry

import (
	"context"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/liuxia/server/internal/store"
)

const maxReportsPerMinPerIP = 30

type Report struct {
	ID          int64  `json:"id"`
	AppVersion  string `json:"appVersion"`
	VersionCode int    `json:"versionCode"`
	DeviceBrand string `json:"deviceBrand"`
	DeviceModel string `json:"deviceModel"`
	AndroidSDK  int    `json:"androidSdk"`
	Module      string `json:"module"`
	ErrorType   string `json:"errorType"`
	StackTrace  string `json:"stackTrace"`
	DurationMs  int64  `json:"durationMs"`
	CreatedAt   string `json:"createdAt"`
}

type AuditLog struct {
	ID         int64  `json:"id"`
	AdminUser  string `json:"adminUser"`
	Action     string `json:"action"`
	Target     string `json:"target"`
	DetailJSON string `json:"detailJson"`
	IP         string `json:"ip"`
	CreatedAt  string `json:"createdAt"`
}

type ipBucket struct {
	count   int
	resetAt time.Time
}

type Service struct {
	db      *store.DB
	mu      sync.Mutex
	buckets map[string]*ipBucket
}

func NewService(db *store.DB) *Service {
	return &Service{
		db:      db,
		buckets: make(map[string]*ipBucket),
	}
}

func (s *Service) Ingest(ctx context.Context, r Report, ip string) error {
	if !s.allowIP(ip) {
		return errors.New("上报过于频繁")
	}
	if strings.TrimSpace(r.AppVersion) == "" {
		r.AppVersion = "unknown"
	}
	if len(r.StackTrace) > 8192 {
		r.StackTrace = r.StackTrace[:8192]
	}
	now := time.Now().UTC().Format(time.RFC3339)
	_, err := s.db.SQL().ExecContext(
		ctx,
		`INSERT INTO crash_reports (app_version, version_code, device_brand, device_model, android_sdk, module, error_type, stack_trace, duration_ms, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
		truncate(r.AppVersion, 32), r.VersionCode, truncate(r.DeviceBrand, 48), truncate(r.DeviceModel, 64),
		r.AndroidSDK, truncate(r.Module, 32), truncate(r.ErrorType, 64), r.StackTrace, r.DurationMs, now,
	)
	return err
}

func (s *Service) ListCrashes(ctx context.Context, limit int) ([]Report, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	rows, err := s.db.SQL().QueryContext(
		ctx,
		`SELECT id, app_version, version_code, device_brand, device_model, android_sdk, module, error_type, stack_trace, duration_ms, created_at
		 FROM crash_reports ORDER BY id DESC LIMIT ?;`,
		limit,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []Report
	for rows.Next() {
		var r Report
		if err := rows.Scan(&r.ID, &r.AppVersion, &r.VersionCode, &r.DeviceBrand, &r.DeviceModel, &r.AndroidSDK, &r.Module, &r.ErrorType, &r.StackTrace, &r.DurationMs, &r.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	if out == nil {
		out = []Report{}
	}
	return out, rows.Err()
}

func (s *Service) CountCrashes(ctx context.Context) int64 {
	var c int64
	_ = s.db.SQL().QueryRowContext(ctx, `SELECT COUNT(*) FROM crash_reports;`).Scan(&c)
	return c
}

func (s *Service) ListAuditLogs(ctx context.Context, limit int) ([]AuditLog, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	rows, err := s.db.SQL().QueryContext(
		ctx,
		`SELECT id, admin_user, action, target, detail_json, ip, created_at
		 FROM audit_logs ORDER BY id DESC LIMIT ?;`,
		limit,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []AuditLog
	for rows.Next() {
		var a AuditLog
		if err := rows.Scan(&a.ID, &a.AdminUser, &a.Action, &a.Target, &a.DetailJSON, &a.IP, &a.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	if out == nil {
		out = []AuditLog{}
	}
	return out, rows.Err()
}

func (s *Service) allowIP(ip string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	b, ok := s.buckets[ip]
	if !ok || now.After(b.resetAt) {
		s.buckets[ip] = &ipBucket{count: 1, resetAt: now.Add(time.Minute)}
		return true
	}
	if b.count >= maxReportsPerMinPerIP {
		return false
	}
	b.count++
	return true
}

func truncate(s string, max int) string {
	s = strings.TrimSpace(s)
	if len(s) > max {
		return s[:max]
	}
	return s
}
