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
	MaxConcurrentSessions int    `json:"maxConcurrentSessions"`
	MaxBytesPerSec        int64  `json:"maxBytesPerSec"`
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

	now := time.Now().UTC().Format(time.RFC3339)
	if _, err := sqlDB.Exec(
		`INSERT OR IGNORE INTO relay_settings (id, max_concurrent_sessions, max_bytes_per_sec, idle_timeout_sec, updated_at)
		 VALUES (1, 64, 8388608, 60, ?);`,
		now,
	); err != nil {
		_ = sqlDB.Close()
		return nil, fmt.Errorf("seed relay_settings: %w", err)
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
	return d.sqlDB.Close()
}

func (d *DB) GetRelaySettings() (RelaySettings, error) {
	var s RelaySettings
	err := d.sqlDB.QueryRow(
		`SELECT max_concurrent_sessions, max_bytes_per_sec, idle_timeout_sec, updated_at
		 FROM relay_settings WHERE id = 1;`,
	).Scan(&s.MaxConcurrentSessions, &s.MaxBytesPerSec, &s.IdleTimeoutSec, &s.UpdatedAt)
	return s, err
}

func (d *DB) UpdateRelaySettings(s RelaySettings) (RelaySettings, error) {
	if s.MaxConcurrentSessions < 1 {
		s.MaxConcurrentSessions = 1
	}
	if s.MaxConcurrentSessions > 2048 {
		s.MaxConcurrentSessions = 2048
	}
	if s.MaxBytesPerSec < 64*1024 {
		s.MaxBytesPerSec = 64 * 1024
	}
	if s.IdleTimeoutSec < 10 {
		s.IdleTimeoutSec = 10
	}
	if s.IdleTimeoutSec > 600 {
		s.IdleTimeoutSec = 600
	}
	s.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	_, err := d.sqlDB.Exec(
		`UPDATE relay_settings
		 SET max_concurrent_sessions = ?, max_bytes_per_sec = ?, idle_timeout_sec = ?, updated_at = ?
		 WHERE id = 1;`,
		s.MaxConcurrentSessions, s.MaxBytesPerSec, s.IdleTimeoutSec, s.UpdatedAt,
	)
	return s, err
}
