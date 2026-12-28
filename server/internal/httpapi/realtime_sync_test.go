package httpapi

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/liuxia/server/internal/analytics"
	"github.com/liuxia/server/internal/announcements"
	"github.com/liuxia/server/internal/auth"
	"github.com/liuxia/server/internal/config"
	"github.com/liuxia/server/internal/signaling"
	"github.com/liuxia/server/internal/store"
)

func setupRealtimeTestServer(t *testing.T) (*httptest.Server, *http.Cookie) {
	t.Helper()
	db, err := store.Open(filepath.Join(t.TempDir(), "rt.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	_, _ = db.SQL().Exec(`PRAGMA journal_mode=DELETE;`)
	t.Cleanup(func() { _ = db.Close() })

	authMgr := auth.NewManager(db, []byte("realtime-test-secret-key-32-bytes!"))
	if _, _, err := authMgr.EnsureAdmin(context.Background(), "admin", "AdminPass#2026!"); err != nil {
		t.Fatalf("EnsureAdmin: %v", err)
	}
	anaSvc := analytics.NewService(db)
	anaSvc.DisableRemoteGeoLookup()
	annSvc := announcements.NewService(db)
	sigHub := signaling.NewHub([]byte("rt-salt-123"), false)

	handler := NewHandler(Deps{
		Config:        config.Config{DataDir: t.TempDir(), TrustProxy: false},
		DB:            db,
		Auth:          authMgr,
		Analytics:     anaSvc,
		Announcements: annSvc,
		Signaling:     sigHub,
		StartedAt:     time.Now(),
	})

	ts := httptest.NewServer(handler)
	t.Cleanup(ts.Close)

	resp, err := http.Post(ts.URL+"/api/v1/admin/login", "application/json", bytes.NewBufferString(`{"username":"admin","password":"AdminPass#2026!"}`))
	if err != nil {
		t.Fatalf("admin login request: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK || len(resp.Cookies()) == 0 {
		t.Fatalf("admin login failed: status=%d", resp.StatusCode)
	}
	return ts, resp.Cookies()[0]
}

func fetchOnlineSummary(t *testing.T, ts *httptest.Server, cookie *http.Cookie) ([]OnlineDevice, OnlineSummary) {
	t.Helper()
	req, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/v1/admin/devices/online", nil)
	req.AddCookie(cookie)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("fetchOnlineSummary: %v", err)
	}
	defer resp.Body.Close()
	var body struct {
		Summary OnlineSummary  `json:"summary"`
		Devices []OnlineDevice `json:"devices"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatalf("decode online summary: %v", err)
	}
	return body.Devices, body.Summary
}

func readSSEEvent(t *testing.T, r *bufio.Reader, timeout time.Duration) (string, string) {
	t.Helper()
	type res struct {
		ev   string
		data string
		err  error
	}
	ch := make(chan res, 1)
	go func() {
		var evName string
		var dataLines []string
		for {
			line, err := r.ReadString('\n')
			if err != nil {
				ch <- res{err: err}
				return
			}
			line = strings.TrimRight(line, "\r\n")
			if line == "" {
				if evName != "" || len(dataLines) > 0 {
					ch <- res{ev: evName, data: strings.Join(dataLines, "\n")}
					return
				}
				continue
			}
			if strings.HasPrefix(line, ":") {
				continue
			}
			if strings.HasPrefix(line, "event:") {
				evName = strings.TrimSpace(strings.TrimPrefix(line, "event:"))
			} else if strings.HasPrefix(line, "data:") {
				dataLines = append(dataLines, strings.TrimSpace(strings.TrimPrefix(line, "data:")))
			}
		}
	}()
	select {
	case got := <-ch:
		if got.err != nil {
			t.Fatalf("readSSEEvent failed: %v", got.err)
		}
		return got.ev, got.data
	case <-time.After(timeout):
		t.Fatalf("timed out waiting for SSE event after %s", timeout)
		return "", ""
	}
}

func TestWebSocketDisconnectMarksDeviceOfflineImmediately(t *testing.T) {
	ts, cookie := setupRealtimeTestServer(t)

	// 1. Seed HTTP presence first (simulating previous heartbeat), then open WS signaling as Android app
	hbResp, err := http.Post(
		ts.URL+"/api/v1/public/presence",
		"application/json",
		bytes.NewBufferString(`{"deviceId":"android_exit_1","status":"online","deviceName":"Xiaomi 14","clientType":"android","batteryLevel":88,"currentView":"局域网互传"}`),
	)
	if err != nil {
		t.Fatalf("seed presence: %v", err)
	}
	hbResp.Body.Close()

	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/api/v1/ws/signal?name=Xiaomi+14&deviceType=android&clientId=android_exit_1&visitorId=android_exit_1&appVersion=1.3.5"
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("ws dial: %v", err)
	}

	// Send PRESENCE_UPDATE over WebSocket to update hardware/battery/view live
	if err := conn.WriteJSON(map[string]any{
		"type": "PRESENCE_UPDATE",
		"payload": map[string]any{
			"deviceId":     "android_exit_1",
			"deviceName":   "Xiaomi 14 Ultra",
			"clientType":   "android",
			"brand":        "Xiaomi",
			"model":        "24031PN0DC",
			"osVersion":    "15",
			"androidSdk":   35,
			"appVersion":   "1.3.5",
			"batteryLevel": 76,
			"isCharging":   true,
			"networkType":  "Wi-Fi",
			"currentView":  "文档与水印工坊",
		},
	}); err != nil {
		t.Fatalf("write PRESENCE_UPDATE: %v", err)
	}

	// Wait briefly for server to process PRESENCE_UPDATE
	deadline := time.Now().Add(2 * time.Second)
	var found *OnlineDevice
	for time.Now().Before(deadline) {
		devs, sum := fetchOnlineSummary(t, ts, cookie)
		if sum.TotalOnline == 1 && len(devs) == 1 && devs[0].BatteryLevel == 76 && devs[0].CurrentView == "文档与水印工坊" {
			found = &devs[0]
			break
		}
		time.Sleep(40 * time.Millisecond)
	}
	if found == nil {
		devs, sum := fetchOnlineSummary(t, ts, cookie)
		t.Fatalf("expected live WS PRESENCE_UPDATE reflected immediately, got summary=%+v devs=%+v", sum, devs)
	}

	// 2. Simulate app swipe-kill / sudden exit: close underlying WS TCP socket WITHOUT sending HTTP offline!
	_ = conn.Close()

	// Device MUST disappear from online list IMMEDIATELY (< 1 second, zero 120s ghost!)
	deadline = time.Now().Add(1500 * time.Millisecond)
	for time.Now().Before(deadline) {
		_, sum := fetchOnlineSummary(t, ts, cookie)
		if sum.TotalOnline == 0 {
			return
		}
		time.Sleep(40 * time.Millisecond)
	}
	devs, sum := fetchOnlineSummary(t, ts, cookie)
	t.Fatalf("expected device offline immediately after WS close, still online: summary=%+v devs=%+v", sum, devs)
}

func TestRealtimeAnnouncementAndCommandPushToWebAndAndroid(t *testing.T) {
	ts, cookie := setupRealtimeTestServer(t)

	// 1. Connect Web visitor to public SSE stream
	webCtx, webCancel := context.WithCancel(context.Background())
	defer webCancel()
	pubReq, _ := http.NewRequestWithContext(
		webCtx,
		http.MethodGet,
		ts.URL+"/api/v1/public/stream?deviceId=web_live_1&deviceName=Windows+Edge&clientType=desktop&currentView=官网首页",
		nil,
	)
	pubResp, err := http.DefaultClient.Do(pubReq)
	if err != nil {
		t.Fatalf("connect public stream: %v", err)
	}
	defer pubResp.Body.Close()
	if pubResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on /api/v1/public/stream, got %d", pubResp.StatusCode)
	}
	if gotConn := pubResp.Header.Get("Connection"); gotConn != "" {
		t.Fatalf("SSE response must omit HTTP/2-illegal Connection header, got %q", gotConn)
	}
	pubReader := bufio.NewReader(pubResp.Body)
	initEv, initData := readSSEEvent(t, pubReader, 2*time.Second)
	if initEv != "init" || !strings.Contains(initData, `"announcements"`) {
		t.Fatalf("expected initial public stream init event, got ev=%q data=%q", initEv, initData)
	}

	// 2. Connect Android client via WebSocket
	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/api/v1/ws/signal?name=AndroidTest&deviceType=android&clientId=and_live_1&visitorId=and_live_1&appVersion=1.3.5"
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("android ws dial: %v", err)
	}
	defer conn.Close()

	// Drain initial WELCOME + PEERS + initial ANNOUNCEMENTS_SYNC
	wsMsgs := make(chan signaling.Message, 32)
	go func() {
		for {
			var m signaling.Message
			if err := conn.ReadJSON(&m); err != nil {
				close(wsMsgs)
				return
			}
			wsMsgs <- m
		}
	}()

	waitWsType := func(wantType string, substr string) signaling.Message {
		timeout := time.After(2 * time.Second)
		for {
			select {
			case m, ok := <-wsMsgs:
				if !ok {
					t.Fatalf("ws closed while waiting for %s", wantType)
				}
				raw, _ := json.Marshal(m)
				if m.Type == wantType && (substr == "" || strings.Contains(string(raw), substr)) {
					return m
				}
			case <-timeout:
				t.Fatalf("timed out waiting for WS message type=%s substr=%s", wantType, substr)
			}
		}
	}

	waitWsType("WELCOME", "")

	// 3. Admin creates an announcement -> BOTH Web SSE & Android WS must receive it immediately (< 1s)
	createReq, _ := http.NewRequest(
		http.MethodPost,
		ts.URL+"/api/v1/admin/announcements",
		bytes.NewBufferString(`{"title":"即时推送测试公告","content":"不刷新页面也不重启软件，一秒内直达全端","level":"warning","enabled":true}`),
	)
	createReq.Header.Set("Content-Type", "application/json")
	createReq.AddCookie(cookie)
	createResp, err := http.DefaultClient.Do(createReq)
	if err != nil {
		t.Fatalf("create announcement: %v", err)
	}
	var createdAnn struct {
		ID int64 `json:"id"`
	}
	_ = json.NewDecoder(createResp.Body).Decode(&createdAnn)
	createResp.Body.Close()
	if createResp.StatusCode != http.StatusCreated || createdAnn.ID <= 0 {
		t.Fatalf("expected 201 created announcement, got %d", createResp.StatusCode)
	}

	evName, evData := readSSEEvent(t, pubReader, 2*time.Second)
	if evName != "announcements" || !strings.Contains(evData, "即时推送测试公告") {
		t.Fatalf("expected web SSE announcements push, got ev=%q data=%q", evName, evData)
	}
	waitWsType("ANNOUNCEMENTS_SYNC", "即时推送测试公告")

	// 4. Admin sends remote toast_notice command -> Android WS receives REMOTE_COMMAND immediately
	cmdReq, _ := http.NewRequest(
		http.MethodPost,
		ts.URL+"/api/v1/admin/devices/and_live_1/command",
		bytes.NewBufferString(`{"type":"toast_notice","message":"站长即时测试提醒"}`),
	)
	cmdReq.Header.Set("Content-Type", "application/json")
	cmdReq.AddCookie(cookie)
	cmdResp, err := http.DefaultClient.Do(cmdReq)
	if err != nil {
		t.Fatalf("send device command: %v", err)
	}
	cmdResp.Body.Close()
	if cmdResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on device command, got %d", cmdResp.StatusCode)
	}
	waitWsType("REMOTE_COMMAND", "站长即时测试提醒")

	// 5. Admin deletes the announcement -> BOTH Web SSE & Android WS receive empty list immediately
	delReq, _ := http.NewRequest(http.MethodDelete, ts.URL+"/api/v1/admin/announcements/"+itoa(int(createdAnn.ID)), nil)
	delReq.AddCookie(cookie)
	delResp, err := http.DefaultClient.Do(delReq)
	if err != nil {
		t.Fatalf("delete announcement: %v", err)
	}
	delResp.Body.Close()

	evName, evData = readSSEEvent(t, pubReader, 2*time.Second)
	if evName != "announcements" || strings.Contains(evData, "即时推送测试公告") {
		t.Fatalf("expected web SSE announcement removal push, got ev=%q data=%q", evName, evData)
	}
	mDel := waitWsType("ANNOUNCEMENTS_SYNC", "")
	if strings.Contains(string(mDel.Payload), "即时推送测试公告") {
		t.Fatalf("expected deleted announcement removed from WS sync payload, got %s", string(mDel.Payload))
	}

	// 6. Close Web SSE stream -> web_live_1 must go offline immediately (< 1s)
	webCancel()
	deadline := time.Now().Add(1500 * time.Millisecond)
	for time.Now().Before(deadline) {
		devs, _ := fetchOnlineSummary(t, ts, cookie)
		stillPresent := false
		for _, d := range devs {
			if d.DeviceID == "web_live_1" {
				stillPresent = true
			}
		}
		if !stillPresent {
			return
		}
		time.Sleep(40 * time.Millisecond)
	}
	devs, _ := fetchOnlineSummary(t, ts, cookie)
	t.Fatalf("expected web_live_1 offline immediately after SSE close, still present: %+v", devs)
}

func TestAdminSSEStreamPushesPresenceSyncAndOmitsConnectionHeader(t *testing.T) {
	ts, cookie := setupRealtimeTestServer(t)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/api/v1/admin/events/stream", nil)
	req.AddCookie(cookie)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("admin SSE connect: %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on admin SSE, got %d", resp.StatusCode)
	}
	if gotConn := resp.Header.Get("Connection"); gotConn != "" {
		t.Fatalf("admin SSE must omit HTTP/2-illegal Connection header, got %q", gotConn)
	}

	reader := bufio.NewReader(resp.Body)
	// Initial snapshot + initial presence_sync
	gotPresenceInit := false
	for i := 0; i < 3 && !gotPresenceInit; i++ {
		ev, data := readSSEEvent(t, reader, 2*time.Second)
		if ev == "presence_sync" && strings.Contains(data, `"summary"`) && strings.Contains(data, `"devices"`) {
			gotPresenceInit = true
		}
	}
	if !gotPresenceInit {
		t.Fatalf("expected initial presence_sync frame on admin SSE connect")
	}

	// Connect an Android WS client -> Admin SSE must receive live presence_sync with totalOnline=1 immediately
	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/api/v1/ws/signal?name=AdminWatchPhone&deviceType=android&clientId=watch_1&visitorId=watch_1"
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("ws dial: %v", err)
	}

	gotOnline := false
	for i := 0; i < 6 && !gotOnline; i++ {
		ev, data := readSSEEvent(t, reader, 2*time.Second)
		if ev == "presence_sync" && strings.Contains(data, "AdminWatchPhone") && strings.Contains(data, `"totalOnline":1`) {
			gotOnline = true
		}
	}
	if !gotOnline {
		t.Fatalf("expected live presence_sync showing AdminWatchPhone online")
	}

	// Disconnect Android WS -> Admin SSE must receive presence_sync with totalOnline=0 immediately
	_ = conn.Close()
	gotOffline := false
	for i := 0; i < 6 && !gotOffline; i++ {
		ev, data := readSSEEvent(t, reader, 2*time.Second)
		if ev == "presence_sync" && strings.Contains(data, `"totalOnline":0`) {
			gotOffline = true
		}
	}
	if !gotOffline {
		t.Fatalf("expected live presence_sync showing totalOnline:0 immediately after disconnect")
	}
}
