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
		_, _ = db.SQL().Exec(`PRAGMA journal_mode=DELETE;`)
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
	if len(richOv.OSStats) == 0 || richOv.OSStats[0].Label != "微软桌面系统" {
		t.Fatalf("expected 微软桌面系统 OS stat, got %+v", richOv.OSStats)
	}
	if len(richOv.BrowserStats) == 0 || richOv.BrowserStats[0].Label != "微软浏览器" {
		t.Fatalf("expected 微软浏览器 browser stat, got %+v", richOv.BrowserStats)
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
	if richOv.RecentVisits[1].Timezone != "北京时间（上海）" {
		t.Fatalf("expected Chinese timezone 北京时间（上海）, got %q", richOv.RecentVisits[1].Timezone)
	}
}

func TestLegacyRawPathsAndEnglishMetadataNormalizedToChinese(t *testing.T) {
	db, err := store.Open(filepath.Join(t.TempDir(), "legacy-analytics.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer func() {
		_, _ = db.SQL().Exec(`PRAGMA wal_checkpoint(TRUNCATE);`)
		_, _ = db.SQL().Exec(`PRAGMA journal_mode=DELETE;`)
		_ = db.Close()
	}()

	svc := NewService(db)
	svc.DisableRemoteGeoLookup()
	now := time.Now().UTC().Format(time.RFC3339)

	// Simulate legacy production rows before action_detail / Chinese OS normalization existed
	legacyRows := []struct {
		vHash, ev, path, osName, browser, device, tz, action string
	}{
		{"v1", "signal_connect", "/api/v1/ws/signal", "Windows 10/11", "微软 Edge", "Windows 电脑", "Asia/Shanghai", ""},
		{"v2", "web_visit", "/", "Windows 10/11", "谷歌内核浏览器", "Windows 电脑", "Asia/Shanghai", ""},
		{"v3", "app_launch", "/api/v1/client/check-update", "Linux 系统", "QQ 浏览器", "安卓客户端", "", ""},
		{"v4", "web_visit", "/transfer", "Windows 系统", "谷歌内核浏览器", "Windows 电脑", "", ""},
		{"v5", "apk_download", "/dl/latest", "Windows 10/11", "微软 Edge", "Windows 电脑", "", ""},
		{"v6", "apk_download", "/api/v1/public/releases/21/download", "Windows 10/11", "谷歌内核浏览器", "Windows 电脑", "", ""},
		{"v7", "apk_download", "/api/v1/public/releases/19/download", "Windows 10/11", "谷歌内核浏览器", "Windows 电脑", "", ""},
		{"v8", "apk_download", "/api/v1/public/releases/17/download", "Windows 10/11", "谷歌内核浏览器", "Windows 电脑", "", ""},
	}
	for _, r := range legacyRows {
		_, err := db.SQL().Exec(
			`INSERT INTO usage_events (
				visitor_hash, ip, country, province, city, isp, event_type, client_type, app_version, path,
				os_name, browser_name, device_model, timezone, action_detail, created_at
			) VALUES (?, '113.108.1.1', '中国', '广东省', '深圳市', '中国电信', ?, 'desktop', '', ?, ?, ?, ?, ?, ?, ?);`,
			r.vHash, r.ev, r.path, r.osName, r.browser, r.device, r.tz, r.action, now,
		)
		if err != nil {
			t.Fatalf("seed legacy row: %v", err)
		}
	}

	ov, err := svc.GetOverview(context.Background(), 7)
	if err != nil {
		t.Fatalf("get overview: %v", err)
	}

	// 1. ActionStats must NEVER contain raw paths like /api/v1/ or /dl/ or bare "/"
	var downloadCount int64
	for _, a := range ov.ActionStats {
		if a.Label == "/" || a.Label == "/transfer" || a.Label == "/dl/latest" || len(a.Label) >= 4 && a.Label[:4] == "/api" {
			t.Fatalf("found unlocalized raw path in ActionStats: %+v", a)
		}
		if a.Label == "下载安卓安装包" {
			downloadCount = a.Count
		}
	}
	// /dl/latest + releases/21 + releases/19 + releases/17 must merge into 4
	if downloadCount != 4 {
		t.Fatalf("expected merged 下载安卓安装包 count=4, got %d (all: %+v)", downloadCount, ov.ActionStats)
	}

	// 2. OSStats must normalize legacy Windows 10/11 & Windows 系统 into 微软桌面系统 (and Linux 系统 into 开源桌面系统)
	var msCount int64
	for _, o := range ov.OSStats {
		if o.Label == "Windows 10/11" || o.Label == "Windows 系统" || o.Label == "Linux 系统" {
			t.Fatalf("found raw English OS label in OSStats: %+v", o)
		}
		if o.Label == "微软桌面系统" {
			msCount = o.Count
		}
	}
	if msCount != 7 {
		t.Fatalf("expected merged 微软桌面系统 count=7, got %d (all: %+v)", msCount, ov.OSStats)
	}

	// 3. BrowserStats must normalize legacy 微软 Edge & QQ 浏览器
	for _, b := range ov.BrowserStats {
		if b.Label == "微软 Edge" || b.Label == "QQ 浏览器" {
			t.Fatalf("found raw English browser label in BrowserStats: %+v", b)
		}
	}

	// 4. RecentVisits must expose humanized Chinese ActionDetail, OSName, BrowserName, DeviceModel, Timezone
	for _, v := range ov.RecentVisits {
		if v.ActionDetail == "" || v.ActionDetail == "/" || (len(v.ActionDetail) >= 4 && v.ActionDetail[:4] == "/api") {
			t.Fatalf("expected Chinese actionDetail on recent visit, got %+v", v)
		}
		if v.OSName == "Windows 10/11" || v.BrowserName == "微软 Edge" || v.DeviceModel == "Windows 电脑" || v.Timezone == "Asia/Shanghai" {
			t.Fatalf("expected pure Chinese metadata on recent visit, got %+v", v)
		}
	}

	// 5. ISP / cellular network / overseas English geo / synonym actions normalize cleanly to Chinese
	if got := normalizeISP("China Mobile communications corporation"); got != "中国移动" {
		t.Fatalf("expected 中国移动, got %q", got)
	}
	if got := normalizeISP("Chinanet"); got != "中国电信" {
		t.Fatalf("expected 中国电信, got %q", got)
	}
	if got := normalizeISP("Hangzhou Alibaba Advertising Co"); got != "阿里云网络" {
		t.Fatalf("expected 阿里云网络, got %q", got)
	}
	if got := normalizeNetwork("cellular"); got != "蜂窝移动网络" {
		t.Fatalf("expected 蜂窝移动网络, got %q", got)
	}
	if got := normalizeDisplayProvince("比利时", "Brussels Capital"); got != "海外 · 比利时" {
		t.Fatalf("expected 海外 · 比利时, got %q", got)
	}
	if got := humanizeActionDetail("signal_connect", "/api/v1/ws/signal", "建立局域网直连信令"); got != "局域网设备互传配对" {
		t.Fatalf("expected deduplicated 局域网设备互传配对, got %q", got)
	}

	// 6. Summary must expose real yesterday deltas and 7-day sparkline points
	yesterdayTS := time.Now().In(cnZone).AddDate(0, 0, -1).UTC().Format(time.RFC3339)
	_, err = db.SQL().Exec(
		`INSERT INTO usage_events (visitor_hash, ip, country, province, city, isp, event_type, client_type, app_version, path, created_at)
		 VALUES ('yest_u1', '113.108.1.9', '中国', '广东省', '深圳市', '中国电信', 'apk_download', 'desktop', '1.3.2', '/dl/latest', ?);`,
		yesterdayTS,
	)
	if err != nil {
		t.Fatalf("seed yesterday row: %v", err)
	}
	sum := svc.Summary(context.Background())
	if sum.YesterdayUniqueUsers != 1 || sum.YesterdayEvents != 1 || sum.YesterdayDownloads != 1 {
		t.Fatalf("expected yesterday stats (1/1/1), got %+v", sum)
	}
	if sum.TodayDownloads != 4 {
		t.Fatalf("expected todayDownloads=4, got %d", sum.TodayDownloads)
	}
	if len(sum.Sparkline7d) != 7 {
		t.Fatalf("expected 7 sparkline points, got %d", len(sum.Sparkline7d))
	}
}
