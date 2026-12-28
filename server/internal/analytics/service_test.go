package analytics

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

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

	// Single visit delete
	targetID := ov.RecentVisits[0].ID
	if err := svc.DeleteVisit(context.Background(), targetID); err != nil {
		t.Fatalf("DeleteVisit: %v", err)
	}
	if err := svc.DeleteVisit(context.Background(), targetID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound deleting same id twice, got %v", err)
	}

	// Delete by IP
	deletedByIP, err := svc.ClearVisits(context.Background(), ClearOptions{Mode: "ip", IP: "113.108.1.1"})
	if err != nil {
		t.Fatalf("ClearVisits ip: %v", err)
	}
	if deletedByIP != 2 {
		t.Fatalf("expected 2 deleted for 113.108.1.1, got %d", deletedByIP)
	}

	// Delete older_than
	oldTS := time.Now().UTC().AddDate(0, 0, -20).Format(time.RFC3339)
	_, _ = db.SQL().Exec(`INSERT INTO usage_events (visitor_hash, ip, country, province, city, isp, event_type, client_type, app_version, path, created_at) VALUES ('oldv', '8.8.8.8', '美国', '未知地区', '', '', 'web_visit', 'desktop', '', '/', ?);`, oldTS)
	deletedOld, err := svc.ClearVisits(context.Background(), ClearOptions{Mode: "older_than", OlderThanDays: 7})
	if err != nil {
		t.Fatalf("ClearVisits older_than: %v", err)
	}
	if deletedOld != 1 {
		t.Fatalf("expected 1 old visit deleted, got %d", deletedOld)
	}

	// Clear all + geo cache
	deletedAll, err := svc.ClearVisits(context.Background(), ClearOptions{Mode: "all", ClearGeoCache: true})
	if err != nil {
		t.Fatalf("ClearVisits all: %v", err)
	}
	if deletedAll != 1 {
		t.Fatalf("expected 1 remaining visit deleted, got %d", deletedAll)
	}

	afterOv, err := svc.GetOverview(context.Background(), 7)
	if err != nil {
		t.Fatalf("get overview after clear: %v", err)
	}
	if afterOv.Summary.TotalEvents != 0 || afterOv.Summary.TotalUniqueUsers != 0 || len(afterOv.RecentVisits) != 0 {
		t.Fatalf("expected empty analytics after clear all, got %+v", afterOv.Summary)
	}
	if afterOv.ProvinceStats == nil {
		t.Fatalf("expected non-nil empty ProvinceStats slice")
	}

	// Invalid clear mode should error
	if _, err := svc.ClearVisits(context.Background(), ClearOptions{Mode: "older_than", OlderThanDays: 0}); !errors.Is(err, ErrInvalidClearMode) {
		t.Fatalf("expected ErrInvalidClearMode for 0 days, got %v", err)
	}
	if _, err := svc.ClearVisits(context.Background(), ClearOptions{Mode: "ip", IP: "   "}); !errors.Is(err, ErrInvalidClearMode) {
		t.Fatalf("expected ErrInvalidClearMode for blank IP, got %v", err)
	}

	// Rich visitor telemetry: OS/browser/device/screen/referrer/dwell update & multi-dimension stats
	svc.RecordEventWithMeta(
		"113.108.1.1",
		"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
		"web_visit",
		"desktop",
		"",
		"/",
		"vis_rich_1",
		VisitMeta{
			ScreenRes:    "2560×1440",
			Referrer:     "https://github.com/hyfbba/liuxia",
			Language:     "zh-CN",
			Timezone:     "Asia/Shanghai",
			NetworkType:  "4g",
			HardwareSpec: "16核 · 8GB内存",
			ActionDetail: "访问流匣官网首页",
		},
	)
	// Dwell heartbeat updates previous web_visit without inflating TotalEvents
	svc.RecordEventWithMeta("113.108.1.1", "", "page_dwell", "desktop", "", "/", "vis_rich_1", VisitMeta{DwellSec: 42})
	svc.RecordEventWithMeta("113.108.1.1", "", "tool_use", "desktop", "", "/", "vis_rich_1", VisitMeta{ActionDetail: "打开证件水印工坊"})

	richOv, err := svc.GetOverview(context.Background(), 7)
	if err != nil {
		t.Fatalf("get rich overview: %v", err)
	}
	if richOv.Summary.TotalEvents != 2 {
		t.Fatalf("expected 2 events (page_dwell must not inflate count), got %d", richOv.Summary.TotalEvents)
	}
	if richOv.Summary.AvgDwellSec != 42 {
		t.Fatalf("expected avgDwellSec 42, got %d", richOv.Summary.AvgDwellSec)
	}
	if len(richOv.HourlyTrend) != 24 {
		t.Fatalf("expected 24 hourly buckets, got %d", len(richOv.HourlyTrend))
	}
	if len(richOv.OSStats) == 0 || richOv.OSStats[0].Label != "Windows 10/11" {
		t.Fatalf("expected Windows 10/11 OS stat, got %+v", richOv.OSStats)
	}
	if len(richOv.BrowserStats) == 0 || richOv.BrowserStats[0].Label != "微软 Edge" {
		t.Fatalf("expected 微软 Edge browser stat, got %+v", richOv.BrowserStats)
	}
	if len(richOv.ReferrerStats) == 0 || richOv.ReferrerStats[0].Label != "开源代码库跳转" {
		t.Fatalf("expected 开源代码库跳转 referrer stat, got %+v", richOv.ReferrerStats)
	}
	if len(richOv.FunnelStats) != 4 || richOv.FunnelStats[2].Count != 1 {
		t.Fatalf("expected 4-step funnel with tool/transfer count 1, got %+v", richOv.FunnelStats)
	}
	if len(richOv.RecentVisits) != 2 || richOv.RecentVisits[1].DwellSec != 42 || richOv.RecentVisits[1].ScreenRes != "2560×1440" {
		t.Fatalf("expected enriched recent visit with dwell=42 and screenRes, got %+v", richOv.RecentVisits)
	}
}
