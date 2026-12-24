package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/liuxia/server/internal/auth"
	"github.com/liuxia/server/internal/config"
	"github.com/liuxia/server/internal/relay"
	"github.com/liuxia/server/internal/signaling"
	"github.com/liuxia/server/internal/store"
)

type Deps struct {
	Config    config.Config
	DB        *store.DB
	Auth      *auth.Manager
	Signaling *signaling.Hub
	Relay     *relay.Broker
}

func NewHandler(deps Deps) http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /api/v1/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{
			"status":          "ok",
			"service":         "liuxia-server",
			"storedUserBytes": 0,
			"time":            time.Now().UTC().Format(time.RFC3339),
		})
	})

	mux.HandleFunc("POST /api/v1/admin/login", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Username string `json:"username"`
			Password string `json:"password"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8*1024)).Decode(&body); err != nil {
			writeError(w, http.StatusBadRequest, "请求格式无效")
			return
		}
		ip := extractClientIP(r, deps.Config.TrustProxy)
		token, err := deps.Auth.Login(r.Context(), strings.TrimSpace(body.Username), body.Password, ip)
		if errors.Is(err, auth.ErrRateLimited) {
			writeError(w, http.StatusTooManyRequests, "登录尝试过于频繁，请稍后再试")
			return
		}
		if errors.Is(err, auth.ErrInvalidCredentials) {
			writeError(w, http.StatusUnauthorized, "用户名或密码错误")
			return
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, "登录服务异常")
			return
		}

		secureCookie := r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https")
		http.SetCookie(w, &http.Cookie{
			Name:     auth.SessionCookieName,
			Value:    token,
			Path:     "/",
			HttpOnly: true,
			Secure:   secureCookie,
			SameSite: http.SameSiteLaxMode,
			MaxAge:   86400,
		})
		writeJSON(w, http.StatusOK, map[string]any{
			"username": strings.TrimSpace(body.Username),
		})
	})

	mux.Handle("POST /api/v1/admin/logout", deps.Auth.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if cookie, err := r.Cookie(auth.SessionCookieName); err == nil {
			deps.Auth.RevokeSession(cookie.Value)
		}
		user := auth.AdminUserFromContext(r.Context())
		_ = deps.Auth.RecordAudit(r.Context(), user, "admin.logout", user, map[string]any{}, extractClientIP(r, deps.Config.TrustProxy))
		http.SetCookie(w, &http.Cookie{
			Name:     auth.SessionCookieName,
			Value:    "",
			Path:     "/",
			HttpOnly: true,
			SameSite: http.SameSiteLaxMode,
			MaxAge:   -1,
		})
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})))

	mux.Handle("GET /api/v1/admin/me", deps.Auth.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{
			"username": auth.AdminUserFromContext(r.Context()),
		})
	})))

	if deps.Signaling != nil {
		mux.HandleFunc("GET /api/v1/ws/signal", deps.Signaling.ServeWS)
	}
	if deps.Relay != nil {
		mux.HandleFunc("GET /api/v1/ws/relay/{sessionId}", deps.Relay.ServeWS)
	}

	if deps.Config.WebDir != "" {
		mux.Handle("/", spaFileServer(deps.Config.WebDir))
	}

	return securityHeaders(mux)
}

func spaFileServer(webDir string) http.Handler {
	cleanDir := filepath.Clean(webDir)
	fs := http.FileServer(http.Dir(cleanDir))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") || strings.HasPrefix(r.URL.Path, "/dl/") {
			http.NotFound(w, r)
			return
		}
		rel := strings.TrimPrefix(filepath.Clean("/"+r.URL.Path), "/")
		candidate := filepath.Join(cleanDir, rel)
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
			fs.ServeHTTP(w, r)
			return
		}
		indexPath := filepath.Join(cleanDir, "index.html")
		if _, err := os.Stat(indexPath); err == nil {
			http.ServeFile(w, r, indexPath)
			return
		}
		http.NotFound(w, r)
	})
}
