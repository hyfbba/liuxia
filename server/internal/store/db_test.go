package store_test

import (
	"path/filepath"
	"testing"

	"github.com/liuxia/server/internal/store"
)

func TestOpenInitializesWALAndMetadataTablesWithoutUserFiles(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "liuxia.db")
	db, err := store.Open(dbPath)
	if err != nil {
		t.Fatalf("Open() failed: %v", err)
	}
	defer func() {
		_, _ = db.SQL().Exec("PRAGMA wal_checkpoint(TRUNCATE);")
		_ = db.Close()
	}()

	var journalMode string
	if err := db.SQL().QueryRow("PRAGMA journal_mode;").Scan(&journalMode); err != nil {
		t.Fatalf("query journal_mode: %v", err)
	}
	if journalMode != "wal" {
		t.Fatalf("expected WAL journal_mode, got %q", journalMode)
	}

	requiredTables := []string{
		"admin_users",
		"app_releases",
		"resource_packs",
		"cloud_configs",
		"crash_reports",
		"relay_settings",
		"audit_logs",
	}
	for _, tbl := range requiredTables {
		var name string
		err := db.SQL().QueryRow(
			"SELECT name FROM sqlite_master WHERE type='table' AND name=?;",
			tbl,
		).Scan(&name)
		if err != nil {
			t.Fatalf("expected table %q to exist: %v", tbl, err)
		}
	}

	var forbidden string
	err = db.SQL().QueryRow(
		"SELECT name FROM sqlite_master WHERE type='table' AND name='user_files';",
	).Scan(&forbidden)
	if err == nil {
		t.Fatalf("forbidden table user_files must not exist")
	}

	settings, err := db.GetRelaySettings()
	if err != nil {
		t.Fatalf("GetRelaySettings() failed: %v", err)
	}
	if settings.MaxConcurrentSessions != 64 || settings.MaxBytesPerSec != 8*1024*1024 || settings.IdleTimeoutSec != 60 {
		t.Fatalf("unexpected default relay settings: %+v", settings)
	}
}
