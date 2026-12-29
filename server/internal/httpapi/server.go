package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/liuxia/server/internal/alerts"
	"github.com/liuxia/server/internal/analytics"
	"github.com/liuxia/server/internal/announcements"
	"github.com/liuxia/server/internal/auth"
	"github.com/liuxia/server/internal/cloudcfg"
	"github.com/liuxia/server/internal/config"
	"github.com/liuxia/server/internal/feedback"
	"github.com/liuxia/server/internal/relay"
	"github.com/liuxia/server/internal/release"
	"github.com/liuxia/server/internal/resources"
	"github.com/liuxia/server/internal/security"
	"github.com/liuxia/server/internal/signaling"
	"github.com/liuxia/server/internal/store"
	"github.com/liuxia/server/internal/telemetry"
)

type Deps struct {
	Config        config.Config
	DB            *store.DB
	Auth          *auth.Manager
	Signaling     *signaling.Hub
	Relay         *relay.Broker
	Releases      *release.Service
	Resources     *resources.Service
	CloudCfg      *cloudcfg.Service
	Telemetry     *telemetry.Service
	Analytics     *analytics.Service
	Announcements *announcements.Service
	Feedback      *feedback.Service
	Blocklist     *security.BlocklistService
	Alerts        *alerts.Service
	StartedAt     time.Time
}

type runtimeSample struct {
	TimeLabel   string  `json:"timeLabel"`
	HeapMB      float64 `json:"heapMB"`
	Goroutines  int     `json:"goroutines"`
	OnlinePeers int     `json:"onlinePeers"`
	RelayMBps   float64 `json:"relayMBps"`
}

type runtimeSampler struct {
	mu      sync.RWMutex
	samples []runtimeSample
	maxLen  int
	cnZone  *time.Location
}

func newRuntimeSampler(maxLen int) *runtimeSampler {
	return &runtimeSampler{
		samples: make([]runtimeSample, 0, maxLen),
		maxLen:  maxLen,
		cnZone:  time.FixedZone("CST", 8*3600),
	}
}

func (rs *runtimeSampler) capture(deps Deps) {
	var mem runtime.MemStats
	runtime.ReadMemStats(&mem)
	onlinePeers := 0
	if deps.Signaling != nil {
		onlinePeers = deps.Signaling.Stats().OnlinePeers
	}
	var relayBps int64
	if deps.Relay != nil {
		relayBps = deps.Relay.Stats().CurrentBytesPerSec
	}
	heapMB := float64(int64((float64(mem.HeapAlloc)/(1024*1024))*100+0.5)) / 100
	relayMBps := float64(int64((float64(relayBps)/(1024*1024))*100+0.5)) / 100
	sample := runtimeSample{
		TimeLabel:   time.Now().In(rs.cnZone).Format("15:04:05"),
		HeapMB:      heapMB,
		Goroutines:  runtime.NumGoroutine(),
		OnlinePeers: onlinePeers,
		RelayMBps:   relayMBps,
	}
	rs.mu.Lock()
	if len(rs.samples) >= rs.maxLen {
		copy(rs.samples, rs.samples[1:])
		rs.samples[len(rs.samples)-1] = sample
	} else {
		rs.samples = append(rs.samples, sample)
	}
	rs.mu.Unlock()
}

func (rs *runtimeSampler) snapshot() []runtimeSample {
	rs.mu.RLock()
	out := make([]runtimeSample, len(rs.samples))
	copy(out, rs.samples)
	rs.mu.RUnlock()
	return out
}

func NewHandler(deps Deps) http.Handler {
	mux := http.NewServeMux()
	startedAt := deps.StartedAt
	if startedAt.IsZero() {
		startedAt = time.Now()
	}

	// Background 30-minute in-memory runtime sampler (180 samples * 10s = 30 min, 0 disk usage)
	sampler := newRuntimeSampler(180)
	sampler.capture(deps)
	go func() {
		ticker := time.NewTicker(10 * time.Second)
		defer ticker.Stop()
		for range ticker.C {
			sampler.capture(deps)
		}
	}()

	// Pure in-memory 100-event real-time ring buffer & typed SSE hub (0 disk bytes)
	liveHub := NewLiveEventHub(100)
	liveHub.Publish("admin", "服务端进程就绪", "零落盘实时事件流已启动", "success")

	// Pure in-memory public web SSE push hub (0 disk bytes)
	publicPush := NewPublicPushHub()

	// Pure in-memory live online device presence registry (0 disk bytes, 40s fallback TTL)
	presenceHub := NewOnlinePresenceHub(presenceDefaultTTL)

	geoLookupFn := func(ip string) analytics.GeoInfo {
		if deps.Analytics == nil {
			return analytics.GeoInfo{}
		}
		return deps.Analytics.LookupGeo(ip)
	}

	snapshotPresence := func() ([]OnlineDevice, OnlineSummary) {
		var peers []signaling.LivePeerSnapshot
		if deps.Signaling != nil {
			peers = deps.Signaling.ListLivePeers()
		}
		return presenceHub.Snapshot(peers, geoLookupFn)
	}

	broadcastPresenceSync := func() {
		devices, summary := snapshotPresence()
		liveHub.BroadcastFrame("presence_sync", map[string]any{
			"summary":    summary,
			"devices":    devices,
			"serverTime": time.Now().UTC().Format(time.RFC3339),
		})
	}

	hasAnyLiveConn := func(devID string) bool {
		if devID == "" {
			return false
		}
		if deps.Signaling != nil && deps.Signaling.HasActiveDevice(devID) {
			return true
		}
		return publicPush.HasActiveDevice(devID)
	}

	filterWebAnnouncements := func(list []announcements.Announcement) []announcements.Announcement {
		out := make([]announcements.Announcement, 0, len(list))
		for _, ann := range list {
			if strings.TrimSpace(ann.TargetVersion) == "" {
				out = append(out, ann)
			}
		}
		return out
	}

	broadcastAnnouncementsSync := func(ctx context.Context) int {
		if deps.Announcements == nil {
			return 0
		}
		list, err := deps.Announcements.List(ctx, true)
		if err != nil {
			return 0
		}
		nowStr := time.Now().UTC().Format(time.RFC3339)
		webList := filterWebAnnouncements(list)
		pushed := publicPush.Broadcast("announcements", map[string]any{
			"announcements": webList,
			"serverTime":    nowStr,
		})
		if deps.Signaling != nil {
			pushed += deps.Signaling.BroadcastSystemEvent("ANNOUNCEMENTS_SYNC", map[string]any{
				"announcements": list,
				"serverTime":    nowStr,
			})
		}
		liveHub.BroadcastFrame("data_invalidate", map[string]any{
			"scopes": []string{"announcements", "dashboard"},
		})
		return pushed
	}

	broadcastReleaseSync := func(ctx context.Context) {
		if deps.Releases == nil {
			return
		}
		var latest any
		if rel, err := deps.Releases.LatestPublic(ctx, "arm64-v8a"); err == nil {
			latest = rel
		}
		nowStr := time.Now().UTC().Format(time.RFC3339)
		publicPush.Broadcast("release", map[string]any{
			"release":    latest,
			"serverTime": nowStr,
		})
		if deps.Signaling != nil {
			deps.Signaling.BroadcastSystemEvent("RELEASE_SYNC", map[string]any{
				"release":    latest,
				"serverTime": nowStr,
			})
		}
		liveHub.BroadcastFrame("data_invalidate", map[string]any{
			"scopes": []string{"releases", "dashboard"},
		})
	}

	// Background 5-second sweeper so stale HTTP-only entries expire promptly and notify Admin SSE
	go func() {
		ticker := time.NewTicker(5 * time.Second)
		defer ticker.Stop()
		for range ticker.C {
			expired := presenceHub.PruneExpired(hasAnyLiveConn)
			if len(expired) > 0 {
				broadcastPresenceSync()
			}
		}
	}()

	if deps.Signaling != nil {
		deps.Signaling.SetOnPeerLifecycle(func(ev string, peer signaling.LivePeerSnapshot) {
			devID := strings.TrimSpace(peer.VisitorID)
			if devID == "" {
				devID = strings.TrimSpace(peer.ClientID)
			}
			switch ev {
			case "online":
				liveHub.Publish("signal", "互传设备上线", fmt.Sprintf("%s（%s）· %s", peer.Name, peer.DeviceType, peer.IP), "info")
				broadcastPresenceSync()
			case "paired":
				pairTitle := peer.Name
				if peer.PairedWithName != "" {
					pairTitle = peer.PairedWithName + " ⇄ " + peer.Name
				}
				liveHub.Publish("signal", "设备配对成功", pairTitle, "success")
				broadcastPresenceSync()
			case "offline":
				if devID != "" && !hasAnyLiveConn(devID) {
					presenceHub.MarkOfflineByID(devID)
				}
				if cid := strings.TrimSpace(peer.ClientID); cid != "" && cid != devID && !hasAnyLiveConn(cid) {
					presenceHub.MarkOfflineByID(cid)
				}
				liveHub.Publish("signal", "互传设备离线", fmt.Sprintf("%s · %s", peer.Name, peer.IP), "info")
				broadcastPresenceSync()
			}
		})

		deps.Signaling.SetOnWelcome(func(peer signaling.LivePeerSnapshot) {
			if deps.Announcements != nil {
				if list, err := deps.Announcements.List(context.Background(), true); err == nil {
					deps.Signaling.SendSystemEventToPeer(peer.PeerID, "ANNOUNCEMENTS_SYNC", map[string]any{
						"announcements": list,
						"serverTime":    time.Now().UTC().Format(time.RFC3339),
					})
				}
			}
			devID := strings.TrimSpace(peer.VisitorID)
			if devID == "" {
				devID = strings.TrimSpace(peer.ClientID)
			}
			if devID != "" {
				for _, cmd := range presenceHub.PopCommands(devID) {
					deps.Signaling.SendSystemEventToPeer(peer.PeerID, "REMOTE_COMMAND", cmd)
				}
			}
		})

		deps.Signaling.SetOnPresenceFrame(func(peer signaling.LivePeerSnapshot, payload json.RawMessage, offline bool) {
			devID := strings.TrimSpace(peer.VisitorID)
			if devID == "" {
				devID = strings.TrimSpace(peer.ClientID)
			}
			if offline {
				if devID != "" {
					if dev, removed := presenceHub.MarkOfflineByID(devID); removed {
						liveHub.Publish("presence", "在线设备离线", fmt.Sprintf("%s · %s", dev.DeviceName, dev.Province), "info")
					}
				}
				broadcastPresenceSync()
				return
			}
			var in PresenceInput
			if len(payload) > 0 {
				_ = json.Unmarshal(payload, &in)
			}
			if strings.TrimSpace(in.DeviceID) == "" {
				in.DeviceID = devID
			}
			if strings.TrimSpace(in.ClientType) == "" {
				in.ClientType = peer.DeviceType
			}
			if strings.TrimSpace(in.DeviceName) == "" {
				in.DeviceName = peer.Name
			}
			if strings.TrimSpace(in.AppVersion) == "" {
				in.AppVersion = peer.AppVersion
			}
			if strings.TrimSpace(in.Model) == "" {
				in.Model = peer.DeviceModel
			}
			if strings.ToLower(strings.TrimSpace(in.Status)) == "offline" {
				if in.DeviceID != "" {
					presenceHub.MarkOfflineByID(in.DeviceID)
				}
				broadcastPresenceSync()
				return
			}
			geo := geoLookupFn(peer.IP)
			dev, changed := presenceHub.Upsert(in, peer.IP, peer.UserAgent, geo)
			if changed {
				loc := dev.Province
				if dev.City != "" && dev.City != dev.Province {
					loc = dev.Province + " · " + dev.City
				}
				liveHub.Publish("presence", "在线设备活跃", fmt.Sprintf("%s · %s · %s", dev.DeviceName, dev.CurrentView, loc), "info")
			}
			broadcastPresenceSync()
		})
	}

	recordUsage := func(r *http.Request, eventType, clientType, appVersion, visitorSeed string) {
		if deps.Analytics == nil {
			return
		}
		ip := extractClientIP(r, deps.Config.TrustProxy)
		deps.Analytics.RecordEvent(ip, r.UserAgent(), eventType, clientType, appVersion, r.URL.Path, visitorSeed)
	}

	mux.HandleFunc("GET /api/v1/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{
			"status":          "ok",
			"service":         "liuxia-server",
			"storedUserBytes": 0,
			"uptimeSec":       int64(time.Since(startedAt).Seconds()),
			"time":            time.Now().UTC().Format(time.RFC3339),
		})
	})

	pingLimiter := newSimpleIPRateLimiter(120, time.Minute)
	presenceLimiter := newSimpleIPRateLimiter(240, time.Minute)
	feedbackLimiter := newSimpleIPRateLimiter(12, time.Minute)

	// Pure in-memory foreground & background-standby device presence heartbeat (0 disk bytes)
	mux.HandleFunc("POST /api/v1/public/presence", func(w http.ResponseWriter, r *http.Request) {
		ip := extractClientIP(r, deps.Config.TrustProxy)
		if !presenceLimiter.allow(ip) {
			writeError(w, http.StatusTooManyRequests, "请求过于频繁")
			return
		}
		var in PresenceInput
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8*1024)).Decode(&in); err != nil {
			writeError(w, http.StatusBadRequest, "设备心跳格式无效")
			return
		}
		statusLower := strings.ToLower(strings.TrimSpace(in.Status))
		if statusLower == "offline" {
			if dev, removed := presenceHub.MarkOffline(in.DeviceID, ip, r.UserAgent()); removed {
				liveHub.Publish("presence", "在线设备离线", fmt.Sprintf("%s · %s", dev.DeviceName, dev.Province), "info")
			}
			broadcastPresenceSync()
			writeJSON(w, http.StatusOK, map[string]any{"status": "offline", "commands": []DeviceCommand{}})
			return
		}
		if statusLower == "background" && strings.TrimSpace(in.CurrentView) == "" {
			in.CurrentView = "后台待命"
		}
		var geo analytics.GeoInfo
		if deps.Analytics != nil {
			geo = deps.Analytics.LookupGeo(ip)
		}
		dev, changed := presenceHub.Upsert(in, ip, r.UserAgent(), geo)
		if changed {
			loc := dev.Province
			if dev.City != "" && dev.City != dev.Province {
				loc = dev.Province + " · " + dev.City
			}
			liveHub.Publish("presence", "在线设备活跃", fmt.Sprintf("%s · %s · %s", dev.DeviceName, dev.CurrentView, loc), "info")
			broadcastPresenceSync()
		}
		cmds := presenceHub.PopCommands(dev.DeviceID)
		if cmds == nil {
			cmds = []DeviceCommand{}
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"status":   "online",
			"deviceId": dev.DeviceID,
			"commands": cmds,
		})
	})

	// Public real-time SSE stream for Website tabs: pushes announcements, releases, remote notices
	// in sub-second latency AND detects browser tab close immediately via context cancellation (0 disk bytes).
	mux.HandleFunc("GET /api/v1/public/stream", func(w http.ResponseWriter, r *http.Request) {
		flusher, ok := w.(http.Flusher)
		if !ok {
			writeError(w, http.StatusInternalServerError, "当前连接不支持实时流")
			return
		}
		ip := extractClientIP(r, deps.Config.TrustProxy)
		q := r.URL.Query()
		in := PresenceInput{
			DeviceID:     strings.TrimSpace(q.Get("deviceId")),
			Status:       "online",
			DeviceName:   strings.TrimSpace(q.Get("deviceName")),
			ClientType:   strings.TrimSpace(q.Get("clientType")),
			ScreenRes:    strings.TrimSpace(q.Get("screenRes")),
			HardwareSpec: strings.TrimSpace(q.Get("hardwareSpec")),
			NetworkType:  strings.TrimSpace(q.Get("networkType")),
			CurrentView:  strings.TrimSpace(q.Get("currentView")),
		}
		geo := geoLookupFn(ip)
		dev, changed := presenceHub.Upsert(in, ip, r.UserAgent(), geo)

		ch, _, unsub, allowed := publicPush.TrySubscribeWithCap(dev.DeviceID, ip, 16, 512)
		if !allowed {
			writeError(w, http.StatusTooManyRequests, "当前网络并发实时连接数已达上限，请关闭多余标签页后重试")
			return
		}
		defer func() {
			remaining := unsub()
			if remaining == 0 && (deps.Signaling == nil || !deps.Signaling.HasActiveDevice(dev.DeviceID)) {
				if removedDev, removed := presenceHub.MarkOfflineByID(dev.DeviceID); removed {
					liveHub.Publish("presence", "在线设备离线", fmt.Sprintf("%s · %s", removedDev.DeviceName, removedDev.Province), "info")
				}
				broadcastPresenceSync()
			}
		}()

		if changed {
			loc := dev.Province
			if dev.City != "" && dev.City != dev.Province {
				loc = dev.Province + " · " + dev.City
			}
			liveHub.Publish("presence", "在线设备活跃", fmt.Sprintf("%s · %s · %s", dev.DeviceName, dev.CurrentView, loc), "info")
		}
		broadcastPresenceSync()

		// Omit HTTP/2-illegal hop-by-hop Connection header
		w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache, no-transform")
		w.Header().Set("X-Accel-Buffering", "no")

		webAnns := []announcements.Announcement{}
		if deps.Announcements != nil {
			if list, err := deps.Announcements.List(r.Context(), true); err == nil {
				webAnns = filterWebAnnouncements(list)
			}
		}
		var latestRel any
		if deps.Releases != nil {
			if rel, err := deps.Releases.LatestPublic(r.Context(), "arm64-v8a"); err == nil {
				latestRel = rel
			}
		}
		if initBytes, err := json.Marshal(map[string]any{
			"deviceId":      dev.DeviceID,
			"announcements": webAnns,
			"latestRelease": latestRel,
			"serverTime":    time.Now().UTC().Format(time.RFC3339),
		}); err == nil {
			_, _ = fmt.Fprintf(w, "event: init\ndata: %s\n\n", initBytes)
			flusher.Flush()
		}

		for _, cmd := range presenceHub.PopCommands(dev.DeviceID) {
			if cb, err := json.Marshal(cmd); err == nil {
				_, _ = fmt.Fprintf(w, "event: remote_command\ndata: %s\n\n", cb)
				flusher.Flush()
			}
		}

		keepalive := time.NewTicker(20 * time.Second)
		defer keepalive.Stop()
		for {
			select {
			case <-r.Context().Done():
				return
			case frame := <-ch:
				_, _ = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", frame.Event, frame.Data)
				flusher.Flush()
			case <-keepalive.C:
				presenceHub.TouchDevice(dev.DeviceID)
				_, _ = fmt.Fprint(w, ": keepalive\n\n")
				flusher.Flush()
			}
		}
	})

	if deps.Feedback != nil {
		mux.HandleFunc("POST /api/v1/public/feedback", func(w http.ResponseWriter, r *http.Request) {
			ip := extractClientIP(r, deps.Config.TrustProxy)
			if !feedbackLimiter.allow(ip) {
				writeError(w, http.StatusTooManyRequests, "提交过于频繁，请稍后再试")
				return
			}
			var in feedback.CreateInput
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16*1024)).Decode(&in); err != nil {
				writeError(w, http.StatusBadRequest, "反馈内容格式无效")
				return
			}
			in.IP = ip
			if deps.Analytics != nil {
				in.Province = deps.Analytics.LookupGeo(ip).Province
			}
			created, err := deps.Feedback.Create(r.Context(), in)
			if errors.Is(err, feedback.ErrInvalidInput) {
				writeError(w, http.StatusBadRequest, err.Error())
				return
			}
			if err != nil {
				writeError(w, http.StatusInternalServerError, "提交反馈失败")
				return
			}
			liveHub.Publish("feedback", "收到新用户反馈", fmt.Sprintf("#%d · %s", created.ID, clipRunes(created.Content, 36)), "info")
			liveHub.BroadcastFrame("data_invalidate", map[string]any{"scopes": []string{"feedback", "dashboard"}})
			if deps.Alerts != nil {
				deps.Alerts.NotifyAsync("feedback", "收到新的用户反馈工单", fmt.Sprintf("编号 #%d（%s）\n内容：%s\n来源：%s %s", created.ID, created.Category, clipRunes(created.Content, 120), created.Province, created.ClientType))
			}
			writeJSON(w, http.StatusCreated, created)
		})
	}

	// Rich privacy-respecting visitor usage & dwell beacon (web/mobile)
	mux.HandleFunc("POST /api/v1/public/ping", func(w http.ResponseWriter, r *http.Request) {
		ip := extractClientIP(r, deps.Config.TrustProxy)
		if !pingLimiter.allow(ip) {
			writeError(w, http.StatusTooManyRequests, "请求过于频繁")
			return
		}
		var body struct {
			Path         string `json:"path"`
			EventType    string `json:"eventType"`
			ClientType   string `json:"clientType"`
			AppVersion   string `json:"appVersion"`
			VisitorID    string `json:"visitorId"`
			ActionDetail string `json:"actionDetail"`
			Referrer     string `json:"referrer"`
			ScreenRes    string `json:"screenRes"`
			Language     string `json:"language"`
			Timezone     string `json:"timezone"`
			NetworkType  string `json:"networkType"`
			HardwareSpec string `json:"hardwareSpec"`
			DeviceModel  string `json:"deviceModel"`
			DwellSec     int64  `json:"dwellSec"`
		}
		_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 8*1024)).Decode(&body)
		evType := strings.TrimSpace(body.EventType)
		switch evType {
		case "web_visit", "tool_use", "transfer_enter", "download_click", "page_dwell":
		default:
			evType = "web_visit"
		}
		ref := strings.TrimSpace(body.Referrer)
		if ref == "" {
			ref = strings.TrimSpace(r.Referer())
		}
		if deps.Analytics != nil {
			deps.Analytics.RecordEventWithMeta(
				ip,
				r.UserAgent(),
				evType,
				body.ClientType,
				body.AppVersion,
				body.Path,
				body.VisitorID,
				analytics.VisitMeta{
					DeviceModel:  body.DeviceModel,
					ScreenRes:    body.ScreenRes,
					Referrer:     ref,
					Language:     body.Language,
					Timezone:     body.Timezone,
					NetworkType:  body.NetworkType,
					HardwareSpec: body.HardwareSpec,
					DwellSec:     body.DwellSec,
					ActionDetail: body.ActionDetail,
				},
			)
		}
		if evType != "page_dwell" {
			kind := "visit"
			title := "官网新访问"
			if evType == "download_click" {
				kind = "download"
				title = "点击下载安装包"
			} else if evType == "transfer_enter" {
				kind = "signal"
				title = "进入网页互传"
			} else if evType == "tool_use" {
				kind = "visit"
				title = "使用在线工具"
			}
			det := strings.TrimSpace(body.ActionDetail)
			if det == "" {
				det = ip
			} else {
				det = det + " · " + ip
			}
			liveHub.Publish(kind, title, det, "info")
		}
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})

	// WebSocket endpoints
	if deps.Signaling != nil {
		mux.HandleFunc("GET /api/v1/ws/signal", func(w http.ResponseWriter, r *http.Request) {
			if strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
				q := r.URL.Query()
				devType := q.Get("deviceType")
				visitorSeed := strings.TrimSpace(q.Get("visitorId"))
				if visitorSeed == "" {
					visitorSeed = strings.TrimSpace(q.Get("clientId"))
				}
				recordUsage(r, "signal_connect", devType, strings.TrimSpace(q.Get("appVersion")), visitorSeed)
			}
			deps.Signaling.ServeWS(w, r)
		})
	}
	if deps.Relay != nil {
		mux.HandleFunc("GET /api/v1/ws/relay/{sessionId}", func(w http.ResponseWriter, r *http.Request) {
			if strings.EqualFold(r.Header.Get("Upgrade"), "websocket") && deps.Relay.Settings().RelayEnabled {
				recordUsage(r, "relay_connect", "", "", "")
				liveHub.Publish("relay", "建立跨网流式转发", "会话 "+r.PathValue("sessionId"), "warn")
				if deps.Alerts != nil {
					deps.Alerts.NotifyAsync("relay", "检测到跨网加密流式转发开启", fmt.Sprintf("会话编号：%s（纯内存零落盘转发）", r.PathValue("sessionId")))
				}
			}
			deps.Relay.ServeWS(w, r)
		})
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
			pub := make([]release.Release, 0, len(list))
			for _, rel := range list {
				if rel.Channel != "stable" || rel.RolloutPercent < 100 || len(rel.TargetModels) > 0 {
					continue
				}
				rel.TargetModels = nil
				pub = append(pub, rel)
			}
			writeJSON(w, http.StatusOK, map[string]any{"releases": pub})
		})

		mux.HandleFunc("GET /dl/latest", func(w http.ResponseWriter, r *http.Request) {
			uaLower := strings.ToLower(r.UserAgent())
			if strings.Contains(uaLower, "micromessenger") ||
				strings.Contains(uaLower, "qq/") ||
				(strings.Contains(uaLower, "mqqbrowser") && strings.Contains(uaLower, "qq")) {
				abiParam := strings.TrimSpace(r.URL.Query().Get("abi"))
				if abiParam == "" {
					abiParam = "arm64-v8a"
				}
				http.Redirect(w, r, "/?download="+url.QueryEscape(abiParam), http.StatusFound)
				return
			}
			rel, err := deps.Releases.LatestPublic(r.Context(), r.URL.Query().Get("abi"))
			if errors.Is(err, release.ErrNotFound) {
				writeError(w, http.StatusNotFound, "暂无可下载安装包")
				return
			}
			if err != nil {
				writeError(w, http.StatusInternalServerError, "读取安装包失败")
				return
			}
			if isInitialDownloadRequest(r) && !analytics.IsAutomatedClient(r.UserAgent()) {
				recordUsage(r, "apk_download", "", rel.VersionName, "")
				liveHub.Publish("download", "安装包拉取下载", fmt.Sprintf("v%s (%s) · %s", rel.VersionName, rel.ABI, extractClientIP(r, deps.Config.TrustProxy)), "success")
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
			if isInitialDownloadRequest(r) && !analytics.IsAutomatedClient(r.UserAgent()) {
				recordUsage(r, "apk_download", "", rel.VersionName, "")
				liveHub.Publish("download", "安装包拉取下载", fmt.Sprintf("v%s (%s) · %s", rel.VersionName, rel.ABI, extractClientIP(r, deps.Config.TrustProxy)), "success")
			}
			serveReleaseAPK(w, r, deps.Releases, rel)
		})

		mux.HandleFunc("GET /api/v1/client/check-update", func(w http.ResponseWriter, r *http.Request) {
			q := r.URL.Query()
			curVer, _ := strconv.Atoi(q.Get("versionCode"))
			sdk, _ := strconv.Atoi(q.Get("sdk"))
			if deps.Analytics != nil {
				osStr := "安卓系统"
				if sdk > 0 {
					osStr = fmt.Sprintf("安卓系统（接口 %d）", sdk)
				}
				deps.Analytics.RecordEventWithMeta(
					extractClientIP(r, deps.Config.TrustProxy),
					r.UserAgent(),
					"app_launch",
					"android",
					strconv.Itoa(curVer),
					r.URL.Path,
					q.Get("deviceHash"),
					analytics.VisitMeta{
						OSName:       osStr,
						BrowserName:  "流匣安卓端",
						DeviceModel:  strings.TrimSpace(q.Get("model")),
						ActionDetail: "安卓端启动更新检测",
					},
				)
				liveHub.Publish("visit", "安卓端启动检查更新", fmt.Sprintf("%s · %s", strings.TrimSpace(q.Get("model")), extractClientIP(r, deps.Config.TrustProxy)), "info")
			}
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
			if isInitialDownloadRequest(r) {
				deps.Resources.IncrementDownload(r.Context(), pack.PackKey)
				recordUsage(r, "apk_download", "android", pack.Version, "")
				liveHub.Publish("download", "下载离线资源包", fmt.Sprintf("%s (%s) · %s", pack.Name, pack.Version, extractClientIP(r, deps.Config.TrustProxy)), "success")
			}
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

	// Client Active Announcements endpoint
	if deps.Announcements != nil {
		mux.HandleFunc("GET /api/v1/client/announcements", func(w http.ResponseWriter, r *http.Request) {
			list, err := deps.Announcements.List(r.Context(), true)
			if err != nil {
				writeError(w, http.StatusInternalServerError, "读取公告失败")
				return
			}
			ver := strings.TrimSpace(r.URL.Query().Get("version"))
			platform := strings.TrimSpace(strings.ToLower(r.URL.Query().Get("platform")))
			if ver != "" || platform == "web" {
				filtered := make([]announcements.Announcement, 0, len(list))
				for _, ann := range list {
					tv := strings.TrimSpace(ann.TargetVersion)
					if tv == "" {
						filtered = append(filtered, ann)
						continue
					}
					if ver != "" && (strings.EqualFold(tv, ver) || strings.EqualFold(tv, "v"+ver) || strings.EqualFold("v"+tv, ver)) {
						filtered = append(filtered, ann)
					}
				}
				list = filtered
			}
			writeJSON(w, http.StatusOK, map[string]any{"announcements": list})
		})
	}

	// Client Opt-In / Manual Diagnostic Log Upload with Instant Auto-Parsing
	if deps.Telemetry != nil {
		mux.HandleFunc("POST /api/v1/client/telemetry", func(w http.ResponseWriter, r *http.Request) {
			var rep telemetry.Report
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64*1024)).Decode(&rep); err != nil {
				writeError(w, http.StatusBadRequest, "诊断日志格式无效")
				return
			}
			ip := extractClientIP(r, deps.Config.TrustProxy)
			saved, err := deps.Telemetry.Ingest(r.Context(), rep, ip)
			if errors.Is(err, telemetry.ErrRateLimited) {
				writeError(w, http.StatusTooManyRequests, err.Error())
				return
			}
			if err != nil {
				writeError(w, http.StatusInternalServerError, "保存诊断日志失败")
				return
			}
			recordUsage(r, "diagnostic_upload", "android", rep.AppVersion, strings.TrimSpace(rep.DeviceHash))
			liveHub.Publish("diagnostic", "收到客户端诊断上报", fmt.Sprintf("%s · %s (%s)", saved.Category, saved.ErrorType, rep.AppVersion), "warn")
			liveHub.BroadcastFrame("data_invalidate", map[string]any{"scopes": []string{"crashes", "dashboard"}})
			if deps.Alerts != nil && (saved.Severity == "fatal" || saved.Severity == "error") {
				deps.Alerts.NotifyAsync("crash", "客户端上报异常诊断日志", fmt.Sprintf("版本：%s | 机型：%s %s\n分类：%s | 错误：%s\n结论：%s", rep.AppVersion, rep.DeviceBrand, rep.DeviceModel, saved.Category, saved.ErrorType, saved.DiagnosisSummary))
			}
			writeJSON(w, http.StatusAccepted, map[string]any{
				"status":           "accepted",
				"reportId":         saved.ID,
				"fingerprint":      saved.Fingerprint,
				"category":         saved.Category,
				"severity":         saved.Severity,
				"diagnosisSummary": saved.DiagnosisSummary,
				"suggestedFix":     saved.SuggestedFix,
			})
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
			if deps.Alerts != nil {
				deps.Alerts.NotifyAsync("login_fail", "管理后台触发暴力登录限流", fmt.Sprintf("来源地址：%s | 尝试账号：%s", ip, strings.TrimSpace(body.Username)))
			}
			writeError(w, http.StatusTooManyRequests, "登录尝试过于频繁，请稍后再试")
			return
		}
		if errors.Is(err, auth.ErrInvalidCredentials) {
			if deps.Alerts != nil {
				deps.Alerts.NotifyAsync("login_fail", "管理后台出现错误密码尝试", fmt.Sprintf("来源地址：%s | 尝试账号：%s", ip, strings.TrimSpace(body.Username)))
			}
			writeError(w, http.StatusUnauthorized, "用户名或密码错误")
			return
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, "登录服务异常")
			return
		}

		secureCookie := r.TLS != nil || (deps.Config.TrustProxy && strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https"))
		http.SetCookie(w, &http.Cookie{
			Name:     auth.SessionCookieName,
			Value:    token,
			Path:     "/",
			HttpOnly: true,
			Secure:   secureCookie,
			SameSite: http.SameSiteLaxMode,
			MaxAge:   86400,
		})
		liveHub.Publish("admin", "管理员登录控制台", fmt.Sprintf("%s · %s", strings.TrimSpace(body.Username), ip), "info")
		writeJSON(w, http.StatusOK, map[string]any{"username": strings.TrimSpace(body.Username)})
	})

	requireAdmin := deps.Auth.MiddlewareWithIP(func(r *http.Request) string {
		return extractClientIP(r, deps.Config.TrustProxy)
	})

	mux.Handle("POST /api/v1/admin/logout", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if cookie, err := r.Cookie(auth.SessionCookieName); err == nil {
			deps.Auth.RevokeSession(cookie.Value)
		}
		user := auth.AdminUserFromContext(r.Context())
		_ = deps.Auth.RecordAudit(r.Context(), user, "admin.logout", user, map[string]any{}, extractClientIP(r, deps.Config.TrustProxy))
		secureCookie := r.TLS != nil || (deps.Config.TrustProxy && strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https"))
		http.SetCookie(w, &http.Cookie{
			Name:     auth.SessionCookieName,
			Value:    "",
			Path:     "/",
			HttpOnly: true,
			Secure:   secureCookie,
			SameSite: http.SameSiteLaxMode,
			MaxAge:   -1,
		})
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})))

	mux.Handle("GET /api/v1/admin/me", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"username": auth.AdminUserFromContext(r.Context())})
	})))

	mux.Handle("GET /api/v1/admin/sessions", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user := auth.AdminUserFromContext(r.Context())
		info, err := deps.Auth.SessionInfo(r.Context(), user)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "查询会话状态失败")
			return
		}
		curID := ""
		if c, err := r.Cookie(auth.SessionCookieName); err == nil {
			curID = auth.SessionID(c.Value)
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"username":         info.Username,
			"tokenVersion":     info.TokenVersion,
			"activeCount":      info.ActiveCount,
			"sessions":         info.Sessions,
			"currentSessionId": curID,
		})
	})))

	// Live online devices center (merges Android foreground presence, Web active visitors & WebSocket signaling peers)
	mux.Handle("GET /api/v1/admin/devices/online", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var peers []signaling.LivePeerSnapshot
		if deps.Signaling != nil {
			peers = deps.Signaling.ListLivePeers()
		}
		var geoFn func(string) analytics.GeoInfo
		if deps.Analytics != nil {
			geoFn = deps.Analytics.LookupGeo
		}
		devices, summary := presenceHub.Snapshot(peers, geoFn)
		writeJSON(w, http.StatusOK, map[string]any{
			"summary":    summary,
			"devices":    devices,
			"serverTime": time.Now().UTC().Format(time.RFC3339),
		})
	})))

	mux.Handle("POST /api/v1/admin/devices/{deviceId}/command", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		deviceID := strings.TrimSpace(r.PathValue("deviceId"))
		var body struct {
			Type    string `json:"type"`
			Message string `json:"message"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4*1024)).Decode(&body); err != nil {
			writeError(w, http.StatusBadRequest, "指令参数无效")
			return
		}
		cmdType := strings.TrimSpace(body.Type)
		if deviceID == "" || (cmdType != "request_diag" && cmdType != "toast_notice") {
			writeError(w, http.StatusBadRequest, "不支持的远程指令类型或设备标识无效")
			return
		}
		liveCmd := DeviceCommand{
			ID:       "live_" + strconv.FormatInt(time.Now().UnixNano(), 36),
			Type:     cmdType,
			Message:  clipRunes(body.Message, 160),
			IssuedAt: time.Now().UTC().Format(time.RFC3339),
		}
		deliveredLive := false
		if deps.Signaling != nil && deps.Signaling.SendSystemEventToDevice(deviceID, "REMOTE_COMMAND", liveCmd) {
			deliveredLive = true
		}
		if publicPush.SendToDevice(deviceID, "remote_command", liveCmd) {
			deliveredLive = true
		}
		cmd := liveCmd
		if !deliveredLive {
			var ok bool
			cmd, ok = presenceHub.QueueCommand(deviceID, cmdType, body.Message)
			if !ok {
				writeError(w, http.StatusBadRequest, "不支持的远程指令类型或设备标识无效")
				return
			}
		}
		user := auth.AdminUserFromContext(r.Context())
		_ = deps.Auth.RecordAudit(r.Context(), user, "device.command", deviceID, body, extractClientIP(r, deps.Config.TrustProxy))
		cmdLabel := "远程提醒"
		if cmd.Type == "request_diag" {
			cmdLabel = "远程拉取诊断日志"
		}
		liveHub.Publish("admin", "已下发设备指令", fmt.Sprintf("%s -> %s", cmdLabel, deviceID), "info")
		statusStr := "queued"
		if deliveredLive {
			statusStr = "delivered"
		}
		writeJSON(w, http.StatusOK, map[string]any{"status": statusStr, "deliveredLive": deliveredLive, "command": cmd})
	})))

	if deps.Signaling != nil {
		mux.Handle("DELETE /api/v1/admin/signaling/peers/{peerId}", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			peerID := strings.TrimSpace(r.PathValue("peerId"))
			if peerID == "" || !deps.Signaling.DisconnectPeer(peerID) {
				writeError(w, http.StatusNotFound, "该信令连接不存在或已离线")
				return
			}
			user := auth.AdminUserFromContext(r.Context())
			_ = deps.Auth.RecordAudit(r.Context(), user, "signal.peer.disconnect", peerID, map[string]any{}, extractClientIP(r, deps.Config.TrustProxy))
			liveHub.Publish("admin", "强制断开信令设备", "节点 "+peerID, "warn")
			writeJSON(w, http.StatusOK, map[string]string{"status": "disconnected"})
		})))
	}

	mux.Handle("POST /api/v1/admin/sessions/revoke-others", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user := auth.AdminUserFromContext(r.Context())
		curTok := ""
		if c, err := r.Cookie(auth.SessionCookieName); err == nil {
			curTok = c.Value
		}
		ip := extractClientIP(r, deps.Config.TrustProxy)
		freshToken, nextVer, err := deps.Auth.RevokeOtherSessions(r.Context(), user, curTok, ip)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "吊销其他设备会话失败")
			return
		}
		secureCookie := r.TLS != nil || (deps.Config.TrustProxy && strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https"))
		http.SetCookie(w, &http.Cookie{
			Name:     auth.SessionCookieName,
			Value:    freshToken,
			Path:     "/",
			HttpOnly: true,
			Secure:   secureCookie,
			SameSite: http.SameSiteLaxMode,
			MaxAge:   86400,
		})
		liveHub.Publish("admin", "已下线其他管理员会话", fmt.Sprintf("凭证版本升至 v%d · %s", nextVer, ip), "warn")
		writeJSON(w, http.StatusOK, map[string]any{"status": "ok", "tokenVersion": nextVer})
	})))

	// Real-time Server-Sent Events (SSE) & JSON snapshot for Live Activity Stream (pure RAM, 0 disk bytes)
	mux.Handle("GET /api/v1/admin/events/recent", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"events": liveHub.Recent()})
	})))

	mux.Handle("GET /api/v1/admin/events/stream", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		flusher, ok := w.(http.Flusher)
		if !ok {
			writeError(w, http.StatusInternalServerError, "当前连接不支持实时流")
			return
		}
		// Omit HTTP/2-illegal hop-by-hop Connection header so Nginx HTTP/2 streams SSE cleanly
		w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache, no-transform")
		w.Header().Set("X-Accel-Buffering", "no")

		snapshot, ch, unsub := liveHub.SubscribeFrames()
		defer unsub()

		if b, err := json.Marshal(map[string]any{"events": snapshot}); err == nil {
			_, _ = fmt.Fprintf(w, "event: snapshot\ndata: %s\n\n", b)
			flusher.Flush()
		}

		// Push initial live online devices snapshot immediately on SSE open (0 extra round-trips)
		initDevs, initSum := snapshotPresence()
		if pb, err := json.Marshal(map[string]any{
			"summary":    initSum,
			"devices":    initDevs,
			"serverTime": time.Now().UTC().Format(time.RFC3339),
		}); err == nil {
			_, _ = fmt.Fprintf(w, "event: presence_sync\ndata: %s\n\n", pb)
			flusher.Flush()
		}

		keepalive := time.NewTicker(20 * time.Second)
		defer keepalive.Stop()

		for {
			select {
			case <-r.Context().Done():
				return
			case frame := <-ch:
				_, _ = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", frame.Event, frame.Data)
				flusher.Flush()
			case <-keepalive.C:
				_, _ = fmt.Fprint(w, ": keepalive\n\n")
				flusher.Flush()
			}
		}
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
			// Return 400 (not 401) because the admin session itself is valid; only currentPassword validation failed.
			writeError(w, http.StatusBadRequest, "当前密码不正确")
			return
		}
		if errors.Is(err, auth.ErrInvalidUsername) || errors.Is(err, auth.ErrWeakPassword) || errors.Is(err, auth.ErrPasswordTooLong) || errors.Is(err, auth.ErrUsernameTaken) {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, "修改账号或密码失败")
			return
		}

		secureCookie := r.TLS != nil || (deps.Config.TrustProxy && strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https"))
		http.SetCookie(w, &http.Cookie{
			Name:     auth.SessionCookieName,
			Value:    freshToken,
			Path:     "/",
			HttpOnly: true,
			Secure:   secureCookie,
			SameSite: http.SameSiteLaxMode,
			MaxAge:   86400,
		})
		liveHub.Publish("admin", "更新管理员登录凭据", finalUser, "warn")
		writeJSON(w, http.StatusOK, map[string]any{"username": finalUser, "status": "updated"})
	})))

	// Admin Dashboard (with Go runtime health, storage breakdown, diagnostics & visitor summary)
	mux.Handle("GET /api/v1/admin/dashboard", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var sigStats signaling.SignalStats
		var livePeers []signaling.LivePeerSnapshot
		if deps.Signaling != nil {
			sigStats = deps.Signaling.Stats()
			livePeers = deps.Signaling.ListLivePeers()
		}
		if livePeers == nil {
			livePeers = []signaling.LivePeerSnapshot{}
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
		var diagSummary telemetry.DiagnosticsSummary
		if deps.Telemetry != nil {
			crashCount = deps.Telemetry.CountCrashes(r.Context())
			diagSummary = deps.Telemetry.Summary(r.Context())
		}
		var analyticsSum analytics.Summary
		if deps.Analytics != nil {
			analyticsSum = deps.Analytics.Summary(r.Context())
		}
		var activeAnnouncements int64
		if deps.Announcements != nil {
			activeAnnouncements = deps.Announcements.CountActive(r.Context())
		}

		var mem runtime.MemStats
		runtime.ReadMemStats(&mem)
		dataDir := deps.Config.DataDir
		diskReleases := dirSizeBytes(filepath.Join(dataDir, "releases"))
		diskResources := dirSizeBytes(filepath.Join(dataDir, "resources"))
		diskDb := fileSizeBytes(filepath.Join(dataDir, "liuxia.db")) +
			fileSizeBytes(filepath.Join(dataDir, "liuxia.db-wal")) +
			fileSizeBytes(filepath.Join(dataDir, "liuxia.db-shm"))

		var geoFn func(string) analytics.GeoInfo
		if deps.Analytics != nil {
			geoFn = deps.Analytics.LookupGeo
		}
		onlineDevices, onlineSummary := presenceHub.Snapshot(livePeers, geoFn)

		var openFeedbackCount int64
		if deps.Feedback != nil {
			openFeedbackCount = deps.Feedback.CountOpen(r.Context())
		}
		blockedIpCount := 0
		if deps.Blocklist != nil {
			blockedIpCount = deps.Blocklist.CountActive()
		}

		writeJSON(w, http.StatusOK, map[string]any{
			"signaling":           sigStats,
			"livePeers":           livePeers,
			"onlineDevices":       onlineDevices,
			"onlineSummary":       onlineSummary,
			"relay":               relayStats,
			"totalDownloads":      totalDownloads,
			"crashCount":          crashCount,
			"diagnostics":         diagSummary,
			"analytics":           analyticsSum,
			"activeAnnouncements": activeAnnouncements,
			"openFeedbackCount":   openFeedbackCount,
			"blockedIpCount":      blockedIpCount,
			"runtimeHistory":      sampler.snapshot(),
			"system": map[string]any{
				"uptimeSec":          int64(time.Since(startedAt).Seconds()),
				"goroutines":         runtime.NumGoroutine(),
				"heapAllocBytes":     mem.HeapAlloc,
				"diskReleasesBytes":  diskReleases,
				"diskResourcesBytes": diskResources,
				"diskDbBytes":        diskDb,
				"goVersion":          runtime.Version(),
			},
			"serverTime": time.Now().UTC().Format(time.RFC3339),
		})
	})))

	// Admin Deep System Health Checkup (read-only live checks, zero disk writes)
	mux.Handle("GET /api/v1/admin/health-checkup", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		type checkItem struct {
			Key       string `json:"key"`
			Title     string `json:"title"`
			Status    string `json:"status"`
			Detail    string `json:"detail"`
			ActionTab string `json:"actionTab"`
		}
		checks := make([]checkItem, 0, 6)
		score := 100

		// 1. Zero-disk user file check
		var storedUserBytes int64
		relayEnabled := true
		var globalCap int64
		if deps.Relay != nil {
			st := deps.Relay.Stats()
			storedUserBytes = st.StoredUserBytes
			relayEnabled = st.RelayEnabled
			globalCap = st.GlobalMaxBytesPerSec
		}
		if storedUserBytes == 0 {
			checks = append(checks, checkItem{
				Key:       "zero_disk",
				Title:     "用户文件零落盘保障",
				Status:    "ok",
				Detail:    "服务端用户传输暂存空间严格为 0 字节，所有直连与流式转发均不写入磁盘",
				ActionTab: "dashboard",
			})
		} else {
			score -= 30
			checks = append(checks, checkItem{
				Key:       "zero_disk",
				Title:     "用户文件零落盘保障",
				Status:    "error",
				Detail:    fmt.Sprintf("检测到非零用户暂存占用：%d 字节，请立即排查", storedUserBytes),
				ActionTab: "dashboard",
			})
		}

		// 2. SQLite database quick_check
		dbStatus := "ok"
		dbDetail := "核心数据库完整性校验通过，读写响应正常"
		if deps.DB != nil {
			var qc string
			if err := deps.DB.SQL().QueryRowContext(r.Context(), `PRAGMA quick_check;`).Scan(&qc); err != nil || strings.ToLower(strings.TrimSpace(qc)) != "ok" {
				dbStatus = "error"
				dbDetail = fmt.Sprintf("数据库完整性检查异常：%v %s", err, qc)
				score -= 25
			}
		}
		checks = append(checks, checkItem{
			Key:       "db_integrity",
			Title:     "数据库完整性与响应",
			Status:    dbStatus,
			Detail:    dbDetail,
			ActionTab: "dashboard",
		})

		// 3. Dual-ABI release coverage & on-disk file check
		arm64OK := false
		arm32OK := false
		latestVer := ""
		if deps.Releases != nil {
			if rel64, err := deps.Releases.LatestPublic(r.Context(), "arm64-v8a"); err == nil {
				latestVer = rel64.VersionName
				if fi, statErr := os.Stat(deps.Releases.FileAbsPath(rel64)); statErr == nil && fi.Size() == rel64.FileSize {
					arm64OK = true
				}
			}
			if rel32, err := deps.Releases.LatestPublic(r.Context(), "armeabi-v7a"); err == nil {
				if latestVer == "" {
					latestVer = rel32.VersionName
				}
				if fi, statErr := os.Stat(deps.Releases.FileAbsPath(rel32)); statErr == nil && fi.Size() == rel32.FileSize {
					arm32OK = true
				}
			}
		}
		switch {
		case arm64OK && arm32OK:
			checks = append(checks, checkItem{
				Key:       "dual_abi_releases",
				Title:     "双架构安卓安装包完整度",
				Status:    "ok",
				Detail:    fmt.Sprintf("最新正式版 %s 的 64 位与 32 位安装包均在磁盘就绪且体积校验一致", latestVer),
				ActionTab: "releases",
			})
		case arm64OK || arm32OK:
			score -= 10
			checks = append(checks, checkItem{
				Key:       "dual_abi_releases",
				Title:     "双架构安卓安装包完整度",
				Status:    "warn",
				Detail:    fmt.Sprintf("仅检测到单架构发布包（版本 %s），建议补齐双架构以兼容旧机型", latestVer),
				ActionTab: "releases",
			})
		default:
			score -= 15
			checks = append(checks, checkItem{
				Key:       "dual_abi_releases",
				Title:     "双架构安卓安装包完整度",
				Status:    "warn",
				Detail:    "尚未发布正式版安装包或磁盘文件缺失，官网下载入口暂无可用版本",
				ActionTab: "releases",
			})
		}

		// 4. Relay bandwidth guard
		if !relayEnabled {
			checks = append(checks, checkItem{
				Key:       "relay_guard",
				Title:     "跨网中继流量保护",
				Status:    "ok",
				Detail:    "已开启全服硬阻断模式，服务器零文件转发流量消耗",
				ActionTab: "dashboard",
			})
		} else {
			checks = append(checks, checkItem{
				Key:       "relay_guard",
				Title:     "跨网中继流量保护",
				Status:    "ok",
				Detail:    fmt.Sprintf("已启用流控保护，全局转发上限 %.1f 兆/秒，同网默认优先零流量直连", float64(globalCap)/(1024*1024)),
				ActionTab: "dashboard",
			})
		}

		// 5. Client diagnostics & fatal crash check
		var openCount, fatalCount int64
		if deps.Telemetry != nil {
			ds := deps.Telemetry.Summary(r.Context())
			openCount = ds.OpenCount
			fatalCount = ds.FatalCount
		}
		if openCount == 0 {
			checks = append(checks, checkItem{
				Key:       "diagnostics_health",
				Title:     "客户端异常与闪退巡检",
				Status:    "ok",
				Detail:    "当前无待处理诊断工单，客户端线上运行平稳",
				ActionTab: "crashes",
			})
		} else {
			if fatalCount > 0 {
				score -= 15
			} else {
				score -= 8
			}
			checks = append(checks, checkItem{
				Key:       "diagnostics_health",
				Title:     "客户端异常与闪退巡检",
				Status:    "warn",
				Detail:    fmt.Sprintf("存在 %d 条待处理诊断工单（其中致命闪退 %d 条），建议及时排查或下发云控降级", openCount, fatalCount),
				ActionTab: "crashes",
			})
		}

		// 6. Runtime memory & goroutine stability
		var mem runtime.MemStats
		runtime.ReadMemStats(&mem)
		heapMB := float64(mem.HeapAlloc) / (1024 * 1024)
		goroutines := runtime.NumGoroutine()
		rtStatus := "ok"
		if heapMB > 512 || goroutines > 2000 {
			rtStatus = "warn"
			score -= 10
		}
		checks = append(checks, checkItem{
			Key:       "runtime_memory",
			Title:     "服务端进程与内存健康",
			Status:    rtStatus,
			Detail:    fmt.Sprintf("当前堆内存占用 %.1f 兆字节，活跃协程 %d 个，已稳定运行 %d 秒", heapMB, goroutines, int64(time.Since(startedAt).Seconds())),
			ActionTab: "dashboard",
		})

		if score < 0 {
			score = 0
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"score":           score,
			"storedUserBytes": storedUserBytes,
			"checks":          checks,
			"checkedAt":       time.Now().UTC().Format(time.RFC3339),
		})
	})))

	// Admin Visitor & Geo-IP Analytics
	if deps.Analytics != nil {
		mux.Handle("GET /api/v1/admin/analytics", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			days, _ := strconv.Atoi(r.URL.Query().Get("days"))
			province := strings.TrimSpace(r.URL.Query().Get("province"))
			ov, err := deps.Analytics.GetOverviewWithFilter(r.Context(), days, province)
			if err != nil {
				writeError(w, http.StatusInternalServerError, "查询用户与地域统计失败")
				return
			}
			writeJSON(w, http.StatusOK, ov)
		})))

		mux.Handle("GET /api/v1/admin/analytics/visitor", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			vh := strings.TrimSpace(r.URL.Query().Get("visitorHash"))
			ip := strings.TrimSpace(r.URL.Query().Get("ip"))
			limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
			visits, err := deps.Analytics.GetVisitorTrajectory(r.Context(), vh, ip, limit)
			if err != nil {
				writeError(w, http.StatusInternalServerError, "查询访客历史轨迹失败")
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"visits": visits})
		})))

		mux.Handle("POST /api/v1/admin/analytics/visits/batch-delete", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var body struct {
				IDs []int64 `json:"ids"`
			}
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32*1024)).Decode(&body); err != nil {
				writeError(w, http.StatusBadRequest, "批量删除参数格式无效")
				return
			}
			if len(body.IDs) == 0 {
				writeError(w, http.StatusBadRequest, "请至少勾选一条记录")
				return
			}
			deleted, err := deps.Analytics.BatchDeleteVisits(r.Context(), body.IDs)
			if err != nil {
				writeError(w, http.StatusInternalServerError, "批量删除访问记录失败")
				return
			}
			user := auth.AdminUserFromContext(r.Context())
			_ = deps.Auth.RecordAudit(r.Context(), user, "analytics.visit.batch_delete", fmt.Sprintf("%d条", deleted), map[string]any{"deleted": deleted}, extractClientIP(r, deps.Config.TrustProxy))
			liveHub.Publish("admin", "批量清理访客记录", fmt.Sprintf("共删除 %d 条访问记录", deleted), "info")
			writeJSON(w, http.StatusOK, map[string]any{"status": "ok", "deleted": deleted})
		})))

		mux.Handle("DELETE /api/v1/admin/analytics/visits/{id}", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
			if err != nil || id <= 0 {
				writeError(w, http.StatusBadRequest, "访问记录 ID 无效")
				return
			}
			if err := deps.Analytics.DeleteVisit(r.Context(), id); err != nil {
				if errors.Is(err, analytics.ErrNotFound) {
					writeError(w, http.StatusNotFound, "访问记录不存在")
					return
				}
				writeError(w, http.StatusInternalServerError, "删除访问记录失败")
				return
			}
			user := auth.AdminUserFromContext(r.Context())
			_ = deps.Auth.RecordAudit(r.Context(), user, "analytics.visit.delete", fmt.Sprintf("%d", id), map[string]any{}, extractClientIP(r, deps.Config.TrustProxy))
			liveHub.Publish("admin", "删除单条访客记录", fmt.Sprintf("记录 #%d", id), "info")
			writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
		})))

		mux.Handle("POST /api/v1/admin/analytics/clear", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var opts analytics.ClearOptions
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8*1024)).Decode(&opts); err != nil {
				writeError(w, http.StatusBadRequest, "清理参数格式无效")
				return
			}
			deleted, err := deps.Analytics.ClearVisits(r.Context(), opts)
			if errors.Is(err, analytics.ErrInvalidClearMode) {
				writeError(w, http.StatusBadRequest, "清理条件无效，请检查天数或 IP 地址")
				return
			}
			if err != nil {
				writeError(w, http.StatusInternalServerError, "清理访问记录失败")
				return
			}
			user := auth.AdminUserFromContext(r.Context())
			target := strings.TrimSpace(opts.Mode)
			if target == "" {
				target = "all"
			}
			if target == "ip" && strings.TrimSpace(opts.IP) != "" {
				target = "ip:" + strings.TrimSpace(opts.IP)
			}
			_ = deps.Auth.RecordAudit(r.Context(), user, "analytics.clear", target, map[string]any{
				"mode":          opts.Mode,
				"olderThanDays": opts.OlderThanDays,
				"ip":            strings.TrimSpace(opts.IP),
				"clearGeoCache": opts.ClearGeoCache,
				"deleted":       deleted,
			}, extractClientIP(r, deps.Config.TrustProxy))
			liveHub.Publish("admin", "清理访客统计记录", fmt.Sprintf("清理 %d 条", deleted), "warn")
			writeJSON(w, http.StatusOK, map[string]any{"status": "ok", "deleted": deleted})
		})))
	}

	// Admin Announcements CRUD
	if deps.Announcements != nil {
		mux.Handle("GET /api/v1/admin/announcements", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			list, err := deps.Announcements.List(r.Context(), false)
			if err != nil {
				writeError(w, http.StatusInternalServerError, "读取公告列表失败")
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"announcements": list})
		})))

		mux.Handle("POST /api/v1/admin/announcements", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var in announcements.Announcement
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16*1024)).Decode(&in); err != nil {
				writeError(w, http.StatusBadRequest, "公告格式无效")
				return
			}
			created, err := deps.Announcements.Create(r.Context(), in)
			if err != nil {
				writeError(w, http.StatusBadRequest, err.Error())
				return
			}
			user := auth.AdminUserFromContext(r.Context())
			_ = deps.Auth.RecordAudit(r.Context(), user, "announcement.create", created.Title, created, extractClientIP(r, deps.Config.TrustProxy))
			pushed := broadcastAnnouncementsSync(r.Context())
			liveHub.Publish("admin", "发布全局公告", fmt.Sprintf("%s（实时推送 %d 端）", created.Title, pushed), "success")
			w.Header().Set("X-Liuxia-Pushed-Clients", strconv.Itoa(pushed))
			writeJSON(w, http.StatusCreated, created)
		})))

		mux.Handle("PUT /api/v1/admin/announcements/{id}", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
			if err != nil {
				writeError(w, http.StatusBadRequest, "公告 ID 无效")
				return
			}
			var in announcements.Announcement
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16*1024)).Decode(&in); err != nil {
				writeError(w, http.StatusBadRequest, "公告格式无效")
				return
			}
			updated, err := deps.Announcements.Update(r.Context(), id, in)
			if errors.Is(err, announcements.ErrNotFound) {
				writeError(w, http.StatusNotFound, "公告不存在")
				return
			}
			if err != nil {
				writeError(w, http.StatusBadRequest, err.Error())
				return
			}
			user := auth.AdminUserFromContext(r.Context())
			_ = deps.Auth.RecordAudit(r.Context(), user, "announcement.update", updated.Title, updated, extractClientIP(r, deps.Config.TrustProxy))
			pushed := broadcastAnnouncementsSync(r.Context())
			liveHub.Publish("admin", "更新全局公告", fmt.Sprintf("%s（实时同步 %d 端）", updated.Title, pushed), "info")
			w.Header().Set("X-Liuxia-Pushed-Clients", strconv.Itoa(pushed))
			writeJSON(w, http.StatusOK, updated)
		})))

		mux.Handle("DELETE /api/v1/admin/announcements/{id}", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
			if err != nil {
				writeError(w, http.StatusBadRequest, "公告 ID 无效")
				return
			}
			if err := deps.Announcements.Delete(r.Context(), id); err != nil {
				if errors.Is(err, announcements.ErrNotFound) {
					writeError(w, http.StatusNotFound, "公告不存在")
					return
				}
				writeError(w, http.StatusInternalServerError, "删除公告失败")
				return
			}
			user := auth.AdminUserFromContext(r.Context())
			_ = deps.Auth.RecordAudit(r.Context(), user, "announcement.delete", fmt.Sprintf("%d", id), map[string]any{}, extractClientIP(r, deps.Config.TrustProxy))
			pushed := broadcastAnnouncementsSync(r.Context())
			liveHub.Publish("admin", "删除全局公告", fmt.Sprintf("公告 #%d（已同步撤回 %d 端）", id, pushed), "info")
			w.Header().Set("X-Liuxia-Pushed-Clients", strconv.Itoa(pushed))
			writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
		})))
	}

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
		var raw struct {
			RelayEnabled          *bool  `json:"relayEnabled"`
			MaxConcurrentSessions *int   `json:"maxConcurrentSessions"`
			MaxBytesPerSec        *int64 `json:"maxBytesPerSec"`
			GlobalMaxBytesPerSec  *int64 `json:"globalMaxBytesPerSec"`
			IdleTimeoutSec        *int   `json:"idleTimeoutSec"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8*1024)).Decode(&raw); err != nil {
			writeError(w, http.StatusBadRequest, "转发配置格式无效")
			return
		}
		in, _ := deps.DB.GetRelaySettings()
		if raw.RelayEnabled != nil {
			in.RelayEnabled = *raw.RelayEnabled
		}
		if raw.MaxConcurrentSessions != nil {
			in.MaxConcurrentSessions = *raw.MaxConcurrentSessions
		}
		if raw.MaxBytesPerSec != nil {
			in.MaxBytesPerSec = *raw.MaxBytesPerSec
		}
		if raw.GlobalMaxBytesPerSec != nil {
			in.GlobalMaxBytesPerSec = *raw.GlobalMaxBytesPerSec
		}
		if raw.IdleTimeoutSec != nil {
			in.IdleTimeoutSec = *raw.IdleTimeoutSec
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
		liveHub.Publish("admin", "调整跨网流控策略", "配置已实时生效", "info")
		writeJSON(w, http.StatusOK, updated)
	})))

	if deps.Relay != nil {
		mux.Handle("DELETE /api/v1/admin/relay/sessions/{id}", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			sid := strings.TrimSpace(r.PathValue("id"))
			if sid == "" || !deps.Relay.DisconnectSession(sid) {
				writeError(w, http.StatusNotFound, "转发会话不存在或已结束")
				return
			}
			user := auth.AdminUserFromContext(r.Context())
			_ = deps.Auth.RecordAudit(r.Context(), user, "relay.session.disconnect", sid, map[string]any{}, extractClientIP(r, deps.Config.TrustProxy))
			liveHub.Publish("relay", "已强制断开中继会话", sid, "warn")
			writeJSON(w, http.StatusOK, map[string]string{"status": "disconnected"})
		})))
	}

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
			broadcastReleaseSync(r.Context())
			liveHub.Publish("admin", "发布新版安装包", fmt.Sprintf("v%s (%s)", created.VersionName, created.ABI), "success")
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
			broadcastReleaseSync(r.Context())
			liveHub.Publish("admin", "调整版本灰度策略", fmt.Sprintf("版本 #%d", id), "info")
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
			broadcastReleaseSync(r.Context())
			liveHub.Publish("admin", "删除历史安装包", fmt.Sprintf("版本 #%d", id), "info")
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
			liveHub.Publish("admin", "更新离线资源包", pack.Name, "success")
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
			liveHub.Publish("admin", "切换资源包状态", pack.Name, "info")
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
			liveHub.Publish("admin", "删除离线资源包", key, "info")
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
			liveHub.Publish("admin", "新增机型云控规则", created.RuleName, "success")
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
			if errors.Is(err, cloudcfg.ErrNotFound) {
				writeError(w, http.StatusNotFound, "规则不存在")
				return
			}
			if err != nil {
				writeError(w, http.StatusBadRequest, err.Error())
				return
			}
			user := auth.AdminUserFromContext(r.Context())
			_ = deps.Auth.RecordAudit(r.Context(), user, "cloudcfg.update", updated.RuleName, updated, extractClientIP(r, deps.Config.TrustProxy))
			liveHub.Publish("admin", "更新机型云控规则", updated.RuleName, "info")
			writeJSON(w, http.StatusOK, updated)
		})))

		mux.Handle("DELETE /api/v1/admin/cloud-configs/{id}", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
			if err != nil {
				writeError(w, http.StatusBadRequest, "规则 ID 无效")
				return
			}
			if err := deps.CloudCfg.Delete(r.Context(), id); err != nil {
				if errors.Is(err, cloudcfg.ErrNotFound) {
					writeError(w, http.StatusNotFound, "规则不存在")
					return
				}
				writeError(w, http.StatusInternalServerError, "删除规则失败")
				return
			}
			user := auth.AdminUserFromContext(r.Context())
			_ = deps.Auth.RecordAudit(r.Context(), user, "cloudcfg.delete", fmt.Sprintf("%d", id), map[string]any{}, extractClientIP(r, deps.Config.TrustProxy))
			liveHub.Publish("admin", "删除机型云控规则", fmt.Sprintf("规则 #%d", id), "info")
			writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
		})))
	}

	// Admin Smart Diagnostics, Issue Clustering, Instant Log Parser & Audit Logs
	if deps.Telemetry != nil {
		mux.Handle("GET /api/v1/admin/crashes", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			q := r.URL.Query()
			limit, _ := strconv.Atoi(q.Get("limit"))
			list, err := deps.Telemetry.ListFiltered(r.Context(), telemetry.ListFilter{
				Severity:    q.Get("severity"),
				Status:      q.Get("status"),
				Category:    q.Get("category"),
				Fingerprint: q.Get("fingerprint"),
				Query:       q.Get("q"),
				Limit:       limit,
			})
			if err != nil {
				writeError(w, http.StatusInternalServerError, "查询诊断记录失败")
				return
			}
			groups, _ := deps.Telemetry.ListIssueGroups(r.Context(), 50)
			summary := deps.Telemetry.Summary(r.Context())
			writeJSON(w, http.StatusOK, map[string]any{
				"crashes": list,
				"groups":  groups,
				"summary": summary,
			})
		})))

		mux.Handle("POST /api/v1/admin/crashes/analyze", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var body struct {
				Module     string `json:"module"`
				ErrorType  string `json:"errorType"`
				StackTrace string `json:"stackTrace"`
				UserNote   string `json:"userNote"`
			}
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128*1024)).Decode(&body); err != nil {
				writeError(w, http.StatusBadRequest, "日志内容格式无效")
				return
			}
			if strings.TrimSpace(body.StackTrace) == "" && strings.TrimSpace(body.UserNote) == "" {
				writeError(w, http.StatusBadRequest, "请粘贴异常堆栈或运行日志")
				return
			}
			parsed := telemetry.AnalyzeDiagnostic(body.Module, body.ErrorType, body.StackTrace, body.UserNote)
			writeJSON(w, http.StatusOK, parsed)
		})))

		mux.Handle("POST /api/v1/admin/crashes/batch-status", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var body struct {
				IDs       []int64 `json:"ids"`
				Status    string  `json:"status"`
				AdminNote string  `json:"adminNote"`
			}
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32*1024)).Decode(&body); err != nil {
				writeError(w, http.StatusBadRequest, "批量处置参数格式无效")
				return
			}
			if len(body.IDs) == 0 {
				writeError(w, http.StatusBadRequest, "请先勾选需要处置的诊断记录")
				return
			}
			affected, err := deps.Telemetry.BatchUpdateStatus(r.Context(), body.IDs, body.Status, body.AdminNote)
			if err != nil {
				writeError(w, http.StatusBadRequest, err.Error())
				return
			}
			user := auth.AdminUserFromContext(r.Context())
			_ = deps.Auth.RecordAudit(r.Context(), user, "crash.batch_update", body.Status, map[string]any{"affected": affected, "status": body.Status}, extractClientIP(r, deps.Config.TrustProxy))
			liveHub.Publish("admin", "批量处置客户端异常", fmt.Sprintf("更新 %d 条记录为 %s", affected, body.Status), "success")
			writeJSON(w, http.StatusOK, map[string]any{"status": "updated", "affected": affected})
		})))

		mux.Handle("PUT /api/v1/admin/crashes/{id}", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
			if err != nil {
				writeError(w, http.StatusBadRequest, "记录 ID 无效")
				return
			}
			var body struct {
				Status    string `json:"status"`
				AdminNote string `json:"adminNote"`
			}
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8*1024)).Decode(&body); err != nil {
				writeError(w, http.StatusBadRequest, "参数无效")
				return
			}
			if err := deps.Telemetry.UpdateStatus(r.Context(), id, body.Status, body.AdminNote); err != nil {
				if errors.Is(err, telemetry.ErrNotFound) {
					writeError(w, http.StatusNotFound, "诊断记录不存在")
					return
				}
				writeError(w, http.StatusBadRequest, err.Error())
				return
			}
			user := auth.AdminUserFromContext(r.Context())
			_ = deps.Auth.RecordAudit(r.Context(), user, "crash.status.update", fmt.Sprintf("%d", id), body, extractClientIP(r, deps.Config.TrustProxy))
			liveHub.Publish("admin", "更新异常工单状态", fmt.Sprintf("记录 #%d", id), "info")
			writeJSON(w, http.StatusOK, map[string]string{"status": "updated"})
		})))

		mux.Handle("PUT /api/v1/admin/crashes/groups/{fp}", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			fp := r.PathValue("fp")
			var body struct {
				Status    string `json:"status"`
				AdminNote string `json:"adminNote"`
			}
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8*1024)).Decode(&body); err != nil {
				writeError(w, http.StatusBadRequest, "参数无效")
				return
			}
			affected, err := deps.Telemetry.UpdateGroupStatus(r.Context(), fp, body.Status, body.AdminNote)
			if err != nil {
				writeError(w, http.StatusBadRequest, err.Error())
				return
			}
			user := auth.AdminUserFromContext(r.Context())
			_ = deps.Auth.RecordAudit(r.Context(), user, "crash.group.update", fp, map[string]any{"status": body.Status, "affected": affected}, extractClientIP(r, deps.Config.TrustProxy))
			liveHub.Publish("admin", "批量处置聚合问题组", fmt.Sprintf("共 %d 条记录", affected), "success")
			writeJSON(w, http.StatusOK, map[string]any{"status": "updated", "affected": affected})
		})))

		mux.Handle("DELETE /api/v1/admin/crashes/{id}", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
			if err != nil {
				writeError(w, http.StatusBadRequest, "记录 ID 无效")
				return
			}
			if err := deps.Telemetry.DeleteCrash(r.Context(), id); err != nil {
				if errors.Is(err, telemetry.ErrNotFound) {
					writeError(w, http.StatusNotFound, "诊断记录不存在")
					return
				}
				writeError(w, http.StatusInternalServerError, "删除诊断记录失败")
				return
			}
			user := auth.AdminUserFromContext(r.Context())
			_ = deps.Auth.RecordAudit(r.Context(), user, "crash.delete", fmt.Sprintf("%d", id), map[string]any{}, extractClientIP(r, deps.Config.TrustProxy))
			liveHub.Publish("admin", "删除客户端诊断记录", fmt.Sprintf("记录 #%d", id), "info")
			writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
		})))

		mux.Handle("POST /api/v1/admin/crashes/prune", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			deleted, err := deps.Telemetry.PruneResolved(r.Context())
			if err != nil {
				writeError(w, http.StatusInternalServerError, "清理已解决日志失败")
				return
			}
			user := auth.AdminUserFromContext(r.Context())
			_ = deps.Auth.RecordAudit(r.Context(), user, "crash.prune", "resolved", map[string]any{"deleted": deleted}, extractClientIP(r, deps.Config.TrustProxy))
			liveHub.Publish("admin", "清理已解决诊断记录", fmt.Sprintf("清理 %d 条", deleted), "info")
			writeJSON(w, http.StatusOK, map[string]any{"deleted": deleted})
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

	// Admin User Feedback Ticket Center
	if deps.Feedback != nil {
		mux.Handle("GET /api/v1/admin/feedback", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			status := r.URL.Query().Get("status")
			limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
			items, err := deps.Feedback.List(r.Context(), status, limit)
			if err != nil {
				writeError(w, http.StatusInternalServerError, "查询用户反馈失败")
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{
				"items":     items,
				"openCount": deps.Feedback.CountOpen(r.Context()),
			})
		})))

		mux.Handle("PATCH /api/v1/admin/feedback/{id}", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
			if err != nil {
				writeError(w, http.StatusBadRequest, "工单编号无效")
				return
			}
			var body struct {
				Status     string `json:"status"`
				AdminReply string `json:"adminReply"`
			}
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8*1024)).Decode(&body); err != nil {
				writeError(w, http.StatusBadRequest, "参数无效")
				return
			}
			updated, err := deps.Feedback.Update(r.Context(), id, body.Status, body.AdminReply)
			if errors.Is(err, feedback.ErrNotFound) {
				writeError(w, http.StatusNotFound, err.Error())
				return
			}
			if err != nil {
				writeError(w, http.StatusInternalServerError, "更新反馈工单失败")
				return
			}
			user := auth.AdminUserFromContext(r.Context())
			_ = deps.Auth.RecordAudit(r.Context(), user, "feedback.update", fmt.Sprintf("%d", id), body, extractClientIP(r, deps.Config.TrustProxy))
			liveHub.Publish("feedback", "已处理用户反馈", fmt.Sprintf("#%d -> %s", id, updated.Status), "success")
			writeJSON(w, http.StatusOK, updated)
		})))

		mux.Handle("DELETE /api/v1/admin/feedback/{id}", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
			if err != nil {
				writeError(w, http.StatusBadRequest, "工单编号无效")
				return
			}
			if err := deps.Feedback.Delete(r.Context(), id); errors.Is(err, feedback.ErrNotFound) {
				writeError(w, http.StatusNotFound, err.Error())
				return
			} else if err != nil {
				writeError(w, http.StatusInternalServerError, "删除反馈失败")
				return
			}
			user := auth.AdminUserFromContext(r.Context())
			_ = deps.Auth.RecordAudit(r.Context(), user, "feedback.delete", fmt.Sprintf("%d", id), map[string]any{}, extractClientIP(r, deps.Config.TrustProxy))
			liveHub.Publish("feedback", "删除用户反馈", fmt.Sprintf("#%d", id), "info")
			writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
		})))
	}

	// Admin IP Blocklist Management
	if deps.Blocklist != nil {
		mux.Handle("GET /api/v1/admin/security/blocklist", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			items, err := deps.Blocklist.List(r.Context())
			if err != nil {
				writeError(w, http.StatusInternalServerError, "查询封禁列表失败")
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"items": items, "activeCount": deps.Blocklist.CountActive()})
		})))

		mux.Handle("POST /api/v1/admin/security/blocklist", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var body struct {
				IP       string `json:"ip"`
				Reason   string `json:"reason"`
				TTLHours int    `json:"ttlHours"`
			}
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4*1024)).Decode(&body); err != nil {
				writeError(w, http.StatusBadRequest, "请求格式无效")
				return
			}
			adminIP := extractClientIP(r, deps.Config.TrustProxy)
			normTarget, ok := security.NormalizeIP(body.IP)
			if !ok {
				writeError(w, http.StatusBadRequest, security.ErrInvalidIP.Error())
				return
			}
			if normAdmin, okA := security.NormalizeIP(adminIP); okA && normAdmin == normTarget {
				writeError(w, http.StatusBadRequest, "为防止误锁后台，不允许封禁您当前正在使用的网络地址")
				return
			}
			added, err := deps.Blocklist.Add(r.Context(), normTarget, body.Reason, body.TTLHours)
			if err != nil {
				writeError(w, http.StatusBadRequest, err.Error())
				return
			}
			user := auth.AdminUserFromContext(r.Context())
			_ = deps.Auth.RecordAudit(r.Context(), user, "security.blocklist.add", added.IP, body, adminIP)
			liveHub.Publish("admin", "新增地址封禁规则", fmt.Sprintf("%s · %s", added.IP, added.Reason), "warn")
			writeJSON(w, http.StatusCreated, added)
		})))

		mux.Handle("DELETE /api/v1/admin/security/blocklist/{id}", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
			if err != nil {
				writeError(w, http.StatusBadRequest, "封禁记录编号无效")
				return
			}
			removedIP, err := deps.Blocklist.Remove(r.Context(), id)
			if errors.Is(err, security.ErrNotFound) {
				writeError(w, http.StatusNotFound, err.Error())
				return
			}
			if err != nil {
				writeError(w, http.StatusInternalServerError, "解除封禁失败")
				return
			}
			user := auth.AdminUserFromContext(r.Context())
			_ = deps.Auth.RecordAudit(r.Context(), user, "security.blocklist.remove", removedIP, map[string]any{}, extractClientIP(r, deps.Config.TrustProxy))
			liveHub.Publish("admin", "已解除地址封禁", removedIP, "success")
			writeJSON(w, http.StatusOK, map[string]string{"status": "deleted", "ip": removedIP})
		})))
	}

	// Admin Webhook Alerts
	if deps.Alerts != nil {
		mux.Handle("GET /api/v1/admin/alerts/config", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			cfg, err := deps.Alerts.GetConfig(r.Context())
			if err != nil {
				writeError(w, http.StatusInternalServerError, "读取告警配置失败")
				return
			}
			writeJSON(w, http.StatusOK, cfg)
		})))

		mux.Handle("PUT /api/v1/admin/alerts/config", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var body alerts.Config
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8*1024)).Decode(&body); err != nil {
				writeError(w, http.StatusBadRequest, "告警配置格式无效")
				return
			}
			updated, err := deps.Alerts.UpdateConfig(r.Context(), body)
			if err != nil {
				writeError(w, http.StatusBadRequest, err.Error())
				return
			}
			user := auth.AdminUserFromContext(r.Context())
			_ = deps.Auth.RecordAudit(r.Context(), user, "alerts.config.update", updated.Provider, map[string]any{"enabled": updated.Enabled}, extractClientIP(r, deps.Config.TrustProxy))
			liveHub.Publish("admin", "更新实时告警通道配置", updated.Provider, "success")
			writeJSON(w, http.StatusOK, updated)
		})))

		mux.Handle("POST /api/v1/admin/alerts/test", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if err := deps.Alerts.SendTest(r.Context()); err != nil {
				writeError(w, http.StatusBadRequest, "测试推送失败："+err.Error())
				return
			}
			liveHub.Publish("admin", "告警测试通知发送成功", "远端通道响应正常", "success")
			writeJSON(w, http.StatusOK, map[string]string{"status": "sent"})
		})))

		mux.Handle("GET /api/v1/admin/alerts/history", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
			items, err := deps.Alerts.ListHistory(r.Context(), limit)
			if err != nil {
				writeError(w, http.StatusInternalServerError, "查询告警记录失败")
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"items": items})
		})))
	}

	// Admin Data Retention & Sanitized Operational Backup (zero server temp files, zero password hashes)
	if deps.DB != nil {
		mux.Handle("GET /api/v1/admin/maintenance/retention", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			cfg, err := deps.DB.GetRetentionSettings()
			if err != nil {
				writeError(w, http.StatusInternalServerError, "读取数据保留策略失败")
				return
			}
			writeJSON(w, http.StatusOK, cfg)
		})))

		mux.Handle("PUT /api/v1/admin/maintenance/retention", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var body store.RetentionSettings
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4*1024)).Decode(&body); err != nil {
				writeError(w, http.StatusBadRequest, "保留策略格式无效")
				return
			}
			updated, err := deps.DB.UpdateRetentionSettings(body)
			if err != nil {
				writeError(w, http.StatusInternalServerError, "保存保留策略失败")
				return
			}
			user := auth.AdminUserFromContext(r.Context())
			_ = deps.Auth.RecordAudit(r.Context(), user, "maintenance.retention.update", "retention", updated, extractClientIP(r, deps.Config.TrustProxy))
			liveHub.Publish("admin", "更新日志自动清理策略", fmt.Sprintf("访客保留 %d 天", updated.UsageDays), "info")
			writeJSON(w, http.StatusOK, updated)
		})))

		mux.Handle("POST /api/v1/admin/maintenance/prune", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			res, err := deps.DB.PruneOldData(r.Context())
			if err != nil {
				writeError(w, http.StatusInternalServerError, "执行过期日志清理失败")
				return
			}
			user := auth.AdminUserFromContext(r.Context())
			_ = deps.Auth.RecordAudit(r.Context(), user, "maintenance.prune", "all", res, extractClientIP(r, deps.Config.TrustProxy))
			total := res.UsageDeleted + res.AuditDeleted + res.CrashDeleted + res.AlertDeleted
			liveHub.Publish("admin", "完成过期运维数据清理", fmt.Sprintf("共释放 %d 条过期记录", total), "success")
			writeJSON(w, http.StatusOK, res)
		})))

		mux.Handle("GET /api/v1/admin/maintenance/backup", requireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			payload := map[string]any{
				"service":         "liuxia-server",
				"exportedAt":      time.Now().UTC().Format(time.RFC3339),
				"storedUserBytes": 0,
				"note":            "脱敏运营配置快照（不含管理员密码哈希、不含任何用户文件）",
			}
			if rs, err := deps.DB.GetRelaySettings(); err == nil {
				payload["relaySettings"] = rs
			}
			if ret, err := deps.DB.GetRetentionSettings(); err == nil {
				payload["retentionSettings"] = ret
			}
			if deps.Announcements != nil {
				if list, err := deps.Announcements.List(r.Context(), false); err == nil {
					payload["announcements"] = list
				}
			}
			if deps.CloudCfg != nil {
				if list, err := deps.CloudCfg.List(r.Context()); err == nil {
					payload["cloudConfigs"] = list
				}
			}
			if deps.Blocklist != nil {
				if list, err := deps.Blocklist.List(r.Context()); err == nil {
					payload["ipBlocklist"] = list
				}
			}
			if deps.Feedback != nil {
				if list, err := deps.Feedback.List(r.Context(), "all", 300); err == nil {
					payload["userFeedback"] = list
				}
			}
			if deps.Releases != nil {
				if list, err := deps.Releases.List(r.Context(), false); err == nil {
					payload["releasesMeta"] = list
				}
			}
			if deps.Analytics != nil {
				payload["analyticsSummary"] = deps.Analytics.Summary(r.Context())
			}
			filename := fmt.Sprintf("liuxia-ops-backup-%s.json", time.Now().In(time.FixedZone("CST", 8*3600)).Format("20060102-1504"))
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, filename))
			w.Header().Set("Cache-Control", "no-store")
			enc := json.NewEncoder(w)
			enc.SetIndent("", "  ")
			_ = enc.Encode(payload)
		})))
	}

	if deps.Config.WebDir != "" {
		mux.Handle("/", spaFileServer(deps.Config.WebDir))
	}

	// Enforce IP blocklist on public API, signaling & APK download routes while never locking out /api/v1/admin/* or /api/v1/health
	var root http.Handler = mux
	if deps.Blocklist != nil {
		prev := root
		root = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			p := r.URL.Path
			if !strings.HasPrefix(p, "/api/v1/admin/") && p != "/api/v1/health" && (strings.HasPrefix(p, "/api/") || strings.HasPrefix(p, "/dl/")) {
				ip := extractClientIP(r, deps.Config.TrustProxy)
				if deps.Blocklist.IsBlocked(ip) {
					writeError(w, http.StatusForbidden, "当前网络地址已被站点管理员限制访问")
					return
				}
			}
			prev.ServeHTTP(w, r)
		})
	}

	return securityHeaders(csrfSameOriginGuard(root))
}

func isInitialDownloadRequest(r *http.Request) bool {
	if r.Method != http.MethodGet {
		return false
	}
	rng := strings.TrimSpace(r.Header.Get("Range"))
	return rng == "" || strings.HasPrefix(strings.ToLower(rng), "bytes=0-")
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
	if isInitialDownloadRequest(r) && !analytics.IsAutomatedClient(r.UserAgent()) {
		svc.IncrementDownload(r.Context(), rel.ID)
	}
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
		cleanURLPath := path.Clean("/" + r.URL.Path)
		rel := strings.TrimPrefix(cleanURLPath, "/")
		candidate := filepath.Join(cleanDir, filepath.FromSlash(rel))
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
			if strings.HasPrefix(cleanURLPath, "/assets/") {
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			}
			fs.ServeHTTP(w, r)
			return
		}
		indexPath := filepath.Join(cleanDir, "index.html")
		if _, err := os.Stat(indexPath); err == nil {
			w.Header().Set("Cache-Control", "no-cache")
			http.ServeFile(w, r, indexPath)
			return
		}
		http.NotFound(w, r)
	})
}

type simpleIPRateLimiter struct {
	limit  int
	window time.Duration
	mu     sync.Mutex
	counts map[string]struct {
		n       int
		resetAt time.Time
	}
}

func newSimpleIPRateLimiter(limit int, window time.Duration) *simpleIPRateLimiter {
	return &simpleIPRateLimiter{
		limit:  limit,
		window: window,
		counts: make(map[string]struct {
			n       int
			resetAt time.Time
		}),
	}
}

func (l *simpleIPRateLimiter) allow(ip string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	if len(l.counts) > 1024 {
		for k, v := range l.counts {
			if now.After(v.resetAt) {
				delete(l.counts, k)
			}
		}
	}
	entry := l.counts[ip]
	if now.After(entry.resetAt) {
		entry.n = 1
		entry.resetAt = now.Add(l.window)
		l.counts[ip] = entry
		return true
	}
	if entry.n >= l.limit {
		return false
	}
	entry.n++
	l.counts[ip] = entry
	return true
}

func dirSizeBytes(root string) int64 {
	if strings.TrimSpace(root) == "" {
		return 0
	}
	var total int64
	_ = filepath.WalkDir(root, func(_ string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if info, e := d.Info(); e == nil {
			total += info.Size()
		}
		return nil
	})
	return total
}

func fileSizeBytes(path string) int64 {
	if strings.TrimSpace(path) == "" {
		return 0
	}
	if info, err := os.Stat(path); err == nil {
		return info.Size()
	}
	return 0
}
