package store

import (
	"context"
	"time"
)

type RetentionSettings struct {
	UsageDays    int    `json:"usageDays"`
	AuditDays    int    `json:"auditDays"`
	CrashDays    int    `json:"crashDays"`
	AlertDays    int    `json:"alertDays"`
	AutoEnabled  bool   `json:"autoEnabled"`
	LastPrunedAt string `json:"lastPrunedAt"`
	UpdatedAt    string `json:"updatedAt"`
}

type PruneResult struct {
	UsageDeleted int64  `json:"usageDeleted"`
	AuditDeleted int64  `json:"auditDeleted"`
	CrashDeleted int64  `json:"crashDeleted"`
	AlertDeleted int64  `json:"alertDeleted"`
	PrunedAt     string `json:"prunedAt"`
}

func clampRetentionDays(v, fallback int) int {
	if v <= 0 {
		return fallback
	}
	if v < 7 {
		return 7
	}
	if v > 365 {
		return 365
	}
	return v
}

func (d *DB) GetRetentionSettings() (RetentionSettings, error) {
	var s RetentionSettings
	var autoInt int
	err := d.sqlDB.QueryRow(
		`SELECT usage_days, audit_days, crash_days, alert_days, auto_enabled, last_pruned_at, updated_at
		 FROM retention_settings WHERE id = 1;`,
	).Scan(&s.UsageDays, &s.AuditDays, &s.CrashDays, &s.AlertDays, &autoInt, &s.LastPrunedAt, &s.UpdatedAt)
	s.AutoEnabled = autoInt != 0
	return s, err
}

func (d *DB) UpdateRetentionSettings(s RetentionSettings) (RetentionSettings, error) {
	s.UsageDays = clampRetentionDays(s.UsageDays, 90)
	s.AuditDays = clampRetentionDays(s.AuditDays, 90)
	s.CrashDays = clampRetentionDays(s.CrashDays, 60)
	s.AlertDays = clampRetentionDays(s.AlertDays, 30)
	autoInt := 0
	if s.AutoEnabled {
		autoInt = 1
	}
	s.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	_, err := d.sqlDB.Exec(
		`UPDATE retention_settings
		 SET usage_days = ?, audit_days = ?, crash_days = ?, alert_days = ?, auto_enabled = ?, updated_at = ?
		 WHERE id = 1;`,
		s.UsageDays, s.AuditDays, s.CrashDays, s.AlertDays, autoInt, s.UpdatedAt,
	)
	if err != nil {
		return s, err
	}
	return d.GetRetentionSettings()
}

func (d *DB) PruneOldData(ctx context.Context) (PruneResult, error) {
	cfg, err := d.GetRetentionSettings()
	if err != nil {
		return PruneResult{}, err
	}
	now := time.Now().UTC()
	var res PruneResult
	res.PrunedAt = now.Format(time.RFC3339)

	delOlder := func(query string, cutoff time.Time) int64 {
		r, e := d.sqlDB.ExecContext(ctx, query, cutoff.Format(time.RFC3339))
		if e != nil {
			return 0
		}
		n, _ := r.RowsAffected()
		return n
	}

	res.UsageDeleted = delOlder(`DELETE FROM usage_events WHERE created_at < ?;`, now.AddDate(0, 0, -cfg.UsageDays))
	res.AuditDeleted = delOlder(`DELETE FROM audit_logs WHERE created_at < ?;`, now.AddDate(0, 0, -cfg.AuditDays))
	res.CrashDeleted = delOlder(`DELETE FROM crash_reports WHERE status IN ('resolved','ignored') AND created_at < ?;`, now.AddDate(0, 0, -cfg.CrashDays))
	res.AlertDeleted = delOlder(`DELETE FROM alert_history WHERE created_at < ?;`, now.AddDate(0, 0, -cfg.AlertDays))
	_, _ = d.sqlDB.ExecContext(ctx, `UPDATE retention_settings SET last_pruned_at = ? WHERE id = 1;`, res.PrunedAt)
	return res, nil
}
