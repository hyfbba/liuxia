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

	"github.com/liuxia/server/internal/alerts"
	"github.com/liuxia/server/internal/analytics"
	"github.com/liuxia/server/internal/announcements"
	"github.com/liuxia/server/internal/auth"
	"github.com/liuxia/server/internal/config"
	"github.com/liuxia/server/internal/feedback"
	"github.com/liuxia/server/internal/security"
	"github.com/liuxia/server/internal/signaling"
	"github.com/liuxia/server/internal/store"
)

func TestOpsFeedbackBlocklistCommandsBackupAndRetention(t *testing.T) {
	db, err := store.Open(filepath.Join(t.TempDir(), "ops.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	_, _ = db.SQL().Exec(`PRAGMA journal_mode=DELETE;`)
	t.Cleanup(func() { _ = db.Close() })

	authMgr := auth.NewManager(db, []byte("ops-test-secret-key-32-bytes-long!"))
	if _, _, err := authMgr.EnsureAdmin(context.Background(), "admin", "AdminPass#2026!"); err != nil {
		t.Fatalf("EnsureAdmin: %v", err)
	}
	anaSvc := analytics.NewService(db)
	anaSvc.DisableRemoteGeoLookup()
	annSvc := announcements.NewService(db)
	sigHub := signaling.NewHub([]byte("ops-salt-123"), false)
	fbSvc := feedback.NewService(db)
	blSvc := security.NewBlocklistService(db)
	alertSvc := alerts.NewService(db)

	h := NewHandler(Deps{
		Config:        config.Config{DataDir: t.TempDir(), TrustProxy: false},
		DB:            db,
		Auth:          authMgr,
		Analytics:     anaSvc,
		Announcements: annSvc,
		Signaling:     sigHub,
		Feedback:      fbSvc,
		Blocklist:     blSvc,
		Alerts:        alertSvc,
		StartedAt:     time.Now(),
	})

	// Admin login from 198.51.100.10
	loginReq := httptest.NewRequest(http.MethodPost, "/api/v1/admin/login", bytes.NewBufferString(`{"username":"admin","password":"AdminPass#2026!"}`))
	loginReq.RemoteAddr = "198.51.100.10:50000"
	loginRec := httptest.NewRecorder()
	h.ServeHTTP(loginRec, loginReq)
	if loginRec.Code != http.StatusOK {
		t.Fatalf("login failed: %d %s", loginRec.Code, loginRec.Body.String())
	}
	cookie := loginRec.Result().Cookies()[0]

	// 1. Background presence keeps device online & delivers queued remote command once
	hb1 := httptest.NewRequest(http.MethodPost, "/api/v1/public/presence", bytes.NewBufferString(`{"deviceId":"phone_cmd_1","status":"online","deviceName":"测试安卓机","clientType":"android","currentView":"局域网互传"}`))
	hb1.RemoteAddr = "203.0.113.55:10001"
	h.ServeHTTP(httptest.NewRecorder(), hb1)

	hbBg := httptest.NewRequest(http.MethodPost, "/api/v1/public/presence", bytes.NewBufferString(`{"deviceId":"phone_cmd_1","status":"background","clientType":"android","currentView":"后台待命"}`))
	hbBg.RemoteAddr = "203.0.113.55:10001"
	h.ServeHTTP(httptest.NewRecorder(), hbBg)

	onlineReq := httptest.NewRequest(http.MethodGet, "/api/v1/admin/devices/online", nil)
	onlineReq.AddCookie(cookie)
	onlineRec := httptest.NewRecorder()
	h.ServeHTTP(onlineRec, onlineReq)
	if onlineRec.Code != http.StatusOK || !strings.Contains(onlineRec.Body.String(), "phone_cmd_1") || !strings.Contains(onlineRec.Body.String(), "后台待命") {
		t.Fatalf("expected background device to remain online, got %d %s", onlineRec.Code, onlineRec.Body.String())
	}

	// Queue remote diagnostic upload command
	cmdReq := httptest.NewRequest(http.MethodPost, "/api/v1/admin/devices/phone_cmd_1/command", bytes.NewBufferString(`{"type":"request_diag","message":"管理员请求上传诊断日志"}`))
	cmdReq.AddCookie(cookie)
	cmdRec := httptest.NewRecorder()
	h.ServeHTTP(cmdRec, cmdReq)
	if cmdRec.Code != http.StatusOK {
		t.Fatalf("queue command failed: %d %s", cmdRec.Code, cmdRec.Body.String())
	}

	// Next heartbeat receives command once, then subsequent heartbeat receives empty commands
	hb2 := httptest.NewRequest(http.MethodPost, "/api/v1/public/presence", bytes.NewBufferString(`{"deviceId":"phone_cmd_1","status":"online","clientType":"android","currentView":"局域网互传"}`))
	hb2.RemoteAddr = "203.0.113.55:10001"
	hb2Rec := httptest.NewRecorder()
	h.ServeHTTP(hb2Rec, hb2)
	if hb2Rec.Code != http.StatusOK || !strings.Contains(hb2Rec.Body.String(), "request_diag") {
		t.Fatalf("expected queued command in heartbeat response, got %d %s", hb2Rec.Code, hb2Rec.Body.String())
	}
	hb3 := httptest.NewRequest(http.MethodPost, "/api/v1/public/presence", bytes.NewBufferString(`{"deviceId":"phone_cmd_1","status":"online","clientType":"android","currentView":"局域网互传"}`))
	hb3.RemoteAddr = "203.0.113.55:10001"
	hb3Rec := httptest.NewRecorder()
	h.ServeHTTP(hb3Rec, hb3)
	if strings.Contains(hb3Rec.Body.String(), "request_diag") {
		t.Fatalf("expected command to be delivered only once, got %s", hb3Rec.Body.String())
	}

	// 2. Public feedback submission + Admin triage
	fbPost := httptest.NewRequest(http.MethodPost, "/api/v1/public/feedback", bytes.NewBufferString(`{"category":"feature","content":"希望支持剪贴板直接贴图发送","contact":"tester@example.com","clientType":"desktop","appVersion":"web"}`))
	fbPost.RemoteAddr = "203.0.113.77:20000"
	fbPostRec := httptest.NewRecorder()
	h.ServeHTTP(fbPostRec, fbPost)
	if fbPostRec.Code != http.StatusCreated {
		t.Fatalf("public feedback failed: %d %s", fbPostRec.Code, fbPostRec.Body.String())
	}
	var fbCreated struct {
		ID int64 `json:"id"`
	}
	_ = json.Unmarshal(fbPostRec.Body.Bytes(), &fbCreated)
	if fbCreated.ID <= 0 {
		t.Fatalf("expected positive feedback id, got %s", fbPostRec.Body.String())
	}

	fbPatch := httptest.NewRequest(http.MethodPatch, "/api/v1/admin/feedback/"+itoa(int(fbCreated.ID)), bytes.NewBufferString(`{"status":"resolved","adminReply":"已在新版本上线"}`))
	fbPatch.AddCookie(cookie)
	fbPatchRec := httptest.NewRecorder()
	h.ServeHTTP(fbPatchRec, fbPatch)
	if fbPatchRec.Code != http.StatusOK {
		t.Fatalf("patch feedback failed: %d %s", fbPatchRec.Code, fbPatchRec.Body.String())
	}

	// 3. IP Blocklist: rejects loopback IP, allows blocking same-Wi-Fi IP directly (since /admin is exempt), blocks malicious IP across public routes
	loopBlock := httptest.NewRequest(http.MethodPost, "/api/v1/admin/security/blocklist", bytes.NewBufferString(`{"ip":"127.0.0.1","reason":"loopback test"}`))
	loopBlock.RemoteAddr = "198.51.100.10:50000"
	loopBlock.AddCookie(cookie)
	loopBlockRec := httptest.NewRecorder()
	h.ServeHTTP(loopBlockRec, loopBlock)
	if loopBlockRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 when trying to block loopback IP, got %d", loopBlockRec.Code)
	}

	selfBlock := httptest.NewRequest(http.MethodPost, "/api/v1/admin/security/blocklist", bytes.NewBufferString(`{"ip":"198.51.100.10","reason":"self wifi test"}`))
	selfBlock.RemoteAddr = "198.51.100.10:50000"
	selfBlock.AddCookie(cookie)
	selfBlockRec := httptest.NewRecorder()
	h.ServeHTTP(selfBlockRec, selfBlock)
	if selfBlockRec.Code != http.StatusCreated {
		t.Fatalf("expected 201 when blocking same-Wi-Fi IP (admin routes exempt), got %d %s", selfBlockRec.Code, selfBlockRec.Body.String())
	}
	var selfCreated struct {
		ID            int64 `json:"id"`
		SelfIPMatched bool  `json:"selfIpMatched"`
	}
	_ = json.Unmarshal(selfBlockRec.Body.Bytes(), &selfCreated)
	if !selfCreated.SelfIPMatched {
		t.Fatalf("expected selfIpMatched=true, got %s", selfBlockRec.Body.String())
	}
	delSelf := httptest.NewRequest(http.MethodDelete, "/api/v1/admin/security/blocklist/"+itoa(int(selfCreated.ID)), nil)
	delSelf.RemoteAddr = "198.51.100.10:50000"
	delSelf.AddCookie(cookie)
	delSelfRec := httptest.NewRecorder()
	h.ServeHTTP(delSelfRec, delSelf)
	if delSelfRec.Code != http.StatusOK {
		t.Fatalf("expected admin delete to stay 200 while own IP blocked, got %d", delSelfRec.Code)
	}

	addBlock := httptest.NewRequest(http.MethodPost, "/api/v1/admin/security/blocklist", bytes.NewBufferString(`{"ip":"203.0.113.99","reason":"异常爬虫扫描","ttlHours":24}`))
	addBlock.RemoteAddr = "198.51.100.10:50000"
	addBlock.AddCookie(cookie)
	addBlockRec := httptest.NewRecorder()
	h.ServeHTTP(addBlockRec, addBlock)
	if addBlockRec.Code != http.StatusCreated {
		t.Fatalf("add blocklist failed: %d %s", addBlockRec.Code, addBlockRec.Body.String())
	}
	var blCreated struct {
		ID int64 `json:"id"`
	}
	_ = json.Unmarshal(addBlockRec.Body.Bytes(), &blCreated)

	blockedPing := httptest.NewRequest(http.MethodPost, "/api/v1/public/ping", bytes.NewBufferString(`{"path":"/"}`))
	blockedPing.RemoteAddr = "203.0.113.99:44444"
	blockedPingRec := httptest.NewRecorder()
	h.ServeHTTP(blockedPingRec, blockedPing)
	if blockedPingRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for blocked IP on public ping, got %d", blockedPingRec.Code)
	}

	delBlock := httptest.NewRequest(http.MethodDelete, "/api/v1/admin/security/blocklist/"+itoa(int(blCreated.ID)), nil)
	delBlock.AddCookie(cookie)
	delBlockRec := httptest.NewRecorder()
	h.ServeHTTP(delBlockRec, delBlock)
	if delBlockRec.Code != http.StatusOK {
		t.Fatalf("delete blocklist failed: %d", delBlockRec.Code)
	}

	// 4. Webhook Alert config rejects private/SSRF URLs, accepts HTTPS public URL
	ssrfReq := httptest.NewRequest(http.MethodPut, "/api/v1/admin/alerts/config", bytes.NewBufferString(`{"enabled":true,"provider":"feishu","webhookUrl":"http://127.0.0.1:8080/hook","notifyCrash":true}`))
	ssrfReq.AddCookie(cookie)
	ssrfRec := httptest.NewRecorder()
	h.ServeHTTP(ssrfRec, ssrfReq)
	if ssrfRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for SSRF webhook URL, got %d %s", ssrfRec.Code, ssrfRec.Body.String())
	}

	okAlert := httptest.NewRequest(http.MethodPut, "/api/v1/admin/alerts/config", bytes.NewBufferString(`{"enabled":true,"provider":"feishu","webhookUrl":"https://open.feishu.cn/open-apis/bot/v2/hook/demo-token","notifyCrash":true,"notifyLoginFail":true,"notifyFeedback":true}`))
	okAlert.AddCookie(cookie)
	okAlertRec := httptest.NewRecorder()
	h.ServeHTTP(okAlertRec, okAlert)
	if okAlertRec.Code != http.StatusOK {
		t.Fatalf("save alert config failed: %d %s", okAlertRec.Code, okAlertRec.Body.String())
	}

	// 5. Retention config + Sanitized backup export (zero passwords, zero user files)
	retReq := httptest.NewRequest(http.MethodPut, "/api/v1/admin/maintenance/retention", bytes.NewBufferString(`{"usageDays":90,"auditDays":90,"crashDays":60,"alertDays":30,"autoEnabled":true}`))
	retReq.AddCookie(cookie)
	retRec := httptest.NewRecorder()
	h.ServeHTTP(retRec, retReq)
	if retRec.Code != http.StatusOK {
		t.Fatalf("update retention failed: %d %s", retRec.Code, retRec.Body.String())
	}

	bkReq := httptest.NewRequest(http.MethodGet, "/api/v1/admin/maintenance/backup", nil)
	bkReq.AddCookie(cookie)
	bkRec := httptest.NewRecorder()
	h.ServeHTTP(bkRec, bkReq)
	if bkRec.Code != http.StatusOK {
		t.Fatalf("backup export failed: %d %s", bkRec.Code, bkRec.Body.String())
	}
	bkBody := bkRec.Body.String()
	if strings.Contains(bkBody, "passwordHash") || strings.Contains(bkBody, "$2a$") {
		t.Fatalf("backup must never leak password hashes")
	}
	var bkParsed struct {
		StoredUserBytes int64 `json:"storedUserBytes"`
		Service         string `json:"service"`
	}
	if err := json.Unmarshal(bkRec.Body.Bytes(), &bkParsed); err != nil {
		t.Fatalf("unmarshal backup json: %v", err)
	}
	if bkParsed.StoredUserBytes != 0 || bkParsed.Service != "liuxia-server" {
		t.Fatalf("expected backup storedUserBytes=0 and service=liuxia-server, got %+v", bkParsed)
	}
}
