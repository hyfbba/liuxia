package httpapi_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/liuxia/server/internal/analytics"
	"github.com/liuxia/server/internal/auth"
	"github.com/liuxia/server/internal/cloudcfg"
	"github.com/liuxia/server/internal/config"
	"github.com/liuxia/server/internal/httpapi"
	"github.com/liuxia/server/internal/relay"
	"github.com/liuxia/server/internal/release"
	"github.com/liuxia/server/internal/resources"
	"github.com/liuxia/server/internal/signaling"
	"github.com/liuxia/server/internal/store"
	"github.com/liuxia/server/internal/telemetry"
)

func TestFullAdminAndClientLifecycle(t *testing.T) {
	dataDir := t.TempDir()
	db, err := store.Open(filepath.Join(dataDir, "full.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	_, _ = db.SQL().Exec(`PRAGMA journal_mode=DELETE;`)
	defer db.Close()

	mgr := auth.NewManager(db, []byte("secret-32-bytes-0123456789abcdef"))
	if _, _, err := mgr.EnsureAdmin(context.Background(), "admin", "SuperAdmin#2026"); err != nil {
		t.Fatalf("EnsureAdmin: %v", err)
	}

	sigHub := signaling.NewHub([]byte("salt-32-bytes-0123456789abcdef00"), false)
	relayBroker := relay.NewBroker(db, sigHub)
	relSvc := release.NewService(db, filepath.Join(dataDir, "releases"))
	resSvc := resources.NewService(db, filepath.Join(dataDir, "resources"))
	cfgSvc := cloudcfg.NewService(db)
	telSvc := telemetry.NewService(db)
	analyticsSvc := analytics.NewService(db)
	analyticsSvc.DisableRemoteGeoLookup()

	handler := httpapi.NewHandler(httpapi.Deps{
		Config:    config.Config{DataDir: dataDir, AdminUser: "admin"},
		DB:        db,
		Auth:      mgr,
		Signaling: sigHub,
		Relay:     relayBroker,
		Releases:  relSvc,
		Resources: resSvc,
		CloudCfg:  cfgSvc,
		Telemetry: telSvc,
		Analytics: analyticsSvc,
	})

	// Login as admin
	loginBody, _ := json.Marshal(map[string]string{"username": "admin", "password": "SuperAdmin#2026"})
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/v1/admin/login", bytes.NewReader(loginBody))
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("login failed: %d %s", rec.Code, rec.Body.String())
	}
	cookie := rec.Result().Cookies()[0]

	// 1. Upload arm64-v8a APK release
	apkPayload := bytes.Repeat([]byte("PK\x03\x04LIUXIA-APK-DATA"), 128)
	wantAPKHash := sha256.Sum256(apkPayload)
	wantAPKHex := hex.EncodeToString(wantAPKHash[:])

	var mp bytes.Buffer
	mw := multipart.NewWriter(&mp)
	_ = mw.WriteField("versionName", "1.0.0")
	_ = mw.WriteField("versionCode", "100")
	_ = mw.WriteField("abi", "arm64-v8a")
	_ = mw.WriteField("channel", "stable")
	_ = mw.WriteField("changelog", "首个正式版本，支持液态玻璃导航与局域网直连")
	_ = mw.WriteField("minOsSdk", "26")
	_ = mw.WriteField("rolloutPercent", "100")
	fw, _ := mw.CreateFormFile("file", "liuxia-1.0.0-arm64-v8a.apk")
	_, _ = fw.Write(apkPayload)
	_ = mw.Close()

	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/v1/admin/releases", &mp)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.AddCookie(cookie)
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("create release expected 201, got %d: %s", rec.Code, rec.Body.String())
	}

	// Verify /api/v1/public/latest returns exact sha256 & size
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/v1/public/latest?abi=arm64-v8a", nil)
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("public latest expected 200, got %d", rec.Code)
	}
	var latest struct {
		VersionName string `json:"versionName"`
		ABI         string `json:"abi"`
		FileSize    int64  `json:"fileSize"`
		SHA256      string `json:"sha256"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &latest); err != nil {
		t.Fatalf("decode latest: %v", err)
	}
	if latest.SHA256 != wantAPKHex || latest.FileSize != int64(len(apkPayload)) {
		t.Fatalf("mismatch latest release: %+v", latest)
	}

	// Verify /dl/latest supports Range requests and increments download_count
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/dl/latest?abi=arm64-v8a", nil)
	req.Header.Set("Range", "bytes=0-15")
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusPartialContent || rec.Body.Len() != 16 {
		t.Fatalf("expected 206 partial content 16 bytes, got %d len=%d", rec.Code, rec.Body.Len())
	}

	// 2. Upload OCR resource pack and verify client list + download
	ocrBytes := []byte("TESSERACT-CHI-SIM-PACK-BYTES-0123456789")
	ocrHash := sha256.Sum256(ocrBytes)
	var rmp bytes.Buffer
	rmw := multipart.NewWriter(&rmp)
	_ = rmw.WriteField("packKey", "ocr-chi-sim")
	_ = rmw.WriteField("name", "中文简体离线文字识别语言包")
	_ = rmw.WriteField("category", "ocr")
	_ = rmw.WriteField("version", "4.1.0")
	rfw, _ := rmw.CreateFormFile("file", "chi_sim.traineddata")
	_, _ = rfw.Write(ocrBytes)
	_ = rmw.Close()

	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/v1/admin/resources", &rmp)
	req.Header.Set("Content-Type", rmw.FormDataContentType())
	req.AddCookie(cookie)
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("create resource expected 201, got %d: %s", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/v1/client/resources/ocr-chi-sim/download", nil)
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("download resource expected 200, got %d", rec.Code)
	}
	gotOCRHash := sha256.Sum256(rec.Body.Bytes())
	if gotOCRHash != ocrHash {
		t.Fatalf("downloaded resource sha256 mismatch")
	}

	// 3. Create wildcard cloud-config downgrade rule and match client
	ruleBody, _ := json.Marshal(map[string]any{
		"ruleName":     "小米旧机型硬解降级",
		"brandPattern": "Xiaomi*",
		"modelPattern": "Redmi*",
		"minSdk":       26,
		"maxSdk":       33,
		"configJson":   `{"disableHevcHardware":true,"maxVideoHeight":720}`,
		"priority":     10,
		"enabled":      true,
	})
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/v1/admin/cloud-configs", bytes.NewReader(ruleBody))
	req.AddCookie(cookie)
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("create cloud config expected 201, got %d: %s", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/v1/client/cloud-config?brand=Xiaomi&model=Redmi%20Note%2011&sdk=31", nil)
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("client cloud-config expected 200, got %d", rec.Code)
	}
	var cfgResp struct {
		MatchedRules []string       `json:"matchedRules"`
		Config       map[string]any `json:"config"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &cfgResp); err != nil {
		t.Fatalf("decode cloud-config: %v", err)
	}
	if len(cfgResp.MatchedRules) != 1 || cfgResp.Config["disableHevcHardware"] != true {
		t.Fatalf("expected wildcard rule match, got %+v", cfgResp)
	}

	// 4. Submit opt-in telemetry report and verify admin dashboard aggregates cleanly with 0 stored user bytes
	telBody, _ := json.Marshal(map[string]any{
		"appVersion":  "1.0.0",
		"versionCode": 100,
		"deviceBrand": "Xiaomi",
		"deviceModel": "Redmi Note 11",
		"androidSdk":  31,
		"module":      "media",
		"errorType":   "CodecFallback",
		"stackTrace":  "MediaCodecException at MediaTransformerEngine.kt:88",
		"durationMs":  412,
	})
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/v1/client/telemetry", bytes.NewReader(telBody))
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusAccepted {
		t.Fatalf("telemetry expected 202, got %d: %s", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/v1/admin/dashboard", nil)
	req.AddCookie(cookie)
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("dashboard expected 200, got %d", rec.Code)
	}
	var dash struct {
		Relay struct {
			StoredUserBytes int64 `json:"storedUserBytes"`
		} `json:"relay"`
		TotalDownloads int64 `json:"totalDownloads"`
		CrashCount     int64 `json:"crashCount"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &dash); err != nil {
		t.Fatalf("decode dashboard: %v", err)
	}
	if dash.Relay.StoredUserBytes != 0 || dash.TotalDownloads < 1 || dash.CrashCount < 1 {
		t.Fatalf("unexpected dashboard metrics: %+v", dash)
	}

	// 5. Verify admin analytics single-visit delete and bulk clear (and 401 when unauthenticated)
	analyticsSvc.RecordEvent("113.108.1.99", "Mozilla/5.0", "web_visit", "desktop", "", "/", "")
	analyticsSvc.RecordEvent("113.108.1.100", "Mozilla/5.0", "web_visit", "desktop", "", "/", "")

	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/v1/admin/analytics/clear", bytes.NewReader([]byte(`{"mode":"all"}`)))
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated analytics clear, got %d", rec.Code)
	}

	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/v1/admin/analytics?days=7", nil)
	req.AddCookie(cookie)
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("get analytics expected 200, got %d", rec.Code)
	}
	var ov analytics.Overview
	if err := json.Unmarshal(rec.Body.Bytes(), &ov); err != nil {
		t.Fatalf("decode analytics: %v", err)
	}
	if len(ov.RecentVisits) < 2 {
		t.Fatalf("expected >= 2 recorded visits, got %d", len(ov.RecentVisits))
	}

	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodDelete, fmt.Sprintf("/api/v1/admin/analytics/visits/%d", ov.RecentVisits[0].ID), nil)
	req.AddCookie(cookie)
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("delete visit expected 200, got %d: %s", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/v1/admin/analytics/clear", bytes.NewReader([]byte(`{"mode":"all","clearGeoCache":true}`)))
	req.AddCookie(cookie)
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("clear analytics expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	var clearResp struct {
		Deleted int64 `json:"deleted"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &clearResp); err != nil || clearResp.Deleted < 1 {
		t.Fatalf("expected deleted >= 1, got %+v err=%v", clearResp, err)
	}

	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/v1/admin/analytics?days=7", nil)
	req.AddCookie(cookie)
	handler.ServeHTTP(rec, req)
	var afterOv analytics.Overview
	_ = json.Unmarshal(rec.Body.Bytes(), &afterOv)
	if afterOv.Summary.TotalEvents != 0 || len(afterOv.RecentVisits) != 0 {
		t.Fatalf("expected 0 events after clear, got %+v", afterOv.Summary)
	}

	// Dashboard must include pre-seeded runtimeHistory ring buffer (>= 1 sample immediately on boot)
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/v1/admin/dashboard", nil)
	req.AddCookie(cookie)
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("dashboard expected 200, got %d", rec.Code)
	}
	var dashResp struct {
		RuntimeHistory []struct {
			TimeLabel  string  `json:"timeLabel"`
			HeapMB     float64 `json:"heapMB"`
			Goroutines int     `json:"goroutines"`
		} `json:"runtimeHistory"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &dashResp); err != nil {
		t.Fatalf("decode dashboard: %v", err)
	}
	if len(dashResp.RuntimeHistory) == 0 || dashResp.RuntimeHistory[0].TimeLabel == "" {
		t.Fatalf("expected non-empty pre-seeded runtimeHistory, got %+v", dashResp.RuntimeHistory)
	}

	// Health checkup endpoint must return score, zero-disk confirmation, and structured Chinese items
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/v1/admin/health-checkup", nil)
	req.AddCookie(cookie)
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("health-checkup expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	var chkResp struct {
		Score           int `json:"score"`
		StoredUserBytes int `json:"storedUserBytes"`
		Checks          []struct {
			Key    string `json:"key"`
			Title  string `json:"title"`
			Status string `json:"status"`
			Detail string `json:"detail"`
		} `json:"checks"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &chkResp); err != nil {
		t.Fatalf("decode health-checkup: %v", err)
	}
	if chkResp.StoredUserBytes != 0 || len(chkResp.Checks) < 5 || chkResp.Score <= 0 {
		t.Fatalf("unexpected health-checkup payload: %+v", chkResp)
	}
}

func TestSecurityAndRolloutEdgeCases(t *testing.T) {
	dataDir := t.TempDir()
	db, err := store.Open(filepath.Join(dataDir, "edge.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	_, _ = db.SQL().Exec(`PRAGMA journal_mode=DELETE;`)
	defer db.Close()

	relSvc := release.NewService(db, filepath.Join(dataDir, "releases"))
	resSvc := resources.NewService(db, filepath.Join(dataDir, "resources"))
	cfgSvc := cloudcfg.NewService(db)
	ctx := context.Background()

	// 1. Path traversal in release channel / resource version must be rejected
	if _, err := relSvc.Create(ctx, release.CreateInput{
		VersionName:    "1.0.0",
		VersionCode:    100,
		ABI:            "arm64-v8a",
		Channel:        "../../evil",
		RolloutPercent: 100,
		Status:         "published",
	}, bytes.NewReader([]byte("apk"))); err == nil {
		t.Fatalf("expected path-traversal channel to fail")
	}
	if _, err := resSvc.Upsert(ctx, resources.UpsertInput{
		PackKey: "ocr-test",
		Name:    "Test",
		Version: "../../evil",
		Enabled: true,
	}, bytes.NewReader([]byte("pack")), "a.traineddata"); err == nil {
		t.Fatalf("expected path-traversal version to fail")
	}

	// 2. LatestPublic must NOT return a paused 0%-rollout release
	if _, err := relSvc.Create(ctx, release.CreateInput{
		VersionName:    "1.0.1",
		VersionCode:    101,
		ABI:            "arm64-v8a",
		Channel:        "stable",
		RolloutPercent: 0,
		Status:         "published",
	}, bytes.NewReader([]byte("apk-paused"))); err != nil {
		t.Fatalf("create paused release: %v", err)
	}
	if got, err := relSvc.LatestPublic(ctx, "arm64-v8a"); err == nil {
		t.Fatalf("expected ErrNotFound for 0%% rollout release, got %+v", got)
	}

	// 3. CloudConfig lower numeric priority (10) must win over lower-precedence (100)
	if _, err := cfgSvc.Create(ctx, cloudcfg.Rule{
		RuleName:     "高优先级精确机型",
		BrandPattern: "Xiaomi*",
		ModelPattern: "Redmi*",
		ConfigJSON:   `{"maxVideoHeight":720}`,
		Priority:     10,
		Enabled:      true,
	}); err != nil {
		t.Fatalf("create rule 1: %v", err)
	}
	if _, err := cfgSvc.Create(ctx, cloudcfg.Rule{
		RuleName:     "低优先级兜底规则",
		BrandPattern: "*",
		ModelPattern: "*",
		ConfigJSON:   `{"maxVideoHeight":1080,"extraFlag":true}`,
		Priority:     100,
		Enabled:      true,
	}); err != nil {
		t.Fatalf("create rule 2: %v", err)
	}
	matched, err := cfgSvc.Match(ctx, "Xiaomi", "Redmi K80", 35)
	if err != nil {
		t.Fatalf("cloudcfg Match: %v", err)
	}
	if matched.Config["maxVideoHeight"] != float64(720) {
		t.Fatalf("expected priority-10 value 720 to win over priority-100 1080, got %+v", matched.Config)
	}
	if matched.Config["extraFlag"] != true {
		t.Fatalf("expected non-conflicting fallback key to still merge, got %+v", matched.Config)
	}

	// 4. Re-uploading an existing release (ON CONFLICT DO UPDATE) must return the exact updated release ID & SHA256
	firstRel, err := relSvc.Create(ctx, release.CreateInput{
		VersionName:    "1.2.5",
		VersionCode:    107,
		ABI:            "arm64-v8a",
		Channel:        "stable",
		RolloutPercent: 100,
		Status:         "published",
	}, bytes.NewReader([]byte("apk-v1")))
	if err != nil {
		t.Fatalf("first create: %v", err)
	}
	updatedRel, err := relSvc.Create(ctx, release.CreateInput{
		VersionName:    "1.2.5",
		VersionCode:    107,
		ABI:            "arm64-v8a",
		Channel:        "stable",
		RolloutPercent: 100,
		Status:         "published",
	}, bytes.NewReader([]byte("apk-v2-updated")))
	if err != nil || updatedRel.ID != firstRel.ID || updatedRel.SHA256 == firstRel.SHA256 {
		t.Fatalf("expected overwrite to preserve ID %d and update SHA, got %+v err=%v", firstRel.ID, updatedRel, err)
	}

	// 5. Updating a resource pack to a new version must delete the old orphan file on disk
	p1, err := resSvc.Upsert(ctx, resources.UpsertInput{
		PackKey: "ocr-en", Name: "English OCR", Category: "ocr", Version: "1.0.0", Enabled: true,
	}, bytes.NewReader([]byte("old-pack")), "eng.traineddata")
	if err != nil {
		t.Fatalf("upsert p1: %v", err)
	}
	oldPath := resSvc.FileAbsPath(p1)
	p2, err := resSvc.Upsert(ctx, resources.UpsertInput{
		PackKey: "ocr-en", Name: "English OCR", Category: "ocr", Version: "2.0.0", Enabled: true,
	}, bytes.NewReader([]byte("new-pack")), "eng.traineddata")
	if err != nil {
		t.Fatalf("upsert p2: %v", err)
	}
	if oldPath == resSvc.FileAbsPath(p2) {
		t.Fatalf("expected different path for v2")
	}
	if _, err := filepath.Glob(oldPath); err == nil {
		matches, _ := filepath.Glob(oldPath)
		if len(matches) != 0 {
			t.Fatalf("expected old resource file %s to be deleted on version upgrade", oldPath)
		}
	}

	// 6. Telemetry parser must NOT misclassify "room"/"zoom" as OOM
	roomDiag := telemetry.AnalyzeDiagnostic("db", "SQLiteException", "at androidx.room.RoomDatabase.query(RoomDatabase.kt:42)", "zoom ui")
	if roomDiag.Category == "内存溢出 OOM" {
		t.Fatalf("false-positive OOM classification on androidx.room/zoom: %+v", roomDiag)
	}
}
