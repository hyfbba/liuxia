package httpapi

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"github.com/liuxia/server/internal/alerts"
	"github.com/liuxia/server/internal/analytics"
	"github.com/liuxia/server/internal/announcements"
	"github.com/liuxia/server/internal/auth"
	"github.com/liuxia/server/internal/config"
	"github.com/liuxia/server/internal/feedback"
	"github.com/liuxia/server/internal/relay"
	"github.com/liuxia/server/internal/release"
	"github.com/liuxia/server/internal/security"
	"github.com/liuxia/server/internal/signaling"
	"github.com/liuxia/server/internal/store"
	"github.com/liuxia/server/internal/telemetry"
)

func setupFullBlocklistServer(t *testing.T) (*httptest.Server, Deps, *http.Cookie, string) {
	t.Helper()
	dataDir := t.TempDir()
	webDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(webDir, "index.html"), []byte("<!doctype html><html><body>LIUXIA_HOME</body></html>"), 0o644); err != nil {
		t.Fatalf("write index.html: %v", err)
	}
	if err := os.MkdirAll(filepath.Join(webDir, "downloads"), 0o755); err != nil {
		t.Fatalf("mkdir downloads: %v", err)
	}
	if err := os.WriteFile(filepath.Join(webDir, "downloads", "liuxia-desktop-setup.exe"), []byte("MZ-fake-desktop-installer"), 0o644); err != nil {
		t.Fatalf("write setup.exe: %v", err)
	}
	if err := os.MkdirAll(filepath.Join(webDir, "assets"), 0o755); err != nil {
		t.Fatalf("mkdir assets: %v", err)
	}
	if err := os.WriteFile(filepath.Join(webDir, "assets", "app.js"), []byte("console.log('ok')"), 0o644); err != nil {
		t.Fatalf("write app.js: %v", err)
	}

	db, err := store.Open(filepath.Join(dataDir, "bl.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	_, _ = db.SQL().Exec(`PRAGMA journal_mode=DELETE;`)
	t.Cleanup(func() { _ = db.Close() })

	authMgr := auth.NewManager(db, []byte("blocklist-hardening-secret-32byte"))
	if _, _, err := authMgr.EnsureAdmin(context.Background(), "admin", "AdminPass#2026!"); err != nil {
		t.Fatalf("EnsureAdmin: %v", err)
	}
	anaSvc := analytics.NewService(db)
	anaSvc.DisableRemoteGeoLookup()
	annSvc := announcements.NewService(db)
	fbSvc := feedback.NewService(db)
	telSvc := telemetry.NewService(db)
	blSvc := security.NewBlocklistService(db)
	alertSvc := alerts.NewService(db)
	relSvc := release.NewService(db, filepath.Join(dataDir, "releases"))
	sigHub := signaling.NewHub([]byte("bl-salt-123"), true)
	relBroker := relay.NewBroker(db, sigHub)

	deps := Deps{
		Config:        config.Config{DataDir: dataDir, WebDir: webDir, TrustProxy: true},
		DB:            db,
		Auth:          authMgr,
		Analytics:     anaSvc,
		Announcements: annSvc,
		Alerts:        alertSvc,
		Releases:      relSvc,
		Feedback:      fbSvc,
		Telemetry:     telSvc,
		Blocklist:     blSvc,
		Signaling:     sigHub,
		Relay:         relBroker,
		StartedAt:     time.Now(),
	}
	ts := httptest.NewServer(NewHandler(deps))
	t.Cleanup(ts.Close)

	loginReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/v1/admin/login", bytes.NewBufferString(`{"username":"admin","password":"AdminPass#2026!"}`))
	loginReq.Header.Set("Content-Type", "application/json")
	loginReq.Header.Set("X-Real-IP", "198.51.100.10")
	resp, err := http.DefaultClient.Do(loginReq)
	if err != nil {
		t.Fatalf("admin login: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK || len(resp.Cookies()) == 0 {
		t.Fatalf("admin login failed: status=%d", resp.StatusCode)
	}
	return ts, deps, resp.Cookies()[0], webDir
}

func TestFullPathCIDRBlockingAndSelfLockoutProtection(t *testing.T) {
	ts, deps, cookie, _ := setupFullBlocklistServer(t)

	// 1. Admin CAN directly block a valid IP/CIDR even if it matches admin's own Wi-Fi IP (since /admin is exempt)
	selfCidrReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/v1/admin/security/blocklist", bytes.NewBufferString(`{"ip":"198.51.100.0/24","reason":"same-wifi-test"}`))
	selfCidrReq.Header.Set("Content-Type", "application/json")
	selfCidrReq.Header.Set("X-Real-IP", "198.51.100.10")
	selfCidrReq.AddCookie(cookie)
	resSelf, err := http.DefaultClient.Do(selfCidrReq)
	if err != nil {
		t.Fatalf("self cidr req: %v", err)
	}
	var selfAdded struct {
		ID            int64 `json:"id"`
		SelfIPMatched bool  `json:"selfIpMatched"`
	}
	_ = json.NewDecoder(resSelf.Body).Decode(&selfAdded)
	resSelf.Body.Close()
	if resSelf.StatusCode != http.StatusCreated || !selfAdded.SelfIPMatched {
		t.Fatalf("expected 201 with selfIpMatched=true when blocking own Wi-Fi CIDR, got status=%d body=%+v", resSelf.StatusCode, selfAdded)
	}
	// Admin console remains accessible while public site is blocked; clean up test rule
	delSelf, _ := http.NewRequest(http.MethodDelete, ts.URL+"/api/v1/admin/security/blocklist/1", nil)
	delSelf.Header.Set("X-Real-IP", "198.51.100.10")
	delSelf.AddCookie(cookie)
	delRes, err := http.DefaultClient.Do(delSelf)
	if err != nil {
		t.Fatalf("delete self rule: %v", err)
	}
	delRes.Body.Close()
	if delRes.StatusCode != http.StatusOK {
		t.Fatalf("expected /api/v1/admin/* delete to succeed even while own IP is blocked, got %d", delRes.StatusCode)
	}

	// 2. Overly broad CIDR (/4) and loopback CIDR must be rejected
	for _, bad := range []string{"10.0.0.0/4", "127.0.0.0/8", "0.0.0.0/0", "::/8"} {
		badReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/v1/admin/security/blocklist", bytes.NewBufferString(`{"ip":"`+bad+`","reason":"broad"}`))
		badReq.Header.Set("Content-Type", "application/json")
		badReq.Header.Set("X-Real-IP", "198.51.100.10")
		badReq.AddCookie(cookie)
		r, err := http.DefaultClient.Do(badReq)
		if err != nil {
			t.Fatalf("bad cidr %s: %v", bad, err)
		}
		r.Body.Close()
		if r.StatusCode != http.StatusBadRequest {
			t.Fatalf("expected 400 for invalid/broad CIDR %s, got %d", bad, r.StatusCode)
		}
	}

	// 3. Add a valid /24 CIDR rule (123.6.49.5/24 -> canonical 123.6.49.0/24)
	addReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/v1/admin/security/blocklist", bytes.NewBufferString(`{"ip":"123.6.49.5/24","reason":"运营商浮动网段封禁","ttlHours":24}`))
	addReq.Header.Set("Content-Type", "application/json")
	addReq.Header.Set("X-Real-IP", "198.51.100.10")
	addReq.AddCookie(cookie)
	addRes, err := http.DefaultClient.Do(addReq)
	if err != nil {
		t.Fatalf("add cidr: %v", err)
	}
	var added struct {
		ID     int64  `json:"id"`
		IP     string `json:"ip"`
		IsCIDR bool   `json:"isCidr"`
	}
	_ = json.NewDecoder(addRes.Body).Decode(&added)
	addRes.Body.Close()
	if addRes.StatusCode != http.StatusCreated || added.IP != "123.6.49.0/24" || !added.IsCIDR {
		t.Fatalf("expected canonical CIDR 123.6.49.0/24, status=%d got=%+v", addRes.StatusCode, added)
	}

	// 4. Rule match check endpoint detects IP in subnet WITHOUT incrementing hitCount
	chkReq, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/v1/admin/security/blocklist/check?ip=123.6.49.36", nil)
	chkReq.AddCookie(cookie)
	chkRes, err := http.DefaultClient.Do(chkReq)
	if err != nil {
		t.Fatalf("check ip: %v", err)
	}
	var chkBody struct {
		IP          string              `json:"ip"`
		Blocked     bool                `json:"blocked"`
		MatchedRule *security.BlockedIP `json:"matchedRule"`
	}
	_ = json.NewDecoder(chkRes.Body).Decode(&chkBody)
	chkRes.Body.Close()
	if chkRes.StatusCode != http.StatusOK || !chkBody.Blocked || chkBody.MatchedRule == nil || chkBody.MatchedRule.IP != "123.6.49.0/24" || chkBody.MatchedRule.HitCount != 0 {
		t.Fatalf("unexpected check result: status=%d body=%+v", chkRes.StatusCode, chkBody)
	}

	// 5. Public routes ALL return 403 for 123.6.49.36
	blockedCases := []struct {
		method     string
		path       string
		accept     string
		expectHTML bool
	}{
		{http.MethodGet, "/", "text/html,application/xhtml+xml", true},
		{http.MethodGet, "/transfer", "text/html", true},
		{http.MethodGet, "/downloads/liuxia-desktop-setup.exe", "*/*", false},
		{http.MethodPost, "/api/v1/public/ping", "application/json", false},
	}
	for _, tc := range blockedCases {
		req, _ := http.NewRequest(tc.method, ts.URL+tc.path, bytes.NewBufferString(`{"path":"/"}`))
		req.Header.Set("X-Real-IP", "123.6.49.36")
		req.Header.Set("Accept", tc.accept)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("%s %s: %v", tc.method, tc.path, err)
		}
		ct := resp.Header.Get("Content-Type")
		cc := resp.Header.Get("Cache-Control")
		resp.Body.Close()
		if resp.StatusCode != http.StatusForbidden {
			t.Fatalf("expected 403 for blocked IP on %s %s, got %d", tc.method, tc.path, resp.StatusCode)
		}
		if !strings.Contains(cc, "no-store") {
			t.Fatalf("expected Cache-Control: no-store on blocked %s, got %q", tc.path, cc)
		}
		if tc.expectHTML && !strings.Contains(ct, "text/html") {
			t.Fatalf("expected text/html 403 page for %s, got %q", tc.path, ct)
		}
	}

	// 6. Exempt routes (/api/v1/health, /admin, /assets/app.js) remain accessible even from blocked IP
	for _, p := range []string{"/api/v1/health", "/admin", "/assets/app.js"} {
		req, _ := http.NewRequest(http.MethodGet, ts.URL+p, nil)
		req.Header.Set("X-Real-IP", "123.6.49.36")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("GET %s: %v", p, err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("expected exempt route %s to remain 200, got %d", p, resp.StatusCode)
		}
	}

	// 7. Non-blocked browser downloading /downloads/liuxia-desktop-setup.exe succeeds and increments download analytics
	okDlReq, _ := http.NewRequest(http.MethodGet, ts.URL+"/downloads/liuxia-desktop-setup.exe", nil)
	okDlReq.Header.Set("X-Real-IP", "113.108.1.50")
	okDlReq.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0")
	okDlRes, err := http.DefaultClient.Do(okDlReq)
	if err != nil {
		t.Fatalf("desktop download: %v", err)
	}
	okDlRes.Body.Close()
	if okDlRes.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for allowed desktop download, got %d", okDlRes.StatusCode)
	}
	if sum := deps.Analytics.Summary(context.Background()); sum.TotalDownloads < 1 {
		t.Fatalf("expected desktop download to be tracked in analytics, got totalDownloads=%d", sum.TotalDownloads)
	}

	// 8. Prune expired blocklist rules works cleanly
	pastExp := time.Now().UTC().Add(-2 * time.Hour).Format(time.RFC3339)
	if _, err := deps.DB.SQL().Exec(`INSERT INTO ip_blocklist (ip, reason, hit_count, last_hit_at, expires_at, created_at) VALUES ('203.0.113.200', 'old', 0, '', ?, ?);`, pastExp, pastExp); err != nil {
		t.Fatalf("seed expired rule: %v", err)
	}
	listReq, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/v1/admin/security/blocklist", nil)
	listReq.AddCookie(cookie)
	listRes, err := http.DefaultClient.Do(listReq)
	if err != nil {
		t.Fatalf("list blocklist: %v", err)
	}
	var listBody struct {
		Items []security.BlockedIP `json:"items"`
	}
	_ = json.NewDecoder(listRes.Body).Decode(&listBody)
	listRes.Body.Close()
	foundExpired := false
	for _, it := range listBody.Items {
		if it.IP == "203.0.113.200" && it.Expired {
			foundExpired = true
		}
	}
	if !foundExpired {
		t.Fatalf("expected 203.0.113.200 to be marked expired=true in list: %+v", listBody.Items)
	}

	pruneReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/v1/admin/security/blocklist/prune-expired", nil)
	pruneReq.AddCookie(cookie)
	pruneRes, err := http.DefaultClient.Do(pruneReq)
	if err != nil {
		t.Fatalf("prune expired: %v", err)
	}
	var pruneBody struct {
		Deleted int64 `json:"deleted"`
	}
	_ = json.NewDecoder(pruneRes.Body).Decode(&pruneBody)
	pruneRes.Body.Close()
	if pruneRes.StatusCode != http.StatusOK || pruneBody.Deleted != 1 {
		t.Fatalf("expected 1 expired rule pruned, status=%d body=%+v", pruneRes.StatusCode, pruneBody)
	}
}

func TestBanImmediatelyKicksActiveWebSocketAndSSEAndPresence(t *testing.T) {
	ts, _, cookie, _ := setupFullBlocklistServer(t)

	targetIP := "203.0.113.88"

	// 1. Open active signaling WebSocket from targetIP
	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/api/v1/ws/signal?name=TargetPhone&deviceType=android&visitorId=dev_kick_1"
	wsHdr := http.Header{}
	wsHdr.Set("X-Real-IP", targetIP)
	wsConn, _, err := websocket.DefaultDialer.Dial(wsURL, wsHdr)
	if err != nil {
		t.Fatalf("dial signaling ws: %v", err)
	}
	defer wsConn.Close()
	_ = wsConn.SetReadDeadline(time.Now().Add(3 * time.Second))
	if _, _, err := wsConn.ReadMessage(); err != nil {
		t.Fatalf("read initial welcome: %v", err)
	}

	// 2. Open active public SSE stream from targetIP
	sseCtx, sseCancel := context.WithCancel(context.Background())
	defer sseCancel()
	sseReq, _ := http.NewRequestWithContext(sseCtx, http.MethodGet, ts.URL+"/api/v1/public/stream?deviceId=web_kick_1&clientType=desktop", nil)
	sseReq.Header.Set("X-Real-IP", targetIP)
	sseResp, err := http.DefaultClient.Do(sseReq)
	if err != nil {
		t.Fatalf("open public sse: %v", err)
	}
	defer sseResp.Body.Close()
	sseReader := bufio.NewReader(sseResp.Body)
	// Read until first blank line (init event)
	for {
		line, rerr := sseReader.ReadString('\n')
		if rerr != nil {
			t.Fatalf("read init sse: %v", rerr)
		}
		if line == "\n" {
			break
		}
	}

	// 3. Ban targetIP via admin API
	banReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/v1/admin/security/blocklist", bytes.NewBufferString(`{"ip":"`+targetIP+`","reason":"即时踢断测试","ttlHours":24}`))
	banReq.Header.Set("Content-Type", "application/json")
	banReq.Header.Set("X-Real-IP", "198.51.100.10")
	banReq.AddCookie(cookie)
	banRes, err := http.DefaultClient.Do(banReq)
	if err != nil {
		t.Fatalf("ban targetIP: %v", err)
	}
	var banResp struct {
		KickedConnections int `json:"kickedConnections"`
		KickedSignal      int `json:"kickedSignal"`
		KickedStream      int `json:"kickedStream"`
		KickedPresence    int `json:"kickedPresence"`
	}
	_ = json.NewDecoder(banRes.Body).Decode(&banResp)
	banRes.Body.Close()
	if banRes.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 ban response, got %d", banRes.StatusCode)
	}
	if banResp.KickedSignal < 1 || banResp.KickedStream < 1 || banResp.KickedConnections < 2 {
		t.Fatalf("expected live WS and SSE to be immediately kicked, got %+v", banResp)
	}

	// 4. Verify WebSocket actually closed promptly
	wsClosed := make(chan error, 1)
	go func() {
		_ = wsConn.SetReadDeadline(time.Now().Add(2 * time.Second))
		for {
			if _, _, err := wsConn.ReadMessage(); err != nil {
				wsClosed <- err
				return
			}
		}
	}()
	select {
	case err := <-wsClosed:
		if err == nil {
			t.Fatalf("expected ws error after kick")
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for signaling WebSocket to close after ban")
	}

	// 5. Verify SSE received `event: blocked` and closed
	gotBlockedEvent := false
	doneSSE := make(chan struct{})
	go func() {
		defer close(doneSSE)
		for {
			line, rerr := sseReader.ReadString('\n')
			if strings.Contains(line, "event: blocked") {
				gotBlockedEvent = true
			}
			if rerr != nil {
				return
			}
		}
	}()
	select {
	case <-doneSSE:
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for public SSE stream to terminate after ban")
	}
	if !gotBlockedEvent {
		t.Fatalf("expected public SSE stream to receive 'event: blocked' before closing")
	}
}

func TestDeviceBanBlocksAcrossIPChangesAndAllowsSameWifiAdmin(t *testing.T) {
	ts, _, cookie, _ := setupFullBlocklistServer(t)

	sharedWifiIP := "198.51.100.10" // Exact same IP as admin!
	phoneDevID := "phone_redmi_k90_test"

	// 1. Phone visits /api/v1/public/presence on the SAME Wi-Fi IP as admin and receives lx_did cookie
	presReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/v1/public/presence", bytes.NewBufferString(`{"deviceId":"`+phoneDevID+`","status":"online","deviceName":"Redmi K90","clientType":"mobile"}`))
	presReq.Header.Set("Content-Type", "application/json")
	presReq.Header.Set("X-Real-IP", sharedWifiIP)
	presRes, err := http.DefaultClient.Do(presReq)
	if err != nil {
		t.Fatalf("presence: %v", err)
	}
	var lxDidCookie *http.Cookie
	for _, c := range presRes.Cookies() {
		if c.Name == deviceBlockCookieName {
			lxDidCookie = c
		}
	}
	presRes.Body.Close()
	if presRes.StatusCode != http.StatusOK || lxDidCookie == nil || lxDidCookie.Value != phoneDevID {
		t.Fatalf("expected 200 and lx_did cookie=%s, status=%d cookie=%v", phoneDevID, presRes.StatusCode, lxDidCookie)
	}

	// 2. Admin bans device:phone_redmi_k90_test (works even though phone is on admin's exact Wi-Fi IP!)
	banReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/v1/admin/security/blocklist", bytes.NewBufferString(`{"ip":"device:`+phoneDevID+`","reason":"同网设备精准封禁测试","ttlHours":24}`))
	banReq.Header.Set("Content-Type", "application/json")
	banReq.Header.Set("X-Real-IP", sharedWifiIP)
	banReq.AddCookie(cookie)
	banRes, err := http.DefaultClient.Do(banReq)
	if err != nil {
		t.Fatalf("ban device: %v", err)
	}
	var banBody struct {
		IP             string `json:"ip"`
		IsDevice       bool   `json:"isDevice"`
		KickedPresence int    `json:"kickedPresence"`
	}
	_ = json.NewDecoder(banRes.Body).Decode(&banBody)
	banRes.Body.Close()
	if banRes.StatusCode != http.StatusCreated || !banBody.IsDevice || banBody.KickedPresence < 1 {
		t.Fatalf("expected 201 device ban kicking presence, status=%d body=%+v", banRes.StatusCode, banBody)
	}

	// 3. Even if the phone switches to a brand-new 5G IP (123.6.49.99), GET / with lx_did cookie is blocked (403)!
	homeReq, _ := http.NewRequest(http.MethodGet, ts.URL+"/", nil)
	homeReq.Header.Set("X-Real-IP", "123.6.49.99")
	homeReq.Header.Set("Accept", "text/html")
	homeReq.AddCookie(lxDidCookie)
	homeRes, err := http.DefaultClient.Do(homeReq)
	if err != nil {
		t.Fatalf("banned device GET /: %v", err)
	}
	homeRes.Body.Close()
	if homeRes.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for banned device on new 5G IP, got %d", homeRes.StatusCode)
	}

	// 4. POST /api/v1/public/presence from the banned deviceId without cookie is ALSO blocked (403)!
	presReq2, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/v1/public/presence", bytes.NewBufferString(`{"deviceId":"`+phoneDevID+`","status":"online","deviceName":"Redmi K90","clientType":"android"}`))
	presReq2.Header.Set("Content-Type", "application/json")
	presReq2.Header.Set("X-Real-IP", "123.6.49.100")
	presRes2, err := http.DefaultClient.Do(presReq2)
	if err != nil {
		t.Fatalf("banned device presence: %v", err)
	}
	presRes2.Body.Close()
	if presRes2.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for banned device presence, got %d", presRes2.StatusCode)
	}

	// 4b. GET /api/v1/client/check-update?deviceHash=<banned> and POST /api/v1/client/telemetry with deviceHash are ALSO blocked (403)!
	updReq, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/v1/client/check-update?versionCode=100&deviceHash="+phoneDevID, nil)
	updReq.Header.Set("X-Real-IP", "123.6.49.101")
	updRes, err := http.DefaultClient.Do(updReq)
	if err != nil {
		t.Fatalf("banned device check-update: %v", err)
	}
	updRes.Body.Close()
	if updRes.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for banned deviceHash on check-update, got %d", updRes.StatusCode)
	}

	telReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/v1/client/telemetry", bytes.NewBufferString(`{"deviceHash":"`+phoneDevID+`","appVersion":"1.4.0","errorType":"Test"}`))
	telReq.Header.Set("Content-Type", "application/json")
	telReq.Header.Set("X-Real-IP", "123.6.49.102")
	telRes, err := http.DefaultClient.Do(telReq)
	if err != nil {
		t.Fatalf("banned device telemetry: %v", err)
	}
	telRes.Body.Close()
	if telRes.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for banned deviceHash on telemetry, got %d", telRes.StatusCode)
	}

	// 5. Another normal device on the SAME Wi-Fi IP is NOT blocked!
	okReq, _ := http.NewRequest(http.MethodGet, ts.URL+"/", nil)
	okReq.Header.Set("X-Real-IP", sharedWifiIP)
	okRes, err := http.DefaultClient.Do(okReq)
	if err != nil {
		t.Fatalf("normal device on same wifi: %v", err)
	}
	okRes.Body.Close()
	if okRes.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for other device on same Wi-Fi, got %d", okRes.StatusCode)
	}

	// 6. Explicit allowSelfIp=true permits banning own IP for public site while /admin remains 200!
	selfOkReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/v1/admin/security/blocklist", bytes.NewBufferString(`{"ip":"`+sharedWifiIP+`","reason":"同网自测封禁","ttlHours":1,"allowSelfIp":true}`))
	selfOkReq.Header.Set("Content-Type", "application/json")
	selfOkReq.Header.Set("X-Real-IP", sharedWifiIP)
	selfOkReq.AddCookie(cookie)
	selfOkRes, err := http.DefaultClient.Do(selfOkReq)
	if err != nil {
		t.Fatalf("allowSelfIp ban: %v", err)
	}
	selfOkRes.Body.Close()
	if selfOkRes.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 with allowSelfIp=true, got %d", selfOkRes.StatusCode)
	}
	// Public / is now 403 on sharedWifiIP, but /api/v1/admin/security/blocklist is still 200!
	pubCheck, _ := http.NewRequest(http.MethodGet, ts.URL+"/", nil)
	pubCheck.Header.Set("X-Real-IP", sharedWifiIP)
	pubRes, _ := http.DefaultClient.Do(pubCheck)
	pubRes.Body.Close()
	if pubRes.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 on public / after allowSelfIp ban, got %d", pubRes.StatusCode)
	}
	admCheck, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/v1/admin/security/blocklist", nil)
	admCheck.Header.Set("X-Real-IP", sharedWifiIP)
	admCheck.AddCookie(cookie)
	admRes, _ := http.DefaultClient.Do(admCheck)
	admRes.Body.Close()
	if admRes.StatusCode != http.StatusOK {
		t.Fatalf("expected /api/v1/admin/* to stay 200 even when own IP is banned, got %d", admRes.StatusCode)
	}
}

func TestAlertHistorySingleAndBatchDeleteEndpoints(t *testing.T) {
	ts, deps, cookie, _ := setupFullBlocklistServer(t)

	_, _ = deps.DB.SQL().Exec(`INSERT INTO alert_history (channel, event_type, title, content, status, error_msg, created_at) VALUES ('email', 'email_test', '邮件1', 'c1', 'sent', '', '2026-12-31T01:00:00Z');`)
	_, _ = deps.DB.SQL().Exec(`INSERT INTO alert_history (channel, event_type, title, content, status, error_msg, created_at) VALUES ('email', 'daily_report', '邮件2', 'c2', 'sent', '', '2026-12-31T02:00:00Z');`)
	_, _ = deps.DB.SQL().Exec(`INSERT INTO alert_history (channel, event_type, title, content, status, error_msg, created_at) VALUES ('webhook', 'test', '机器人1', 'c3', 'sent', '', '2026-12-31T03:00:00Z');`)

	// List initial 3
	listReq, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/v1/admin/alerts/history?limit=20", nil)
	listReq.AddCookie(cookie)
	listRes, err := http.DefaultClient.Do(listReq)
	if err != nil {
		t.Fatalf("list alert history: %v", err)
	}
	var listBody struct {
		Items []alerts.HistoryItem `json:"items"`
	}
	_ = json.NewDecoder(listRes.Body).Decode(&listBody)
	listRes.Body.Close()
	if len(listBody.Items) != 3 {
		t.Fatalf("expected 3 alert history rows, got %d", len(listBody.Items))
	}

	// Single delete the newest row
	delOneReq, _ := http.NewRequest(http.MethodDelete, ts.URL+"/api/v1/admin/alerts/history/1", nil)
	delOneReq.AddCookie(cookie)
	delOneRes, err := http.DefaultClient.Do(delOneReq)
	if err != nil {
		t.Fatalf("delete single history: %v", err)
	}
	delOneRes.Body.Close()
	if delOneRes.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on single history delete, got %d", delOneRes.StatusCode)
	}

	// Batch delete remaining email channel
	batchReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/v1/admin/alerts/history/delete", bytes.NewBufferString(`{"channel":"email"}`))
	batchReq.Header.Set("Content-Type", "application/json")
	batchReq.AddCookie(cookie)
	batchRes, err := http.DefaultClient.Do(batchReq)
	if err != nil {
		t.Fatalf("batch delete email history: %v", err)
	}
	var batchBody struct {
		Deleted int64 `json:"deleted"`
	}
	_ = json.NewDecoder(batchRes.Body).Decode(&batchBody)
	batchRes.Body.Close()
	if batchRes.StatusCode != http.StatusOK || batchBody.Deleted != 1 {
		t.Fatalf("expected 200 deleted=1 for email clear, status=%d body=%+v", batchRes.StatusCode, batchBody)
	}

	// Clear all remaining
	clearReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/v1/admin/alerts/history/delete", bytes.NewBufferString(`{"channel":"all"}`))
	clearReq.Header.Set("Content-Type", "application/json")
	clearReq.AddCookie(cookie)
	clearRes, err := http.DefaultClient.Do(clearReq)
	if err != nil {
		t.Fatalf("clear all history: %v", err)
	}
	var clearBody struct {
		Deleted int64 `json:"deleted"`
	}
	_ = json.NewDecoder(clearRes.Body).Decode(&clearBody)
	clearRes.Body.Close()
	if clearRes.StatusCode != http.StatusOK || clearBody.Deleted != 1 {
		t.Fatalf("expected 200 deleted=1 for clear all, status=%d body=%+v", clearRes.StatusCode, clearBody)
	}
}
