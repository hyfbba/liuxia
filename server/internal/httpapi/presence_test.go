package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/liuxia/server/internal/analytics"
	"github.com/liuxia/server/internal/auth"
	"github.com/liuxia/server/internal/config"
	"github.com/liuxia/server/internal/signaling"
	"github.com/liuxia/server/internal/store"
)

func TestOnlinePresenceHubLifecycleAndMerge(t *testing.T) {
	hub := NewOnlinePresenceHub(5 * time.Second)
	bat := 86
	dev, changed := hub.Upsert(PresenceInput{
		DeviceID:     "dev_android_1",
		ClientType:   "android",
		DeviceName:   "我的小米 15",
		Brand:        "Xiaomi",
		Model:        "24117RK2CC",
		OSVersion:    "15",
		AndroidSDK:   35,
		AppVersion:   "1.3.3",
		VersionCode:  111,
		ABI:          "arm64-v8a",
		ScreenRes:    "1200×2670",
		HardwareSpec: "8 核 · 16G 内存",
		NetworkType:  "Wi-Fi",
		BatteryLevel: &bat,
		IsCharging:   true,
		CurrentView:  "局域网互传",
	}, "113.88.1.2", "okhttp/4.12", analytics.GeoInfo{Country: "中国", Province: "广东省", City: "深圳市", ISP: "中国电信"})

	if !changed || dev.DeviceName != "我的小米 15" || dev.BatteryLevel != 86 || !dev.IsCharging {
		t.Fatalf("unexpected upserted device: %+v changed=%v", dev, changed)
	}

	// Same heartbeat with unchanged view shouldn't re-emit noisy live event
	_, changedAgain := hub.Upsert(PresenceInput{
		DeviceID:    "dev_android_1",
		ClientType:  "android",
		DeviceName:  "我的小米 15",
		CurrentView: "局域网互传",
	}, "113.88.1.2", "okhttp/4.12", analytics.GeoInfo{Country: "中国", Province: "广东省", City: "深圳市", ISP: "中国电信"})
	if changedAgain {
		t.Fatal("expected duplicate unchanged heartbeat to return changed=false")
	}

	// Merge with signaling peer matching same ClientID + one standalone desktop peer
	devices, summary := hub.Snapshot([]signaling.LivePeerSnapshot{
		{
			PeerID:         "peer_a1",
			ClientID:       "dev_android_1",
			Name:           "我的小米 15",
			DeviceType:     "android",
			IP:             "113.88.1.2",
			LanRoomTag:     "abcd1234",
			ConnectedSec:   45,
			Paired:         true,
			PairedWithName: "办公台式机",
		},
		{
			PeerID:       "peer_pc1",
			ClientID:     "tab_pc_1",
			Name:         "办公台式机",
			DeviceType:   "desktop",
			IP:           "113.88.1.2",
			LanRoomTag:   "abcd1234",
			ConnectedSec: 20,
			Paired:       false,
		},
	}, nil)

	if summary.TotalOnline != 2 || summary.AndroidOnline != 1 || summary.DesktopOnline != 1 || summary.SignalOnline != 2 || summary.PairedCount != 1 {
		t.Fatalf("unexpected online summary: %+v", summary)
	}
	if devices[0].DeviceID != "dev_android_1" || devices[0].Source != "both" || devices[0].PairedWithName != "办公台式机" || devices[0].BatteryLevel != 86 {
		t.Fatalf("expected merged paired android device first, got %+v", devices[0])
	}

	// Instant offline removes from presence
	if _, removed := hub.MarkOffline("dev_android_1", "113.88.1.2", "okhttp/4.12"); !removed {
		t.Fatal("expected MarkOffline to remove device")
	}
	after, sumAfter := hub.Snapshot(nil, nil)
	if len(after) != 0 || sumAfter.TotalOnline != 0 {
		t.Fatalf("expected 0 devices after offline, got %d", len(after))
	}
}

func TestOnlinePresenceAndAuthSessionEndpoints(t *testing.T) {
	db, err := store.Open(filepath.Join(t.TempDir(), "presence.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	_, _ = db.SQL().Exec(`PRAGMA journal_mode=DELETE;`)
	t.Cleanup(func() { _ = db.Close() })

	authMgr := auth.NewManager(db, []byte("presence-test-secret-32-bytes-long!"))
	if _, _, err := authMgr.EnsureAdmin(context.Background(), "admin", "AdminPass#2026!"); err != nil {
		t.Fatalf("EnsureAdmin: %v", err)
	}
	anaSvc := analytics.NewService(db)
	anaSvc.DisableRemoteGeoLookup()
	sigHub := signaling.NewHub([]byte("salt-123456"), false)

	h := NewHandler(Deps{
		Config:    config.Config{DataDir: t.TempDir(), TrustProxy: false},
		DB:        db,
		Auth:      authMgr,
		Analytics: anaSvc,
		Signaling: sigHub,
		StartedAt: time.Now(),
	})

	// 1. Login admin (RemoteAddr with :port must be normalized without :port)
	loginReq := httptest.NewRequest(http.MethodPost, "/api/v1/admin/login", bytes.NewBufferString(`{"username":"admin","password":"AdminPass#2026!"}`))
	loginReq.RemoteAddr = "198.51.100.7:54321"
	loginRec := httptest.NewRecorder()
	h.ServeHTTP(loginRec, loginReq)
	if loginRec.Code != http.StatusOK {
		t.Fatalf("login failed: %d %s", loginRec.Code, loginRec.Body.String())
	}
	cookie := loginRec.Result().Cookies()[0]

	// 2. Verify /api/v1/admin/sessions strips :port, ignores spoofed XFF when TrustProxy=false, and returns currentSessionId
	sessReq := httptest.NewRequest(http.MethodGet, "/api/v1/admin/sessions", nil)
	sessReq.RemoteAddr = "198.51.100.7:54321"
	sessReq.Header.Set("X-Forwarded-For", "1.2.3.4")
	sessReq.AddCookie(cookie)
	sessRec := httptest.NewRecorder()
	h.ServeHTTP(sessRec, sessReq)
	if sessRec.Code != http.StatusOK {
		t.Fatalf("sessions failed: %d", sessRec.Code)
	}
	var sessResp struct {
		CurrentSessionID string `json:"currentSessionId"`
		Sessions         []struct {
			ID string `json:"id"`
			IP string `json:"ip"`
		} `json:"sessions"`
	}
	if err := json.Unmarshal(sessRec.Body.Bytes(), &sessResp); err != nil {
		t.Fatalf("unmarshal sessions: %v", err)
	}
	if sessResp.CurrentSessionID == "" || len(sessResp.Sessions) == 0 {
		t.Fatalf("expected currentSessionId and session list, got %+v", sessResp)
	}
	if strings.Contains(sessResp.Sessions[0].IP, ":") || sessResp.Sessions[0].IP == "1.2.3.4" {
		t.Fatalf("expected clean trusted IP without port, got %q", sessResp.Sessions[0].IP)
	}

	// 3. Submit Android foreground presence heartbeat
	hbPayload := `{"deviceId":"android_test_01","status":"online","deviceName":"小米 15 Pro","clientType":"android","brand":"Xiaomi","model":"24117RK2CC","osVersion":"15","androidSdk":35,"appVersion":"1.3.3","versionCode":111,"abi":"arm64-v8a","screenRes":"1440×3200","hardwareSpec":"8 核 · 16G 内存","networkType":"Wi-Fi","batteryLevel":92,"isCharging":false,"currentView":"局域网互传"}`
	hbReq := httptest.NewRequest(http.MethodPost, "/api/v1/public/presence", bytes.NewBufferString(hbPayload))
	hbReq.RemoteAddr = "203.0.113.9:12345"
	hbRec := httptest.NewRecorder()
	h.ServeHTTP(hbRec, hbReq)
	if hbRec.Code != http.StatusOK {
		t.Fatalf("presence heartbeat failed: %d %s", hbRec.Code, hbRec.Body.String())
	}

	// 4. Query /api/v1/admin/devices/online
	listReq := httptest.NewRequest(http.MethodGet, "/api/v1/admin/devices/online", nil)
	listReq.AddCookie(cookie)
	listRec := httptest.NewRecorder()
	h.ServeHTTP(listRec, listReq)
	if listRec.Code != http.StatusOK {
		t.Fatalf("devices/online failed: %d %s", listRec.Code, listRec.Body.String())
	}
	var listResp struct {
		Summary OnlineSummary  `json:"summary"`
		Devices []OnlineDevice `json:"devices"`
	}
	if err := json.Unmarshal(listRec.Body.Bytes(), &listResp); err != nil {
		t.Fatalf("unmarshal devices/online: %v", err)
	}
	if listResp.Summary.TotalOnline != 1 || listResp.Summary.AndroidOnline != 1 || len(listResp.Devices) != 1 {
		t.Fatalf("expected 1 android online device, got %+v", listResp)
	}
	if listResp.Devices[0].DeviceName != "小米 15 Pro" || listResp.Devices[0].BatteryLevel != 92 {
		t.Fatalf("unexpected device payload: %+v", listResp.Devices[0])
	}

	// 5. Verify /transfer dwell updates transfer_enter visit row
	trReq := httptest.NewRequest(http.MethodPost, "/api/v1/public/ping", bytes.NewBufferString(`{"path":"/transfer","eventType":"transfer_enter","visitorId":"vis_dwell_1"}`))
	h.ServeHTTP(httptest.NewRecorder(), trReq)
	dwReq := httptest.NewRequest(http.MethodPost, "/api/v1/public/ping", bytes.NewBufferString(`{"path":"/transfer","eventType":"page_dwell","visitorId":"vis_dwell_1","dwellSec":48}`))
	h.ServeHTTP(httptest.NewRecorder(), dwReq)

	ov, _ := anaSvc.GetOverview(context.Background(), 7)
	foundDwell := false
	for _, v := range ov.RecentVisits {
		if v.EventType == "transfer_enter" && v.DwellSec == 48 {
			foundDwell = true
			break
		}
	}
	if !foundDwell {
		t.Fatalf("expected transfer_enter row to record dwellSec=48, got visits=%+v", ov.RecentVisits)
	}
}
