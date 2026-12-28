package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/liuxia/server/internal/analytics"
	"github.com/liuxia/server/internal/auth"
	"github.com/liuxia/server/internal/config"
	"github.com/liuxia/server/internal/store"
	"github.com/liuxia/server/internal/telemetry"
)

func TestLiveEventHubRingBufferAndBroadcast(t *testing.T) {
	hub := NewLiveEventHub(5)
	for i := 0; i < 8; i++ {
		hub.Publish("visit", "访客访问", "广东省", "info")
	}
	hist, ch, unsub := hub.Subscribe()
	defer unsub()
	if len(hist) != 5 {
		t.Fatalf("expected ring buffer cap=5, got %d", len(hist))
	}

	hub.Publish("download", "安装包下载", "v1.3.2", "success")
	select {
	case ev := <-ch:
		if ev.Kind != "download" || ev.Title != "安装包下载" {
			t.Fatalf("unexpected live event: %+v", ev)
		}
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for live broadcast event")
	}
}

func TestAdminNewEnterpriseEndpoints(t *testing.T) {
	db, err := store.Open(filepath.Join(t.TempDir(), "httpapi.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	_, _ = db.SQL().Exec(`PRAGMA journal_mode=DELETE;`)
	t.Cleanup(func() {
		_, _ = db.SQL().Exec(`PRAGMA wal_checkpoint(TRUNCATE);`)
		_, _ = db.SQL().Exec(`PRAGMA journal_mode=DELETE;`)
		_ = db.Close()
	})

	authMgr := auth.NewManager(db, []byte("httpapi-test-secret-32-bytes-long!!"))
	if _, _, err := authMgr.EnsureAdmin(context.Background(), "admin", "AdminPass#2026!"); err != nil {
		t.Fatalf("EnsureAdmin: %v", err)
	}
	anaSvc := analytics.NewService(db)
	anaSvc.DisableRemoteGeoLookup()
	telSvc := telemetry.NewService(db)

	h := NewHandler(Deps{
		Config:    config.Config{DataDir: t.TempDir()},
		DB:        db,
		Auth:      authMgr,
		Analytics: anaSvc,
		Telemetry: telSvc,
		StartedAt: time.Now(),
	})

	// 1. Login and grab admin session cookie
	loginBody := bytes.NewBufferString(`{"username":"admin","password":"AdminPass#2026!"}`)
	req := httptest.NewRequest(http.MethodPost, "/api/v1/admin/login", loginBody)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("login expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	cookies := rec.Result().Cookies()
	if len(cookies) == 0 {
		t.Fatal("expected session cookie")
	}
	sessionCookie := cookies[0]

	// 2. Public ping generates a real live event and a visit record
	pingReq := httptest.NewRequest(http.MethodPost, "/api/v1/public/ping", bytes.NewBufferString(`{"path":"/","eventType":"web_visit","visitorId":"vis_e2e_1"}`))
	pingRec := httptest.NewRecorder()
	h.ServeHTTP(pingRec, pingReq)
	if pingRec.Code != http.StatusOK {
		t.Fatalf("ping expected 200, got %d", pingRec.Code)
	}

	// 3. GET /api/v1/admin/events/recent returns recorded live events
	evReq := httptest.NewRequest(http.MethodGet, "/api/v1/admin/events/recent", nil)
	evReq.AddCookie(sessionCookie)
	evRec := httptest.NewRecorder()
	h.ServeHTTP(evRec, evReq)
	if evRec.Code != http.StatusOK {
		t.Fatalf("events/recent expected 200, got %d: %s", evRec.Code, evRec.Body.String())
	}
	var evResp struct {
		Events []LiveEvent `json:"events"`
	}
	if err := json.Unmarshal(evRec.Body.Bytes(), &evResp); err != nil || len(evResp.Events) == 0 {
		t.Fatalf("expected non-empty recent events, err=%v body=%s", err, evRec.Body.String())
	}

	// 4. GET /api/v1/admin/analytics/visitor returns trajectory & POST batch-delete deletes it
	ov, _ := anaSvc.GetOverview(context.Background(), 7)
	if len(ov.RecentVisits) == 0 {
		t.Fatal("expected at least 1 visit")
	}
	vHash := ov.RecentVisits[0].VisitorHash
	visitID := ov.RecentVisits[0].ID

	trajReq := httptest.NewRequest(http.MethodGet, "/api/v1/admin/analytics/visitor?visitorHash="+vHash, nil)
	trajReq.AddCookie(sessionCookie)
	trajRec := httptest.NewRecorder()
	h.ServeHTTP(trajRec, trajReq)
	if trajRec.Code != http.StatusOK {
		t.Fatalf("analytics/visitor expected 200, got %d: %s", trajRec.Code, trajRec.Body.String())
	}

	delPayload, _ := json.Marshal(map[string]any{"ids": []int64{visitID}})
	delReq := httptest.NewRequest(http.MethodPost, "/api/v1/admin/analytics/visits/batch-delete", bytes.NewReader(delPayload))
	delReq.AddCookie(sessionCookie)
	delRec := httptest.NewRecorder()
	h.ServeHTTP(delRec, delReq)
	if delRec.Code != http.StatusOK {
		t.Fatalf("batch-delete expected 200, got %d: %s", delRec.Code, delRec.Body.String())
	}

	// 5. Batch crash status update
	rep, err := telSvc.Ingest(context.Background(), telemetry.Report{AppVersion: "1.3.2", Module: "transfer", ErrorType: "IOException", StackTrace: "java.io.IOException: test"}, "127.0.0.1")
	if err != nil {
		t.Fatalf("Ingest: %v", err)
	}
	batchCrashBody, _ := json.Marshal(map[string]any{"ids": []int64{rep.ID}, "status": "resolved", "adminNote": "批量修复"})
	bcReq := httptest.NewRequest(http.MethodPost, "/api/v1/admin/crashes/batch-status", bytes.NewReader(batchCrashBody))
	bcReq.AddCookie(sessionCookie)
	bcRec := httptest.NewRecorder()
	h.ServeHTTP(bcRec, bcReq)
	if bcRec.Code != http.StatusOK {
		t.Fatalf("crashes/batch-status expected 200, got %d: %s", bcRec.Code, bcRec.Body.String())
	}

	// 6. GET /api/v1/admin/sessions and POST /api/v1/admin/sessions/revoke-others
	sessReq := httptest.NewRequest(http.MethodGet, "/api/v1/admin/sessions", nil)
	sessReq.AddCookie(sessionCookie)
	sessRec := httptest.NewRecorder()
	h.ServeHTTP(sessRec, sessReq)
	if sessRec.Code != http.StatusOK {
		t.Fatalf("admin/sessions expected 200, got %d: %s", sessRec.Code, sessRec.Body.String())
	}

	revReq := httptest.NewRequest(http.MethodPost, "/api/v1/admin/sessions/revoke-others", nil)
	revReq.AddCookie(sessionCookie)
	revRec := httptest.NewRecorder()
	h.ServeHTTP(revRec, revReq)
	if revRec.Code != http.StatusOK {
		t.Fatalf("revoke-others expected 200, got %d: %s", revRec.Code, revRec.Body.String())
	}
}
