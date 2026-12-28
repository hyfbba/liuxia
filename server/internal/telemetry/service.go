package telemetry

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/liuxia/server/internal/store"
)

const maxReportsPerMinPerIP = 40

var (
	ErrNotFound    = errors.New("诊断记录不存在")
	ErrRateLimited = errors.New("上报过于频繁，请稍后再试")
)

type Report struct {
	ID                 int64        `json:"id"`
	DeviceHash         string       `json:"deviceHash,omitempty"`
	AppVersion         string       `json:"appVersion"`
	VersionCode        int          `json:"versionCode"`
	DeviceBrand        string       `json:"deviceBrand"`
	DeviceModel        string       `json:"deviceModel"`
	AndroidSDK         int          `json:"androidSdk"`
	Module             string       `json:"module"`
	ErrorType          string       `json:"errorType"`
	StackTrace         string       `json:"stackTrace"`
	DurationMs         int64        `json:"durationMs"`
	Severity           string       `json:"severity"`
	Category           string       `json:"category"`
	Fingerprint        string       `json:"fingerprint"`
	RootCauseFrame     string       `json:"rootCauseFrame"`
	DiagnosisSummary   string       `json:"diagnosisSummary"`
	SuggestedFix       string       `json:"suggestedFix"`
	UserNote           string       `json:"userNote"`
	Status             string       `json:"status"`
	AdminNote          string       `json:"adminNote"`
	CreatedAt          string       `json:"createdAt"`
	UpdatedAt          string       `json:"updatedAt"`
	RecommendCloudRule bool         `json:"recommendCloudRule"`
	HighlightedFrames  []StackFrame `json:"highlightedFrames,omitempty"`
}

type IssueGroup struct {
	Fingerprint      string `json:"fingerprint"`
	Category         string `json:"category"`
	Severity         string `json:"severity"`
	ErrorType        string `json:"errorType"`
	RootCauseFrame   string `json:"rootCauseFrame"`
	DiagnosisSummary string `json:"diagnosisSummary"`
	SuggestedFix     string `json:"suggestedFix"`
	Count            int64  `json:"count"`
	OpenCount        int64  `json:"openCount"`
	AffectedModels   int64  `json:"affectedModels"`
	LatestVersion    string `json:"latestVersion"`
	FirstSeen        string `json:"firstSeen"`
	LastSeen         string `json:"lastSeen"`
	SampleID         int64  `json:"sampleId"`
}

type DiagnosticsSummary struct {
	TotalCount   int64 `json:"totalCount"`
	OpenCount    int64 `json:"openCount"`
	FatalCount   int64 `json:"fatalCount"`
	ResolvedCnt  int64 `json:"resolvedCount"`
	UniqueGroups int64 `json:"uniqueGroups"`
}

type ListFilter struct {
	Severity    string
	Status      string
	Category    string
	Fingerprint string
	Query       string
	Limit       int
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

func (s *Service) Ingest(ctx context.Context, r Report, ip string) (Report, error) {
	if !s.allowIP(ip) {
		return Report{}, ErrRateLimited
	}
	if strings.TrimSpace(r.AppVersion) == "" {
		r.AppVersion = "unknown"
	}
	r.StackTrace = truncate(r.StackTrace, 32768)
	r.UserNote = truncate(r.UserNote, 1000)

	parsed := AnalyzeDiagnostic(r.Module, r.ErrorType, r.StackTrace, r.UserNote)
	r.Severity = normalizeSeverity(r.Severity, parsed.Severity)
	r.Category = parsed.Category
	r.Fingerprint = parsed.Fingerprint
	r.RootCauseFrame = truncate(parsed.RootCauseFrame, 160)
	r.DiagnosisSummary = truncate(parsed.DiagnosisSummary, 320)
	r.SuggestedFix = truncate(parsed.SuggestedFix, 320)
	r.Status = "open"
	r.RecommendCloudRule = parsed.RecommendCloudRule
	r.HighlightedFrames = parsed.HighlightedFrames

	now := time.Now().UTC().Format(time.RFC3339)
	r.CreatedAt = now
	r.UpdatedAt = now

	res, err := s.db.SQL().ExecContext(
		ctx,
		`INSERT INTO crash_reports (
			app_version, version_code, device_brand, device_model, android_sdk,
			module, error_type, stack_trace, duration_ms,
			severity, category, fingerprint, root_cause_frame, diagnosis_summary, suggested_fix,
			user_note, status, admin_note, created_at, updated_at
		 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?);`,
		truncate(r.AppVersion, 32), r.VersionCode, truncate(r.DeviceBrand, 48), truncate(r.DeviceModel, 64),
		r.AndroidSDK, truncate(r.Module, 32), truncate(r.ErrorType, 64), r.StackTrace, r.DurationMs,
		r.Severity, r.Category, r.Fingerprint, r.RootCauseFrame, r.DiagnosisSummary, r.SuggestedFix,
		strings.TrimSpace(r.UserNote), r.Status, now, now,
	)
	if err != nil {
		return Report{}, err
	}
	r.ID, _ = res.LastInsertId()
	return r, nil
}

func (s *Service) ListCrashes(ctx context.Context, limit int) ([]Report, error) {
	return s.ListFiltered(ctx, ListFilter{Limit: limit})
}

func (s *Service) ListFiltered(ctx context.Context, f ListFilter) ([]Report, error) {
	limit := f.Limit
	if limit <= 0 || limit > 200 {
		limit = 80
	}
	var where []string
	var args []any

	if v := strings.TrimSpace(f.Severity); v != "" && v != "all" {
		where = append(where, "severity = ?")
		args = append(args, v)
	}
	if v := strings.TrimSpace(f.Status); v != "" && v != "all" {
		where = append(where, "status = ?")
		args = append(args, v)
	}
	if v := strings.TrimSpace(f.Category); v != "" && v != "all" {
		where = append(where, "category = ?")
		args = append(args, v)
	}
	if v := strings.TrimSpace(f.Fingerprint); v != "" {
		where = append(where, "fingerprint = ?")
		args = append(args, v)
	}
	if q := strings.TrimSpace(f.Query); q != "" {
		like := "%" + q + "%"
		where = append(where, `(error_type LIKE ? OR module LIKE ? OR device_model LIKE ? OR device_brand LIKE ? OR diagnosis_summary LIKE ? OR user_note LIKE ? OR stack_trace LIKE ?)`)
		args = append(args, like, like, like, like, like, like, like)
	}

	sqlStr := `SELECT id, app_version, version_code, device_brand, device_model, android_sdk,
		module, error_type, stack_trace, duration_ms,
		severity, category, fingerprint, root_cause_frame, diagnosis_summary, suggested_fix,
		user_note, status, admin_note, created_at, updated_at
		FROM crash_reports`
	if len(where) > 0 {
		sqlStr += " WHERE " + strings.Join(where, " AND ")
	}
	sqlStr += " ORDER BY id DESC LIMIT ?;"
	args = append(args, limit)

	rows, err := s.db.SQL().QueryContext(ctx, sqlStr, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []Report
	for rows.Next() {
		var r Report
		if err := rows.Scan(
			&r.ID, &r.AppVersion, &r.VersionCode, &r.DeviceBrand, &r.DeviceModel, &r.AndroidSDK,
			&r.Module, &r.ErrorType, &r.StackTrace, &r.DurationMs,
			&r.Severity, &r.Category, &r.Fingerprint, &r.RootCauseFrame, &r.DiagnosisSummary, &r.SuggestedFix,
			&r.UserNote, &r.Status, &r.AdminNote, &r.CreatedAt, &r.UpdatedAt,
		); err != nil {
			return nil, err
		}
		// Re-hydrate parsed fields dynamically for legacy rows created before v1.2
		parsed := AnalyzeDiagnostic(r.Module, r.ErrorType, r.StackTrace, r.UserNote)
		if r.Fingerprint == "" {
			r.Fingerprint = parsed.Fingerprint
		}
		if r.DiagnosisSummary == "" {
			r.DiagnosisSummary = parsed.DiagnosisSummary
		}
		if r.SuggestedFix == "" {
			r.SuggestedFix = parsed.SuggestedFix
		}
		if r.RootCauseFrame == "" {
			r.RootCauseFrame = parsed.RootCauseFrame
		}
		if r.Category == "" || r.Category == "其他异常" {
			r.Category = parsed.Category
		}
		r.RecommendCloudRule = parsed.RecommendCloudRule
		r.HighlightedFrames = parsed.HighlightedFrames
		out = append(out, r)
	}
	if out == nil {
		out = []Report{}
	}
	return out, rows.Err()
}

func (s *Service) ListIssueGroups(ctx context.Context, limit int) ([]IssueGroup, error) {
	if limit <= 0 || limit > 100 {
		limit = 40
	}
	rows, err := s.db.SQL().QueryContext(ctx, `
		SELECT
			g.fingerprint,
			MAX(g.category),
			CASE MAX(CASE g.severity WHEN 'fatal' THEN 4 WHEN 'error' THEN 3 WHEN 'warn' THEN 2 ELSE 1 END)
				WHEN 4 THEN 'fatal'
				WHEN 3 THEN 'error'
				WHEN 2 THEN 'warn'
				ELSE 'info'
			END AS max_sev,
			MAX(g.error_type),
			MAX(g.root_cause_frame),
			MAX(g.diagnosis_summary),
			MAX(g.suggested_fix),
			COUNT(*) AS cnt,
			SUM(CASE WHEN g.status IN ('open', 'investigating') THEN 1 ELSE 0 END) AS open_cnt,
			COUNT(DISTINCT g.device_brand || ' ' || g.device_model) AS models_cnt,
			COALESCE((SELECT c2.app_version FROM crash_reports c2 WHERE c2.fingerprint = g.fingerprint ORDER BY c2.version_code DESC, c2.id DESC LIMIT 1), MAX(g.app_version)),
			MIN(g.created_at),
			MAX(g.created_at),
			MAX(g.id)
		FROM crash_reports g
		WHERE g.fingerprint != ''
		GROUP BY g.fingerprint
		ORDER BY open_cnt DESC, cnt DESC, MAX(g.id) DESC
		LIMIT ?;`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var groups []IssueGroup
	for rows.Next() {
		var g IssueGroup
		if err := rows.Scan(
			&g.Fingerprint, &g.Category, &g.Severity, &g.ErrorType, &g.RootCauseFrame,
			&g.DiagnosisSummary, &g.SuggestedFix, &g.Count, &g.OpenCount,
			&g.AffectedModels, &g.LatestVersion, &g.FirstSeen, &g.LastSeen, &g.SampleID,
		); err != nil {
			return nil, err
		}
		groups = append(groups, g)
	}
	if groups == nil {
		groups = []IssueGroup{}
	}
	return groups, rows.Err()
}

func (s *Service) Summary(ctx context.Context) DiagnosticsSummary {
	var sum DiagnosticsSummary
	_ = s.db.SQL().QueryRowContext(ctx, `
		SELECT
			COUNT(*),
			COALESCE(SUM(CASE WHEN status IN ('open', 'investigating') THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN severity = 'fatal' THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN status = 'resolved' THEN 1 ELSE 0 END), 0),
			COUNT(DISTINCT CASE WHEN fingerprint != '' THEN fingerprint END)
		FROM crash_reports;`,
	).Scan(&sum.TotalCount, &sum.OpenCount, &sum.FatalCount, &sum.ResolvedCnt, &sum.UniqueGroups)
	return sum
}

func (s *Service) UpdateStatus(ctx context.Context, id int64, status, adminNote string) error {
	cleanStatus := strings.TrimSpace(strings.ToLower(status))
	switch cleanStatus {
	case "open", "investigating", "resolved", "ignored":
	default:
		return errors.New("状态无效，仅支持 open / investigating / resolved / ignored")
	}
	now := time.Now().UTC().Format(time.RFC3339)
	res, err := s.db.SQL().ExecContext(
		ctx,
		`UPDATE crash_reports SET status = ?, admin_note = ?, updated_at = ? WHERE id = ?;`,
		cleanStatus, truncate(adminNote, 500), now, id,
	)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *Service) UpdateGroupStatus(ctx context.Context, fingerprint, status, adminNote string) (int64, error) {
	cleanStatus := strings.TrimSpace(strings.ToLower(status))
	switch cleanStatus {
	case "open", "investigating", "resolved", "ignored":
	default:
		return 0, errors.New("状态无效")
	}
	now := time.Now().UTC().Format(time.RFC3339)
	res, err := s.db.SQL().ExecContext(
		ctx,
		`UPDATE crash_reports SET status = ?, admin_note = CASE WHEN ? != '' THEN ? ELSE admin_note END, updated_at = ? WHERE fingerprint = ?;`,
		cleanStatus, strings.TrimSpace(adminNote), truncate(adminNote, 500), now, strings.TrimSpace(fingerprint),
	)
	if err != nil {
		return 0, err
	}
	n, _ := res.RowsAffected()
	return n, nil
}

func (s *Service) BatchUpdateStatus(ctx context.Context, ids []int64, status, adminNote string) (int64, error) {
	cleanStatus := strings.TrimSpace(strings.ToLower(status))
	switch cleanStatus {
	case "open", "investigating", "resolved", "ignored":
	default:
		return 0, errors.New("状态无效，仅支持 open / investigating / resolved / ignored")
	}
	if len(ids) == 0 {
		return 0, nil
	}
	args := make([]any, 0, len(ids)+4)
	note := strings.TrimSpace(adminNote)
	now := time.Now().UTC().Format(time.RFC3339)
	args = append(args, cleanStatus, note, truncate(note, 500), now)

	placeholders := make([]string, 0, len(ids))
	seen := make(map[int64]struct{}, len(ids))
	for _, id := range ids {
		if id <= 0 {
			continue
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		args = append(args, id)
		placeholders = append(placeholders, "?")
		if len(placeholders) >= 200 {
			break
		}
	}
	if len(placeholders) == 0 {
		return 0, nil
	}
	query := `UPDATE crash_reports SET status = ?, admin_note = CASE WHEN ? != '' THEN ? ELSE admin_note END, updated_at = ? WHERE id IN (` + strings.Join(placeholders, ",") + `);`
	res, err := s.db.SQL().ExecContext(ctx, query, args...)
	if err != nil {
		return 0, err
	}
	n, _ := res.RowsAffected()
	return n, nil
}

func (s *Service) DeleteCrash(ctx context.Context, id int64) error {
	res, err := s.db.SQL().ExecContext(ctx, `DELETE FROM crash_reports WHERE id = ?;`, id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *Service) PruneResolved(ctx context.Context) (int64, error) {
	res, err := s.db.SQL().ExecContext(ctx, `DELETE FROM crash_reports WHERE status IN ('resolved', 'ignored');`)
	if err != nil {
		return 0, err
	}
	n, _ := res.RowsAffected()
	return n, nil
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
	if len(s.buckets) > 512 {
		for k, v := range s.buckets {
			if now.After(v.resetAt) {
				delete(s.buckets, k)
			}
		}
	}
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

func normalizeSeverity(requested, parsed string) string {
	switch strings.ToLower(strings.TrimSpace(requested)) {
	case "fatal", "error", "warn", "info":
		if parsed == "fatal" {
			return "fatal"
		}
		return strings.ToLower(strings.TrimSpace(requested))
	default:
		return parsed
	}
}

func truncate(s string, max int) string {
	s = strings.TrimSpace(s)
	runes := []rune(s)
	if len(runes) > max {
		return string(runes[:max])
	}
	return s
}

var _ = sql.ErrNoRows
