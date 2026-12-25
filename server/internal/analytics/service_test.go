package analytics

import (
	"context"
	"path/filepath"
	"testing"

	"github.com/liuxia/server/internal/store"
)

func TestAnalyticsRecordingAndProvinceNormalization(t *testing.T) {
	if got := NormalizeProvince("广东"); got != "广东省" {
		t.Fatalf("expected 广东省, got %q", got)
	}
	if got := NormalizeProvince("北京"); got != "北京市" {
		t.Fatalf("expected 北京市, got %q", got)
	}

	db, err := store.Open(filepath.Join(t.TempDir(), "analytics.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer func() {
		_, _ = db.SQL().Exec(`PRAGMA wal_checkpoint(TRUNCATE);`)
		_ = db.Close()
	}()

	svc := NewService(db)
	svc.DisableRemoteGeoLookup()
	// Pre-seed cache for deterministic offline test
	_, _ = db.SQL().Exec(`INSERT INTO ip_geo_cache (ip, country, province, city, isp, updated_at) VALUES ('113.108.1.1', '中国', '广东省', '深圳市', '中国电信', '2026-12-25T00:00:00Z');`)
	_, _ = db.SQL().Exec(`INSERT INTO ip_geo_cache (ip, country, province, city, isp, updated_at) VALUES ('101.226.1.1', '中国', '上海市', '上海市', '中国联通', '2026-12-25T00:00:00Z');`)

	svc.RecordEvent("113.108.1.1", "Mozilla/5.0 Windows", "web_visit", "desktop", "", "/", "")
	svc.RecordEvent("113.108.1.1", "Mozilla/5.0 Windows", "apk_download", "desktop", "1.2.0", "/dl/latest", "")
	svc.RecordEvent("101.226.1.1", "OkHttp/4.12", "app_launch", "android", "1.2.0", "/api/v1/client/check-update", "dev-hash-1")
	svc.RecordEvent("192.168.1.25", "Mozilla/5.0 Android", "signal_connect", "mobile", "", "/api/v1/ws/signal", "")

	ov, err := svc.GetOverview(context.Background(), 7)
	if err != nil {
		t.Fatalf("get overview: %v", err)
	}
	if ov.Summary.TotalUniqueUsers != 3 {
		t.Fatalf("expected 3 unique users, got %d", ov.Summary.TotalUniqueUsers)
	}
	if ov.Summary.TotalEvents != 4 {
		t.Fatalf("expected 4 events, got %d", ov.Summary.TotalEvents)
	}
	if ov.Summary.ProvinceCount != 2 {
		t.Fatalf("expected 2 non-LAN provinces, got %d", ov.Summary.ProvinceCount)
	}
	if len(ov.DailyTrend) != 7 {
		t.Fatalf("expected 7 trend days, got %d", len(ov.DailyTrend))
	}
	if len(ov.RecentVisits) != 4 {
		t.Fatalf("expected 4 recent visits, got %d", len(ov.RecentVisits))
	}
}
