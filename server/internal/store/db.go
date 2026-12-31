package store

import (
	"database/sql"
	_ "embed"
	"fmt"
	"os"
	"path/filepath"
	"time"

	_ "modernc.org/sqlite"
)

//go:embed migrations.sql
var migrationsSQL string

type RelaySettings struct {
	RelayEnabled          bool   `json:"relayEnabled"`
	MaxConcurrentSessions int    `json:"maxConcurrentSessions"`
	MaxBytesPerSec        int64  `json:"maxBytesPerSec"`
	GlobalMaxBytesPerSec  int64  `json:"globalMaxBytesPerSec"`
	IdleTimeoutSec        int    `json:"idleTimeoutSec"`
	UpdatedAt             string `json:"updatedAt"`
}

type DB struct {
	sqlDB *sql.DB
}

func Open(dbPath string) (*DB, error) {
	if err := os.MkdirAll(filepath.Dir(dbPath), 0o750); err != nil {
		return nil, fmt.Errorf("create db dir: %w", err)
	}
	sqlDB, err := sql.Open("sqlite", dbPath)
	if err != nil {
		return nil, fmt.Errorf("open sqlite: %w", err)
	}
	sqlDB.SetMaxOpenConns(1)

	pragmas := []string{
		"PRAGMA journal_mode=WAL;",
		"PRAGMA foreign_keys=ON;",
		"PRAGMA busy_timeout=5000;",
		"PRAGMA synchronous=NORMAL;",
	}
	for _, p := range pragmas {
		if _, err := sqlDB.Exec(p); err != nil {
			_ = sqlDB.Close()
			return nil, fmt.Errorf("exec %q: %w", p, err)
		}
	}

	if _, err := sqlDB.Exec(migrationsSQL); err != nil {
		_ = sqlDB.Close()
		return nil, fmt.Errorf("run migrations: %w", err)
	}

	// Idempotent schema upgrades for existing production databases
	crashUpgrades := []struct {
		col string
		def string
	}{
		{"severity", "TEXT NOT NULL DEFAULT 'error'"},
		{"category", "TEXT NOT NULL DEFAULT '其他异常'"},
		{"fingerprint", "TEXT NOT NULL DEFAULT ''"},
		{"root_cause_frame", "TEXT NOT NULL DEFAULT ''"},
		{"diagnosis_summary", "TEXT NOT NULL DEFAULT ''"},
		{"suggested_fix", "TEXT NOT NULL DEFAULT ''"},
		{"user_note", "TEXT NOT NULL DEFAULT ''"},
		{"status", "TEXT NOT NULL DEFAULT 'open'"},
		{"admin_note", "TEXT NOT NULL DEFAULT ''"},
		{"updated_at", "TEXT NOT NULL DEFAULT ''"},
	}
	for _, u := range crashUpgrades {
		if err := ensureColumn(sqlDB, "crash_reports", u.col, u.def); err != nil {
			_ = sqlDB.Close()
			return nil, fmt.Errorf("upgrade crash_reports.%s: %w", u.col, err)
		}
	}
	_, _ = sqlDB.Exec(`CREATE INDEX IF NOT EXISTS idx_crash_reports_fp ON crash_reports(fingerprint);`)
	_, _ = sqlDB.Exec(`CREATE INDEX IF NOT EXISTS idx_crash_reports_status ON crash_reports(status, id DESC);`)

	if err := ensureColumn(sqlDB, "admin_users", "token_version", "INTEGER NOT NULL DEFAULT 1"); err != nil {
		_ = sqlDB.Close()
		return nil, fmt.Errorf("upgrade admin_users.token_version: %w", err)
	}
	if err := ensureColumn(sqlDB, "relay_settings", "relay_enabled", "INTEGER NOT NULL DEFAULT 1"); err != nil {
		_ = sqlDB.Close()
		return nil, fmt.Errorf("upgrade relay_settings.relay_enabled: %w", err)
	}
	if err := ensureColumn(sqlDB, "relay_settings", "global_max_bytes_per_sec", "INTEGER NOT NULL DEFAULT 16777216"); err != nil {
		_ = sqlDB.Close()
		return nil, fmt.Errorf("upgrade relay_settings.global_max_bytes_per_sec: %w", err)
	}

	analyticsUpgrades := []struct {
		col string
		def string
	}{
		{"os_name", "TEXT NOT NULL DEFAULT ''"},
		{"browser_name", "TEXT NOT NULL DEFAULT ''"},
		{"device_model", "TEXT NOT NULL DEFAULT ''"},
		{"screen_res", "TEXT NOT NULL DEFAULT ''"},
		{"referrer_host", "TEXT NOT NULL DEFAULT ''"},
		{"language", "TEXT NOT NULL DEFAULT ''"},
		{"timezone", "TEXT NOT NULL DEFAULT ''"},
		{"network_type", "TEXT NOT NULL DEFAULT ''"},
		{"hardware_spec", "TEXT NOT NULL DEFAULT ''"},
		{"dwell_sec", "INTEGER NOT NULL DEFAULT 0"},
		{"action_detail", "TEXT NOT NULL DEFAULT ''"},
	}
	for _, u := range analyticsUpgrades {
		if err := ensureColumn(sqlDB, "usage_events", u.col, u.def); err != nil {
			_ = sqlDB.Close()
			return nil, fmt.Errorf("upgrade usage_events.%s: %w", u.col, err)
		}
	}
	_, _ = sqlDB.Exec(`CREATE INDEX IF NOT EXISTS idx_usage_events_os ON usage_events(os_name);`)
	_, _ = sqlDB.Exec(`CREATE INDEX IF NOT EXISTS idx_usage_events_ref ON usage_events(referrer_host);`)

	alertEmailUpgrades := []struct {
		col string
		def string
	}{
		{"email_enabled", "INTEGER NOT NULL DEFAULT 0"},
		{"smtp_provider", "TEXT NOT NULL DEFAULT '163'"},
		{"smtp_host", "TEXT NOT NULL DEFAULT 'smtp.163.com'"},
		{"smtp_port", "INTEGER NOT NULL DEFAULT 465"},
		{"smtp_security", "TEXT NOT NULL DEFAULT 'ssl'"},
		{"smtp_username", "TEXT NOT NULL DEFAULT ''"},
		{"smtp_password", "TEXT NOT NULL DEFAULT ''"},
		{"email_from", "TEXT NOT NULL DEFAULT ''"},
		{"email_to", "TEXT NOT NULL DEFAULT ''"},
		{"notify_admin_login", "INTEGER NOT NULL DEFAULT 1"},
		{"notify_host_warn", "INTEGER NOT NULL DEFAULT 1"},
		{"notify_startup", "INTEGER NOT NULL DEFAULT 0"},
		{"daily_report_enabled", "INTEGER NOT NULL DEFAULT 1"},
		{"daily_report_hour", "INTEGER NOT NULL DEFAULT 21"},
		{"last_daily_report_date", "TEXT NOT NULL DEFAULT ''"},
		{"last_email_status", "TEXT NOT NULL DEFAULT ''"},
		{"last_email_error", "TEXT NOT NULL DEFAULT ''"},
		{"last_email_at", "TEXT NOT NULL DEFAULT ''"},
	}
	for _, u := range alertEmailUpgrades {
		if err := ensureColumn(sqlDB, "alert_configs", u.col, u.def); err != nil {
			_ = sqlDB.Close()
			return nil, fmt.Errorf("upgrade alert_configs.%s: %w", u.col, err)
		}
	}
	if err := ensureColumn(sqlDB, "alert_history", "channel", "TEXT NOT NULL DEFAULT 'webhook'"); err != nil {
		_ = sqlDB.Close()
		return nil, fmt.Errorf("upgrade alert_history.channel: %w", err)
	}

	now := time.Now().UTC().Format(time.RFC3339)
	if _, err := sqlDB.Exec(
		`INSERT OR IGNORE INTO relay_settings (id, relay_enabled, max_concurrent_sessions, max_bytes_per_sec, global_max_bytes_per_sec, idle_timeout_sec, updated_at)
		 VALUES (1, 1, 64, 8388608, 16777216, 60, ?);`,
		now,
	); err != nil {
		_ = sqlDB.Close()
		return nil, fmt.Errorf("seed relay_settings: %w", err)
	}
	if _, err := sqlDB.Exec(
		`INSERT OR IGNORE INTO alert_configs (id, enabled, provider, webhook_url, notify_crash, notify_login_fail, notify_feedback, notify_relay, updated_at)
		 VALUES (1, 0, 'feishu', '', 1, 1, 1, 0, ?);`,
		now,
	); err != nil {
		_ = sqlDB.Close()
		return nil, fmt.Errorf("seed alert_configs: %w", err)
	}
	if _, err := sqlDB.Exec(
		`INSERT OR IGNORE INTO retention_settings (id, usage_days, audit_days, crash_days, alert_days, auto_enabled, last_pruned_at, updated_at)
		 VALUES (1, 90, 90, 60, 30, 1, '', ?);`,
		now,
	); err != nil {
		_ = sqlDB.Close()
		return nil, fmt.Errorf("seed retention_settings: %w", err)
	}

	return &DB{sqlDB: sqlDB}, nil
}

func (d *DB) SQL() *sql.DB {
	return d.sqlDB
}

func (d *DB) Close() error {
	if d == nil || d.sqlDB == nil {
		return nil
	}
	_, _ = d.sqlDB.Exec(`PRAGMA wal_checkpoint(TRUNCATE);`)
	_, _ = d.sqlDB.Exec(`PRAGMA journal_mode=DELETE;`)
	return d.sqlDB.Close()
}

func (d *DB) GetRelaySettings() (RelaySettings, error) {
	var s RelaySettings
	var enInt int
	err := d.sqlDB.QueryRow(
		`SELECT relay_enabled, max_concurrent_sessions, max_bytes_per_sec, global_max_bytes_per_sec, idle_timeout_sec, updated_at
		 FROM relay_settings WHERE id = 1;`,
	).Scan(&enInt, &s.MaxConcurrentSessions, &s.MaxBytesPerSec, &s.GlobalMaxBytesPerSec, &s.IdleTimeoutSec, &s.UpdatedAt)
	s.RelayEnabled = enInt != 0
	return s, err
}

func (d *DB) UpdateRelaySettings(s RelaySettings) (RelaySettings, error) {
	if s.MaxConcurrentSessions < 0 {
		s.MaxConcurrentSessions = 0
	}
	if s.MaxConcurrentSessions > 2048 {
		s.MaxConcurrentSessions = 2048
	}
	if s.MaxBytesPerSec < 64*1024 {
		s.MaxBytesPerSec = 64 * 1024
	}
	if s.MaxBytesPerSec > 256*1024*1024 {
		s.MaxBytesPerSec = 256 * 1024 * 1024
	}
	if s.GlobalMaxBytesPerSec <= 0 {
		s.GlobalMaxBytesPerSec = max(s.MaxBytesPerSec*2, 16*1024*1024)
	}
	if s.GlobalMaxBytesPerSec < 64*1024 {
		s.GlobalMaxBytesPerSec = 64 * 1024
	}
	if s.GlobalMaxBytesPerSec < s.MaxBytesPerSec {
		s.GlobalMaxBytesPerSec = s.MaxBytesPerSec
	}
	if s.GlobalMaxBytesPerSec > 512*1024*1024 {
		s.GlobalMaxBytesPerSec = 512 * 1024 * 1024
	}
	if s.IdleTimeoutSec < 10 {
		s.IdleTimeoutSec = 10
	}
	if s.IdleTimeoutSec > 600 {
		s.IdleTimeoutSec = 600
	}
	enInt := 0
	if s.RelayEnabled {
		enInt = 1
	}
	s.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	_, err := d.sqlDB.Exec(
		`UPDATE relay_settings
		 SET relay_enabled = ?, max_concurrent_sessions = ?, max_bytes_per_sec = ?, global_max_bytes_per_sec = ?, idle_timeout_sec = ?, updated_at = ?
		 WHERE id = 1;`,
		enInt, s.MaxConcurrentSessions, s.MaxBytesPerSec, s.GlobalMaxBytesPerSec, s.IdleTimeoutSec, s.UpdatedAt,
	)
	return s, err
}

func ensureColumn(db *sql.DB, table, column, definition string) error {
	rows, err := db.Query(fmt.Sprintf(`PRAGMA table_info(%s);`, table))
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var cid int
		var name, ctype string
		var notnull int
		var dflt sql.NullString
		var pk int
		if err := rows.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk); err == nil && name == column {
			return nil
		}
	}
	_, err = db.Exec(fmt.Sprintf(`ALTER TABLE %s ADD COLUMN %s %s;`, table, column, definition))
	return err
}
