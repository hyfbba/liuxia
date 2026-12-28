package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/liuxia/server/internal/auth"
	"github.com/liuxia/server/internal/config"
	"github.com/liuxia/server/internal/httpapi"
	"github.com/liuxia/server/internal/store"
)

func TestAdminLoginSessionAuditAndLogout(t *testing.T) {
	dataDir := t.TempDir()
	db, err := store.Open(filepath.Join(dataDir, "liuxia.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	_, _ = db.SQL().Exec(`PRAGMA journal_mode=DELETE;`)
	defer db.Close()

	mgr := auth.NewManager(db, []byte("0123456789abcdef0123456789abcdef"))
	if _, _, err := mgr.EnsureAdmin(context.Background(), "admin", "AdminSecret!2026"); err != nil {
		t.Fatalf("EnsureAdmin: %v", err)
	}

	handler := httpapi.NewHandler(httpapi.Deps{
		Config: config.Config{DataDir: dataDir, AdminUser: "admin"},
		DB:     db,
		Auth:   mgr,
	})

	// 1. Unauthenticated /me returns 401
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/v1/admin/me", nil)
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 unauthenticated, got %d", rec.Code)
	}

	// 2. Wrong password returns 401
	badBody, _ := json.Marshal(map[string]string{"username": "admin", "password": "bad"})
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/v1/admin/login", bytes.NewReader(badBody))
	req.RemoteAddr = "198.51.100.2:1234"
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 bad password, got %d", rec.Code)
	}

	// 3. Valid login sets HttpOnly SameSite=Lax cookie and logs audit
	goodBody, _ := json.Marshal(map[string]string{"username": "admin", "password": "AdminSecret!2026"})
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/v1/admin/login", bytes.NewReader(goodBody))
	req.RemoteAddr = "198.51.100.3:1234"
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 login, got %d: %s", rec.Code, rec.Body.String())
	}
	cookies := rec.Result().Cookies()
	if len(cookies) == 0 || !cookies[0].HttpOnly || cookies[0].SameSite != http.SameSiteLaxMode {
		t.Fatalf("expected HttpOnly SameSite=Lax cookie, got %+v", cookies)
	}
	sessionCookie := cookies[0]

	// 4. Authenticated /me returns 200
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/v1/admin/me", nil)
	req.AddCookie(sessionCookie)
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 /me, got %d", rec.Code)
	}

	// Verify audit_logs entry written
	var auditCount int
	if err := db.SQL().QueryRow("SELECT COUNT(*) FROM audit_logs WHERE action='admin.login';").Scan(&auditCount); err != nil {
		t.Fatalf("query audit_logs: %v", err)
	}
	if auditCount < 1 {
		t.Fatalf("expected audit log for admin.login, got %d", auditCount)
	}

	// 5. Logout revokes session
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/v1/admin/logout", nil)
	req.AddCookie(sessionCookie)
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 logout, got %d", rec.Code)
	}

	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/v1/admin/me", nil)
	req.AddCookie(sessionCookie)
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 after logout, got %d", rec.Code)
	}
}
