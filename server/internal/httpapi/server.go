package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/liuxia/server/internal/auth"
	"github.com/liuxia/server/internal/cloudcfg"
	"github.com/liuxia/server/internal/config"
	"github.com/liuxia/server/internal/relay"
	"github.com/liuxia/server/internal/release"
	"github.com/liuxia/server/internal/resources"
	"github.com/liuxia/server/internal/signaling"
	"github.com/liuxia/server/internal/store"
	"github.com/liuxia/server/internal/telemetry"
)

type Deps struct {
	Config    config.Config
	DB        *store.DB
	Auth      *auth.Manager
	Signaling *signaling.Hub
	Relay     *relay.Broker
	Releases  *release.Service
	Resources *resources.Service
	CloudCfg  *cloudcfg.Service
	Telemetry *telemetry.Service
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

	// WebSocket endpoints
	if deps.Signaling != nil {
		mux.HandleFunc("GET /api/v1/ws/signal", deps.Signaling.ServeWS)
	}
	if deps.Relay != nil {
		mux.HandleFunc("GET /api/v1/ws/relay/{sessionId}", deps.Relay.ServeWS)
	}

	// Public & Download endpoints
	if deps.Releases != nil {
		mux.HandleFunc("GET /api/v1/public/latest", func(w http.ResponseWriter, r *http.Request) {
			abi := r.URL.Query().Get("abi")
			rel, err := deps.Releases.LatestPublic(r.Context(), abi)
			if errors.Is(err, release.ErrNotFound) {
				writeError(w, http.StatusNotFound, "暂无已发布的正式安装包")
				return
			}
			if err != nil {
				writeError(w, http.StatusInternalServerError, "查询版本失败")
				return
			}
			writeJSON(w, http.StatusOK, rel)
		})

		mux.HandleFunc("GET /api/v1/public/releases", func(w http.ResponseWriter, r *http.Request) {
			list, err := deps.Releases.List(r.Context(), true)
			if err != nil {
				writeError(w, http.StatusInternalServerError, "查询版本历史失败")
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"releases": list})
		})

		mux.HandleFunc("GET /dl/latest", func(w http.ResponseWriter, r *http.Request) {
			rel, err := deps.Releases.LatestPublic(r.Context(), r.URL.Query().Get("abi"))
			if errors.Is(err, release.ErrNotFound) {
				writeError(w, http.StatusNotFound, "暂无可下载安装包")
				return
			}
			if err != nil {
				writeError(w, http.StatusInternalServerError, "读取安装包失败")
				return
			}
			serveReleaseAPK(w, r, deps.Releases, rel)
		})

		mux.HandleFunc("GET /api/v1/public/releases/{id}/download", func(w http.ResponseWriter, r *http.Request) {
			id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
			if err != nil {
				writeError(w, http.StatusBadRequest, "版本 ID 无效")
				return
			}
			rel, err := deps.Releases.GetByID(r.Context(), id)
			if errors.Is(err, release.ErrNotFound) || rel.Status != "published" {
				writeError(w, http.StatusNotFound, "安装包不存在或未发布")
				return
			}
			if err != nil {
				writeError(w, http.StatusInternalServerError, "读取安装包失败")
				return
			}
			serveReleaseAPK(w, r, deps.Releases, rel)
		})

		mux.HandleFunc("GET /api/v1/client/check-update", func(w http.ResponseWriter, r *http.Request) {
			q := r.URL.Query()
			curVer, _ := strconv.Atoi(q.Get("versionCode"))
			sdk, _ := strconv.Atoi(q.Get("sdk"))
			matched, err := deps.Releases.CheckUpdate(r.Context(), release.CheckQuery{
				CurrentVersionCode: curVer,
				DeviceHash:         q.Get("deviceHash"),
				Model:              q.Get("model"),
				SDK:                sdk,
				Channel:            q.Get("channel"),
				ABI:                q.Get("abi"),
			})
			if err != nil {
				writeError(w, http.StatusInternalServerError, "检查更新失败")
				return
			}
			if matched == nil {
				writeJSON(w, http.StatusOK, map[string]any{"hasUpdate": false})
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{
				"hasUpdate": true,
				"release":   matched,
			})
		})
	}

	// Client Resource Pack endpoints
	if deps.Resources != nil {
		mux.HandleFunc("GET /api/v1/client/resources", func(w http.ResponseWriter, r *http.Request) {
			packs, err := deps.Resources.List(r.Context(), true)
			if err != nil {
				writeError(w, http.StatusInternalServerError, "获取资源包失败")
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"resources": packs})
		})

		mux.HandleFunc("GET /api/v1/client/resources/{packKey}/download", func(w http.ResponseWriter, r *http.Request) {
			pack, err := deps.Resources.GetByKey(r.Context(), r.PathValue("packKey"))
			if errors.Is(err, resources.ErrNotFound) || !pack.Enabled {
				writeError(w, http.StatusNotFound, "资源包不存在或未启用")
				return
			}
			if err != nil {
				writeError(w, http.StatusInternalServerError, "读取资源包失败")
				return
			}
			f, err := os.Open(deps.Resources.FileAbsPath(pack))
			if err != nil {
				writeError(w, http.StatusNotFound, "资源文件缺失")
				return
			}
			defer f.Close()
			info, err := f.Stat()
			if err != nil {
				writeError(w, http.StatusInternalServerError, "读取资源状态失败")
				return
			}
			deps.Resources.IncrementDownload(r.Context(), pack.PackKey)
			w.Header().Set("X-Checksum-SHA256", pack.SHA256)
			w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, filepath.Base(pack.FilePath)))
			http.ServeContent(w, r, filepath.Base(pack.FilePath), info.ModTime(), f)
		})
	}

	// Client Cloud Config endpoint
	if deps.CloudCfg != nil {
		mux.HandleFunc("GET /api/v1/client/cloud-config", func(w http.ResponseWriter, r *http.Request) {
			q := r.URL.Query()
			sdk, _ := strconv.Atoi(q.Get("sdk"))
			res, err := deps.CloudCfg.Match(r.Context(), q.Get("brand"), q.Get("model"), sdk)
			if err != nil {
				writeError(w, http.StatusInternalServerError, "读取云控规则失败")
				return
			}
			writeJSON(w, http.StatusOK, res)
		})
	}

	// Client Opt-In Telemetry endpoint
	if deps.Telemetry != nil {
		mux.HandleFunc("POST /api/v1/client/telemetry", func(w http.ResponseWriter, r *http.Request) {
			var rep telemetry.Report
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32*1024)).Decode(&rep); err != nil {
				writeError(w, http.StatusBadRequest, "诊断日志格式无效")
				return
			}
			ip := extractClientIP(r, deps.Config.TrustProxy)
			if err := deps.Telemetry.Ingest(r.Context(), rep, ip); err != nil {
				writeError(w, http.StatusTooManyRequests, err.Error())
				return
			}
			writeJSON(w, http.StatusAccepted, map[string]string{"status": "accepted"})
		})
	}

	// Admin Auth endpoints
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
		writeJSON(w, http.StatusOK, map[string]any{"username": strings.TrimSpace(body.Username)})
	})

	requireAdmin := deps.Auth.Middleware

	mux.Handle("POST /api/v1/admin/logout", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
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

	mux.Handle("GET /api/v1/admin/me", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"username": auth.AdminUserFromContext(r.Context())})
	})))

	mux.Handle("PUT /api/v1/admin/credentials", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			CurrentPassword string `json:"currentPassword"`
			NewUsername     string `json:"newUsername"`
			NewPassword     string `json:"newPassword"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8*1024)).Decode(&body); err != nil {
			writeError(w, http.StatusBadRequest, "请求格式无效")
			return
		}
		currentUser := auth.AdminUserFromContext(r.Context())
		oldToken := ""
		if cookie, err := r.Cookie(auth.SessionCookieName); err == nil {
			oldToken = cookie.Value
		}
		freshToken, finalUser, err := deps.Auth.UpdateCredentials(
			r.Context(),
			currentUser,
			body.CurrentPassword,
			body.NewUsername,
			body.NewPassword,
			oldToken,
			extractClientIP(r, deps.Config.TrustProxy),
		)
		if errors.Is(err, auth.ErrInvalidCredentials) {
			writeError(w, http.StatusUnauthorized, "当前密码不正确")
			return
		}
		if errors.Is(err, auth.ErrInvalidUsername) || errors.Is(err, auth.ErrWeakPassword) || errors.Is(err, auth.ErrUsernameTaken) {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, "修改账号或密码失败")
			return
		}

		secureCookie := r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https")
		http.SetCookie(w, &http.Cookie{
			Name:     auth.SessionCookieName,
			Value:    freshToken,
			Path:     "/",
			HttpOnly: true,
			Secure:   secureCookie,
			SameSite: http.SameSiteLaxMode,
			MaxAge:   86400,
		})
		writeJSON(w, http.StatusOK, map[string]any{"username": finalUser, "status": "updated"})
	})))

	// Admin Dashboard
	mux.Handle("GET /api/v1/admin/dashboard", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var sigStats signaling.SignalStats
		if deps.Signaling != nil {
			sigStats = deps.Signaling.Stats()
		}
		var relayStats relay.RelayStats
		if deps.Relay != nil {
			relayStats = deps.Relay.Stats()
		}
		var totalDownloads int64
		if deps.Releases != nil {
			totalDownloads = deps.Releases.TotalDownloads(r.Context())
		}
		var crashCount int64
		if deps.Telemetry != nil {
			crashCount = deps.Telemetry.CountCrashes(r.Context())
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"signaling":      sigStats,
			"relay":          relayStats,
			"totalDownloads": totalDownloads,
			"crashCount":     crashCount,
			"serverTime":     time.Now().UTC().Format(time.RFC3339),
		})
	})))

	// Admin Relay Settings
	mux.Handle("GET /api/v1/admin/relay-settings", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s, err := deps.DB.GetRelaySettings()
		if err != nil {
			writeError(w, http.StatusInternalServerError, "读取转发配置失败")
			return
		}
		writeJSON(w, http.StatusOK, s)
	})))

	mux.Handle("PUT /api/v1/admin/relay-settings", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var in store.RelaySettings
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8*1024)).Decode(&in); err != nil {
			writeError(w, http.StatusBadRequest, "转发配置格式无效")
			return
		}
		updated, err := deps.DB.UpdateRelaySettings(in)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "更新转发配置失败")
			return
		}
		if deps.Relay != nil {
			deps.Relay.ReloadSettings(updated)
		}
		user := auth.AdminUserFromContext(r.Context())
		_ = deps.Auth.RecordAudit(r.Context(), user, "relay.settings.update", "relay_settings", updated, extractClientIP(r, deps.Config.TrustProxy))
		writeJSON(w, http.StatusOK, updated)
	})))

	// Admin Releases CRUD
	if deps.Releases != nil {
		mux.Handle("GET /api/v1/admin/releases", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			list, err := deps.Releases.List(r.Context(), false)
			if err != nil {
				writeError(w, http.StatusInternalServerError, "获取版本列表失败")
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"releases": list})
		})))

		mux.Handle("POST /api/v1/admin/releases", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			r.Body = http.MaxBytesReader(w, r.Body, 160<<20) // 160MB cap for official APK upload (incl. universal APK)
			if err := r.ParseMultipartForm(16 << 20); err != nil {
				writeError(w, http.StatusBadRequest, "解析安装包上传表单失败："+err.Error())
				return
			}
			defer func() {
				if r.MultipartForm != nil {
					_ = r.MultipartForm.RemoveAll()
				}
			}()
			file, _, err := r.FormFile("file")
			if err != nil {
				writeError(w, http.StatusBadRequest, "请上传 APK 安装包文件")
				return
			}
			defer file.Close()

			verCode, _ := strconv.Atoi(r.FormValue("versionCode"))
			minSDK, _ := strconv.Atoi(r.FormValue("minOsSdk"))
			rollout, errRollout := strconv.Atoi(r.FormValue("rolloutPercent"))
			if errRollout != nil {
				rollout = 100
			}
			forceUpdate := strings.EqualFold(r.FormValue("forceUpdate"), "true") || r.FormValue("forceUpdate") == "1"
			var targetModels []string
			if rawModels := strings.TrimSpace(r.FormValue("targetModels")); rawModels != "" {
				for _, m := range strings.Split(rawModels, ",") {
					if t := strings.TrimSpace(m); t != "" {
						targetModels = append(targetModels, t)
					}
				}
			}

			created, err := deps.Releases.Create(r.Context(), release.CreateInput{
				VersionName:    r.FormValue("versionName"),
				VersionCode:    verCode,
				ABI:            r.FormValue("abi"),
				Channel:        r.FormValue("channel"),
				Changelog:      r.FormValue("changelog"),
				MinOSSDK:       minSDK,
				ForceUpdate:    forceUpdate,
				RolloutPercent: rollout,
				TargetModels:   targetModels,
				Status:         r.FormValue("status"),
			}, file)
			if err != nil {
				writeError(w, http.StatusBadRequest, err.Error())
				return
			}
			user := auth.AdminUserFromContext(r.Context())
			_ = deps.Auth.RecordAudit(r.Context(), user, "release.create", created.VersionName+"-"+created.ABI, map[string]any{"versionCode": created.VersionCode, "sha256": created.SHA256}, extractClientIP(r, deps.Config.TrustProxy))
			writeJSON(w, http.StatusCreated, created)
		})))

		mux.Handle("PUT /api/v1/admin/releases/{id}", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
			if err != nil {
				writeError(w, http.StatusBadRequest, "版本 ID 无效")
				return
			}
			var in release.UpdateMetaInput
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32*1024)).Decode(&in); err != nil {
				writeError(w, http.StatusBadRequest, "参数格式无效")
				return
			}
			updated, err := deps.Releases.UpdateMeta(r.Context(), id, in)
			if errors.Is(err, release.ErrNotFound) {
				writeError(w, http.StatusNotFound, "版本不存在")
				return
			}
			if err != nil {
				writeError(w, http.StatusInternalServerError, "更新版本策略失败")
				return
			}
			user := auth.AdminUserFromContext(r.Context())
			_ = deps.Auth.RecordAudit(r.Context(), user, "release.update", fmt.Sprintf("%d", id), in, extractClientIP(r, deps.Config.TrustProxy))
			writeJSON(w, http.StatusOK, updated)
		})))

		mux.Handle("DELETE /api/v1/admin/releases/{id}", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
			if err != nil {
				writeError(w, http.StatusBadRequest, "版本 ID 无效")
				return
			}
			if err := deps.Releases.Delete(r.Context(), id); err != nil {
				if errors.Is(err, release.ErrNotFound) {
					writeError(w, http.StatusNotFound, "版本不存在")
					return
				}
				writeError(w, http.StatusInternalServerError, "删除版本失败")
				return
			}
			user := auth.AdminUserFromContext(r.Context())
			_ = deps.Auth.RecordAudit(r.Context(), user, "release.delete", fmt.Sprintf("%d", id), map[string]any{}, extractClientIP(r, deps.Config.TrustProxy))
			writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
		})))
	}

	// Admin Resources CRUD
	if deps.Resources != nil {
		mux.Handle("GET /api/v1/admin/resources", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			list, err := deps.Resources.List(r.Context(), false)
			if err != nil {
				writeError(w, http.StatusInternalServerError, "获取资源包列表失败")
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"resources": list})
		})))

		mux.Handle("POST /api/v1/admin/resources", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			r.Body = http.MaxBytesReader(w, r.Body, 160<<20)
			if err := r.ParseMultipartForm(16 << 20); err != nil {
				writeError(w, http.StatusBadRequest, "解析资源上传表单失败："+err.Error())
				return
			}
			defer func() {
				if r.MultipartForm != nil {
					_ = r.MultipartForm.RemoveAll()
				}
			}()
			file, header, err := r.FormFile("file")
			if err != nil {
				writeError(w, http.StatusBadRequest, "请上传资源包文件")
				return
			}
			defer file.Close()

			enabled := true
			if rawEn := strings.TrimSpace(r.FormValue("enabled")); rawEn != "" {
				enabled = strings.EqualFold(rawEn, "true") || rawEn == "1"
			}
			pack, err := deps.Resources.Upsert(r.Context(), resources.UpsertInput{
				PackKey:  r.FormValue("packKey"),
				Name:     r.FormValue("name"),
				Category: r.FormValue("category"),
				Version:  r.FormValue("version"),
				Enabled:  enabled,
			}, file, header.Filename)
			if err != nil {
				writeError(w, http.StatusBadRequest, err.Error())
				return
			}
			user := auth.AdminUserFromContext(r.Context())
			_ = deps.Auth.RecordAudit(r.Context(), user, "resource.upsert", pack.PackKey, map[string]any{"version": pack.Version, "sha256": pack.SHA256}, extractClientIP(r, deps.Config.TrustProxy))
			writeJSON(w, http.StatusCreated, pack)
		})))

		mux.Handle("PUT /api/v1/admin/resources/{packKey}", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var body struct {
				Enabled bool `json:"enabled"`
			}
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4*1024)).Decode(&body); err != nil {
				writeError(w, http.StatusBadRequest, "参数无效")
				return
			}
			pack, err := deps.Resources.SetEnabled(r.Context(), r.PathValue("packKey"), body.Enabled)
			if errors.Is(err, resources.ErrNotFound) {
				writeError(w, http.StatusNotFound, "资源包不存在")
				return
			}
			if err != nil {
				writeError(w, http.StatusInternalServerError, "更新资源包失败")
				return
			}
			user := auth.AdminUserFromContext(r.Context())
			_ = deps.Auth.RecordAudit(r.Context(), user, "resource.toggle", pack.PackKey, body, extractClientIP(r, deps.Config.TrustProxy))
			writeJSON(w, http.StatusOK, pack)
		})))

		mux.Handle("DELETE /api/v1/admin/resources/{packKey}", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			key := r.PathValue("packKey")
			if err := deps.Resources.Delete(r.Context(), key); err != nil {
				if errors.Is(err, resources.ErrNotFound) {
					writeError(w, http.StatusNotFound, "资源包不存在")
					return
				}
				writeError(w, http.StatusInternalServerError, "删除资源包失败")
				return
			}
			user := auth.AdminUserFromContext(r.Context())
			_ = deps.Auth.RecordAudit(r.Context(), user, "resource.delete", key, map[string]any{}, extractClientIP(r, deps.Config.TrustProxy))
			writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
		})))
	}

	// Admin Cloud Config CRUD
	if deps.CloudCfg != nil {
		mux.Handle("GET /api/v1/admin/cloud-configs", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			list, err := deps.CloudCfg.List(r.Context())
			if err != nil {
				writeError(w, http.StatusInternalServerError, "读取云控规则失败")
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"rules": list})
		})))

		mux.Handle("POST /api/v1/admin/cloud-configs", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var rule cloudcfg.Rule
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32*1024)).Decode(&rule); err != nil {
				writeError(w, http.StatusBadRequest, "规则格式无效")
				return
			}
			created, err := deps.CloudCfg.Create(r.Context(), rule)
			if err != nil {
				writeError(w, http.StatusBadRequest, err.Error())
				return
			}
			user := auth.AdminUserFromContext(r.Context())
			_ = deps.Auth.RecordAudit(r.Context(), user, "cloudcfg.create", created.RuleName, created, extractClientIP(r, deps.Config.TrustProxy))
			writeJSON(w, http.StatusCreated, created)
		})))

		mux.Handle("PUT /api/v1/admin/cloud-configs/{id}", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
			if err != nil {
				writeError(w, http.StatusBadRequest, "规则 ID 无效")
				return
			}
			var rule cloudcfg.Rule
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32*1024)).Decode(&rule); err != nil {
				writeError(w, http.StatusBadRequest, "规则格式无效")
				return
			}
			updated, err := deps.CloudCfg.Update(r.Context(), id, rule)
			if err != nil {
				writeError(w, http.StatusBadRequest, err.Error())
				return
			}
			user := auth.AdminUserFromContext(r.Context())
			_ = deps.Auth.RecordAudit(r.Context(), user, "cloudcfg.update", updated.RuleName, updated, extractClientIP(r, deps.Config.TrustProxy))
			writeJSON(w, http.StatusOK, updated)
		})))

		mux.Handle("DELETE /api/v1/admin/cloud-configs/{id}", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
			if err != nil {
				writeError(w, http.StatusBadRequest, "规则 ID 无效")
				return
			}
			if err := deps.CloudCfg.Delete(r.Context(), id); err != nil {
				writeError(w, http.StatusInternalServerError, "删除规则失败")
				return
			}
			user := auth.AdminUserFromContext(r.Context())
			_ = deps.Auth.RecordAudit(r.Context(), user, "cloudcfg.delete", fmt.Sprintf("%d", id), map[string]any{}, extractClientIP(r, deps.Config.TrustProxy))
			writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
		})))
	}

	// Admin Crashes & Audit Logs
	if deps.Telemetry != nil {
		mux.Handle("GET /api/v1/admin/crashes", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
			list, err := deps.Telemetry.ListCrashes(r.Context(), limit)
			if err != nil {
				writeError(w, http.StatusInternalServerError, "查询诊断记录失败")
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"crashes": list})
		})))

		mux.Handle("GET /api/v1/admin/audit-logs", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
			list, err := deps.Telemetry.ListAuditLogs(r.Context(), limit)
			if err != nil {
				writeError(w, http.StatusInternalServerError, "查询审计日志失败")
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"logs": list})
		})))
	}

	if deps.Config.WebDir != "" {
		mux.Handle("/", spaFileServer(deps.Config.WebDir))
	}

	return securityHeaders(mux)
}

func serveReleaseAPK(w http.ResponseWriter, r *http.Request, svc *release.Service, rel release.Release) {
	f, err := os.Open(svc.FileAbsPath(rel))
	if err != nil {
		writeError(w, http.StatusNotFound, "安装包文件缺失")
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "读取安装包信息失败")
		return
	}
	svc.IncrementDownload(r.Context(), rel.ID)
	dlName := fmt.Sprintf("liuxia-v%s-%s.apk", rel.VersionName, rel.ABI)
	w.Header().Set("Content-Type", "application/vnd.android.package-archive")
	w.Header().Set("X-Checksum-SHA256", rel.SHA256)
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, dlName))
	http.ServeContent(w, r, dlName, info.ModTime(), f)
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
