package httpapi

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/liuxia/server/internal/analytics"
	"github.com/liuxia/server/internal/announcements"
	"github.com/liuxia/server/internal/auth"
	"github.com/liuxia/server/internal/config"
	"github.com/liuxia/server/internal/release"
	"github.com/liuxia/server/internal/security"
	"github.com/liuxia/server/internal/signaling"
	"github.com/liuxia/server/internal/store"
)

func setupHardeningTestServer(t *testing.T) (*httptest.Server, Deps, *http.Cookie) {
	t.Helper()
	dataDir := t.TempDir()
	db, err := store.Open(filepath.Join(dataDir, "hardening.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	_, _ = db.SQL().Exec(`PRAGMA journal_mode=DELETE;`)
	t.Cleanup(func() { _ = db.Close() })

	authMgr := auth.NewManager(db, []byte("hardening-test-secret-key-32byte"))
	if _, _, err := authMgr.EnsureAdmin(context.Background(), "admin", "AdminPass#2026!"); err != nil {
		t.Fatalf("EnsureAdmin: %v", err)
	}
	anaSvc := analytics.NewService(db)
	anaSvc.DisableRemoteGeoLookup()
	annSvc := announcements.NewService(db)
	relSvc := release.NewService(db, filepath.Join(dataDir, "releases"))
	blSvc := security.NewBlocklistService(db)
	sigHub := signaling.NewHub([]byte("hardening-salt-123"), true)

	deps := Deps{
		Config:        config.Config{DataDir: dataDir, TrustProxy: true},
		DB:            db,
		Auth:          authMgr,
		Analytics:     anaSvc,
		Announcements: annSvc,
		Releases:      relSvc,
		Blocklist:     blSvc,
		Signaling:     sigHub,
		StartedAt:     time.Now(),
	}
	ts := httptest.NewServer(NewHandler(deps))
	t.Cleanup(ts.Close)

	resp, err := http.Post(ts.URL+"/api/v1/admin/login", "application/json", bytes.NewBufferString(`{"username":"admin","password":"AdminPass#2026!"}`))
	if err != nil {
		t.Fatalf("admin login: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK || len(resp.Cookies()) == 0 {
		t.Fatalf("admin login failed: status=%d", resp.StatusCode)
	}
	return ts, deps, resp.Cookies()[0]
}

func TestSecurityHeadersAndCSRFOriginGuard(t *testing.T) {
	ts, _, cookie := setupHardeningTestServer(t)

	// 1. Security headers present on health response
	resp, err := http.Get(ts.URL + "/api/v1/health")
	if err != nil {
		t.Fatalf("GET health: %v", err)
	}
	resp.Body.Close()
	if got := resp.Header.Get("X-Content-Type-Options"); got != "nosniff" {
		t.Fatalf("expected X-Content-Type-Options nosniff, got %q", got)
	}
	if got := resp.Header.Get("X-Frame-Options"); got != "DENY" {
		t.Fatalf("expected X-Frame-Options DENY, got %q", got)
	}
	if got := resp.Header.Get("Permissions-Policy"); !strings.Contains(got, "camera=(self)") {
		t.Fatalf("expected Permissions-Policy header, got %q", got)
	}
	if got := resp.Header.Get("Content-Security-Policy"); !strings.Contains(got, "frame-ancestors 'none'") || !strings.Contains(got, "script-src 'self'") {
		t.Fatalf("expected hardened Content-Security-Policy header, got %q", got)
	}

	// 2. Cross-origin POST to admin endpoint MUST be rejected with 403
	crossOriginReq, _ := http.NewRequest(
		http.MethodPost,
		ts.URL+"/api/v1/admin/announcements",
		bytes.NewBufferString(`{"title":"csrf","content":"blocked","level":"info","enabled":true}`),
	)
	crossOriginReq.Header.Set("Content-Type", "application/json")
	crossOriginReq.Header.Set("Origin", "https://evil.example.com")
	crossOriginReq.AddCookie(cookie)
	res1, err := http.DefaultClient.Do(crossOriginReq)
	if err != nil {
		t.Fatalf("cross-origin request: %v", err)
	}
	res1.Body.Close()
	if res1.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for cross-origin admin POST, got %d", res1.StatusCode)
	}

	// 3. Cross-site Sec-Fetch-Site MUST be rejected with 403
	crossSiteReq, _ := http.NewRequest(
		http.MethodPost,
		ts.URL+"/api/v1/admin/announcements",
		bytes.NewBufferString(`{"title":"csrf2","content":"blocked","level":"info","enabled":true}`),
	)
	crossSiteReq.Header.Set("Content-Type", "application/json")
	crossSiteReq.Header.Set("Sec-Fetch-Site", "cross-site")
	crossSiteReq.AddCookie(cookie)
	res2, err := http.DefaultClient.Do(crossSiteReq)
	if err != nil {
		t.Fatalf("cross-site request: %v", err)
	}
	res2.Body.Close()
	if res2.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for cross-site Sec-Fetch-Site admin POST, got %d", res2.StatusCode)
	}

	// 4. Same-origin POST MUST succeed (201)
	sameOriginReq, _ := http.NewRequest(
		http.MethodPost,
		ts.URL+"/api/v1/admin/announcements",
		bytes.NewBufferString(`{"title":"合法公告","content":"同源放行","level":"info","enabled":true}`),
	)
	sameOriginReq.Header.Set("Content-Type", "application/json")
	sameOriginReq.Header.Set("Origin", ts.URL)
	sameOriginReq.Header.Set("Sec-Fetch-Site", "same-origin")
	sameOriginReq.AddCookie(cookie)
	res3, err := http.DefaultClient.Do(sameOriginReq)
	if err != nil {
		t.Fatalf("same-origin request: %v", err)
	}
	res3.Body.Close()
	if res3.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 for same-origin admin POST, got %d", res3.StatusCode)
	}
}

func TestIPBlocklistBlocksDownloadRouteAndBotsDoNotInflateDownloads(t *testing.T) {
	ts, deps, _ := setupHardeningTestServer(t)

	// Seed a valid published APK release
	rel, err := deps.Releases.Create(context.Background(), release.CreateInput{
		VersionName:    "1.3.6",
		VersionCode:    114,
		ABI:            "arm64-v8a",
		Channel:        "stable",
		RolloutPercent: 100,
		Status:         "published",
	}, bytes.NewReader([]byte("PK\x03\x04fake-apk-payload-for-test")))
	if err != nil {
		t.Fatalf("seed release: %v", err)
	}

	// 1. Automated curl request to /dl/latest must NOT increment download count or analytics
	botReq, _ := http.NewRequest(http.MethodGet, ts.URL+"/dl/latest?abi=arm64-v8a", nil)
	botReq.Header.Set("User-Agent", "curl/8.5.0")
	botReq.Header.Set("X-Real-IP", "60.205.223.8")
	botRes, err := http.DefaultClient.Do(botReq)
	if err != nil {
		t.Fatalf("bot download: %v", err)
	}
	botRes.Body.Close()
	if botRes.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for /dl/latest, got %d", botRes.StatusCode)
	}
	gotAfterBot, _ := deps.Releases.GetByID(context.Background(), rel.ID)
	if gotAfterBot.DownloadCount != 0 {
		t.Fatalf("expected curl bot NOT to increment download count, got %d", gotAfterBot.DownloadCount)
	}

	// 2. Real browser request MUST increment download count
	humanReq, _ := http.NewRequest(http.MethodGet, ts.URL+"/dl/latest?abi=arm64-v8a", nil)
	humanReq.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0")
	humanReq.Header.Set("X-Real-IP", "113.108.1.99")
	humanRes, err := http.DefaultClient.Do(humanReq)
	if err != nil {
		t.Fatalf("human download: %v", err)
	}
	humanRes.Body.Close()
	gotAfterHuman, _ := deps.Releases.GetByID(context.Background(), rel.ID)
	if gotAfterHuman.DownloadCount != 1 {
		t.Fatalf("expected real browser to increment download count to 1, got %d", gotAfterHuman.DownloadCount)
	}

	// 3. Blocked IP MUST receive 403 on /dl/latest too
	if _, err := deps.Blocklist.Add(context.Background(), "203.0.113.77", "scanner abuse", 24); err != nil {
		t.Fatalf("block IP: %v", err)
	}
	blockedReq := httptest.NewRequest(http.MethodGet, "/dl/latest?abi=arm64-v8a", nil)
	blockedReq.Header.Set("X-Real-IP", "203.0.113.77")
	rec := httptest.NewRecorder()
	NewHandler(deps).ServeHTTP(rec, blockedReq)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for blocked IP on /dl/latest, got %d", rec.Code)
	}
}

func TestPublicPushHubPerIPConnectionCap(t *testing.T) {
	hub := NewPublicPushHub()
	var unsubs []func() int
	for i := 0; i < 3; i++ {
		_, _, unsub, ok := hub.TrySubscribeWithCap("devA", "198.51.100.10", 3, 10)
		if !ok {
			t.Fatalf("expected subscription %d to succeed", i)
		}
		unsubs = append(unsubs, unsub)
	}
	// 4th from same IP must be rejected
	if _, _, _, ok := hub.TrySubscribeWithCap("devB", "198.51.100.10", 3, 10); ok {
		t.Fatalf("expected 4th concurrent SSE from same IP to be rejected")
	}
	// Different IP still succeeds
	_, _, unsubOther, ok := hub.TrySubscribeWithCap("devC", "198.51.100.11", 3, 10)
	if !ok {
		t.Fatalf("expected different IP to succeed")
	}
	defer unsubOther()

	// Releasing one slot for first IP frees capacity
	unsubs[0]()
	_, _, unsubRetry, ok := hub.TrySubscribeWithCap("devB", "198.51.100.10", 3, 10)
	if !ok {
		t.Fatalf("expected subscription to succeed after previous stream closed")
	}
	unsubRetry()
	for _, u := range unsubs[1:] {
		u()
	}
}
