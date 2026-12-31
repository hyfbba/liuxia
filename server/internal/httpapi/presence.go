package httpapi

import (
	"crypto/sha256"
	"encoding/hex"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/liuxia/server/internal/analytics"
	"github.com/liuxia/server/internal/signaling"
)

const (
	presenceDefaultTTL = 40 * time.Second
	presenceMaxDevices = 2048
	commandDefaultTTL  = 5 * time.Minute
)

// DeviceCommand is an ephemeral in-memory command delivered to an online device on its next heartbeat.
type DeviceCommand struct {
	ID       string `json:"id"`
	Type     string `json:"type"` // request_diag | toast_notice
	Message  string `json:"message,omitempty"`
	IssuedAt string `json:"issuedAt"`
}

type queuedCommand struct {
	cmd       DeviceCommand
	expiresAt time.Time
}

// PresenceInput is submitted by Android apps or Web clients while active in foreground.
// Held strictly in RAM — zero bytes written to disk.
type PresenceInput struct {
	DeviceID     string `json:"deviceId"`
	Status       string `json:"status"` // online | offline
	DeviceName   string `json:"deviceName"`
	ClientType   string `json:"clientType"` // android | desktop | mobile
	Brand        string `json:"brand"`
	Model        string `json:"model"`
	OSName       string `json:"osName"`
	OSVersion    string `json:"osVersion"`
	AndroidSDK   int    `json:"androidSdk"`
	AppVersion   string `json:"appVersion"`
	VersionCode  int    `json:"versionCode"`
	ABI          string `json:"abi"`
	ScreenRes    string `json:"screenRes"`
	HardwareSpec string `json:"hardwareSpec"`
	NetworkType  string `json:"networkType"`
	BatteryLevel *int   `json:"batteryLevel"`
	IsCharging   bool   `json:"isCharging"`
	CurrentView  string `json:"currentView"`
}

// OnlineDevice is a unified live snapshot of an online Android app, web visitor, or signaling peer.
type OnlineDevice struct {
	DeviceID       string `json:"deviceId"`
	DeviceName     string `json:"deviceName"`
	ClientType     string `json:"clientType"`
	Brand          string `json:"brand,omitempty"`
	Model          string `json:"model,omitempty"`
	OSName         string `json:"osName,omitempty"`
	BrowserName    string `json:"browserName,omitempty"`
	AppVersion     string `json:"appVersion,omitempty"`
	VersionCode    int    `json:"versionCode,omitempty"`
	ABI            string `json:"abi,omitempty"`
	ScreenRes      string `json:"screenRes,omitempty"`
	HardwareSpec   string `json:"hardwareSpec,omitempty"`
	NetworkType    string `json:"networkType,omitempty"`
	BatteryLevel   int    `json:"batteryLevel"` // -1 when unavailable
	IsCharging     bool   `json:"isCharging"`
	CurrentView    string `json:"currentView"`
	IP             string `json:"ip"`
	Province       string `json:"province"`
	City           string `json:"city,omitempty"`
	ISP            string `json:"isp,omitempty"`
	SignalOnline   bool   `json:"signalOnline"`
	Paired         bool   `json:"paired"`
	PairedWithName string `json:"pairedWithName,omitempty"`
	PeerID         string `json:"peerId,omitempty"`
	LanRoomTag     string `json:"lanRoomTag,omitempty"`
	FirstSeenAt    string `json:"firstSeenAt"`
	LastSeenAt     string `json:"lastSeenAt"`
	OnlineSec      int64  `json:"onlineSec"`
	Source         string `json:"source"` // presence | signal | both
}

type OnlineSummary struct {
	TotalOnline   int `json:"totalOnline"`
	AndroidOnline int `json:"androidOnline"`
	DesktopOnline int `json:"desktopOnline"`
	MobileOnline  int `json:"mobileOnline"`
	SignalOnline  int `json:"signalOnline"`
	PairedCount   int `json:"pairedCount"`
}

type presenceEntry struct {
	device    OnlineDevice
	firstSeen time.Time
	lastSeen  time.Time
}

// OnlinePresenceHub tracks live active clients in memory with TTL expiration (0 disk usage).
type OnlinePresenceHub struct {
	mu       sync.RWMutex
	ttl      time.Duration
	entries  map[string]*presenceEntry
	commands map[string][]queuedCommand
	cmdSeq   int64
}

func NewOnlinePresenceHub(ttl time.Duration) *OnlinePresenceHub {
	if ttl <= 0 {
		ttl = presenceDefaultTTL
	}
	return &OnlinePresenceHub{
		ttl:      ttl,
		entries:  make(map[string]*presenceEntry),
		commands: make(map[string][]queuedCommand),
	}
}

// QueueCommand enqueues an ephemeral in-memory command for a currently tracked device.
func (h *OnlinePresenceHub) QueueCommand(deviceID, cmdType, message string) (DeviceCommand, bool) {
	id := clipRunes(deviceID, 64)
	if id == "" {
		return DeviceCommand{}, false
	}
	switch cmdType {
	case "request_diag", "toast_notice":
	default:
		return DeviceCommand{}, false
	}
	now := time.Now().UTC()
	h.mu.Lock()
	defer h.mu.Unlock()
	h.cmdSeq++
	cmd := DeviceCommand{
		ID:       "cmd_" + itoa(int(h.cmdSeq)),
		Type:     cmdType,
		Message:  clipRunes(message, 160),
		IssuedAt: now.Format(time.RFC3339),
	}
	list := h.commands[id]
	if len(list) >= 8 {
		list = list[len(list)-7:]
	}
	h.commands[id] = append(list, queuedCommand{cmd: cmd, expiresAt: now.Add(commandDefaultTTL)})
	return cmd, true
}

// PopCommands returns and removes all unexpired commands queued for deviceID.
func (h *OnlinePresenceHub) PopCommands(deviceID string) []DeviceCommand {
	id := clipRunes(deviceID, 64)
	if id == "" {
		return nil
	}
	now := time.Now().UTC()
	h.mu.Lock()
	defer h.mu.Unlock()
	queued := h.commands[id]
	if len(queued) == 0 {
		return nil
	}
	delete(h.commands, id)
	out := make([]DeviceCommand, 0, len(queued))
	for _, q := range queued {
		if now.Before(q.expiresAt) {
			out = append(out, q.cmd)
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func clipRunes(s string, max int) string {
	s = strings.TrimSpace(s)
	r := []rune(s)
	if len(r) > max {
		return string(r[:max])
	}
	return s
}

func normalizePresenceID(rawID, ip, ua string) string {
	id := clipRunes(rawID, 64)
	if id != "" {
		return id
	}
	sum := sha256.Sum256([]byte(strings.TrimSpace(ip) + "|" + strings.TrimSpace(ua)))
	return "anon_" + hex.EncodeToString(sum[:8])
}

// Upsert records an online presence heartbeat and returns (device, changedForLiveStream).
func (h *OnlinePresenceHub) Upsert(in PresenceInput, ip, userAgent string, geo analytics.GeoInfo) (OnlineDevice, bool) {
	now := time.Now().UTC()
	devID := normalizePresenceID(in.DeviceID, ip, userAgent)

	clientType := strings.ToLower(strings.TrimSpace(in.ClientType))
	switch clientType {
	case "android", "mobile", "desktop":
	default:
		uaLower := strings.ToLower(userAgent)
		if strings.Contains(uaLower, "android") || strings.Contains(uaLower, "iphone") || strings.Contains(uaLower, "mobile") {
			clientType = "mobile"
		} else {
			clientType = "desktop"
		}
	}

	parsedOS, parsedBrowser, parsedModel := analytics.ParseUserAgentSummary(userAgent)
	osName := clipRunes(in.OSName, 48)
	if osName == "" {
		if clientType == "android" && in.OSVersion != "" {
			if in.AndroidSDK > 0 {
				osName = "Android " + clipRunes(in.OSVersion, 16) + "（SDK " + itoa(in.AndroidSDK) + "）"
			} else {
				osName = "Android " + clipRunes(in.OSVersion, 16)
			}
		} else if clientType == "android" && in.AndroidSDK > 0 {
			osName = "安卓系统（SDK " + itoa(in.AndroidSDK) + "）"
		} else {
			osName = parsedOS
		}
	}

	brand := clipRunes(in.Brand, 32)
	model := clipRunes(in.Model, 48)
	if model == "" {
		model = parsedModel
	}
	browserName := parsedBrowser
	if clientType == "android" {
		browserName = "流匣安卓客户端"
	}

	deviceName := clipRunes(in.DeviceName, 48)
	if deviceName == "" {
		switch {
		case brand != "" && model != "" && !strings.Contains(strings.ToLower(model), strings.ToLower(brand)):
			deviceName = brand + " " + model
		case model != "":
			deviceName = model
		case brand != "":
			deviceName = brand
		case browserName != "" && osName != "":
			deviceName = browserName + " · " + osName
		default:
			deviceName = "在线终端"
		}
	}

	battery := -1
	if in.BatteryLevel != nil && *in.BatteryLevel >= 0 && *in.BatteryLevel <= 100 {
		battery = *in.BatteryLevel
	}

	currentView := clipRunes(in.CurrentView, 48)
	if currentView == "" {
		if clientType == "android" {
			currentView = "流匣客户端"
		} else {
			currentView = "官网首页"
		}
	}

	h.mu.Lock()
	defer h.mu.Unlock()
	h.pruneLocked(now)

	prev, exists := h.entries[devID]
	firstSeen := now
	changed := !exists
	if exists {
		firstSeen = prev.firstSeen
		if prev.device.CurrentView != currentView ||
			prev.device.DeviceName != deviceName ||
			(in.BatteryLevel != nil && prev.device.BatteryLevel != battery) ||
			(in.BatteryLevel != nil && prev.device.IsCharging != in.IsCharging) ||
			(strings.TrimSpace(in.NetworkType) != "" && prev.device.NetworkType != clipRunes(in.NetworkType, 24)) {
			changed = true
		}
		if brand == "" {
			brand = prev.device.Brand
		}
		if strings.TrimSpace(in.Model) == "" && prev.device.Model != "" {
			model = prev.device.Model
		}
		if strings.TrimSpace(in.OSName) == "" && strings.TrimSpace(in.OSVersion) == "" && in.AndroidSDK == 0 && prev.device.OSName != "" {
			osName = prev.device.OSName
		}
		if strings.TrimSpace(in.AppVersion) == "" {
			in.AppVersion = prev.device.AppVersion
		}
		if in.VersionCode == 0 {
			in.VersionCode = prev.device.VersionCode
		}
		if strings.TrimSpace(in.ABI) == "" {
			in.ABI = prev.device.ABI
		}
		if strings.TrimSpace(in.ScreenRes) == "" {
			in.ScreenRes = prev.device.ScreenRes
		}
		if strings.TrimSpace(in.HardwareSpec) == "" {
			in.HardwareSpec = prev.device.HardwareSpec
		}
		if strings.TrimSpace(in.NetworkType) == "" {
			in.NetworkType = prev.device.NetworkType
		}
		if in.BatteryLevel == nil {
			battery = prev.device.BatteryLevel
			in.IsCharging = prev.device.IsCharging
		}
	} else if len(h.entries) >= presenceMaxDevices {
		// Evict oldest entry to bound RAM strictly
		var oldestKey string
		var oldestAt time.Time
		for k, e := range h.entries {
			if oldestKey == "" || e.lastSeen.Before(oldestAt) {
				oldestKey = k
				oldestAt = e.lastSeen
			}
		}
		if oldestKey != "" {
			delete(h.entries, oldestKey)
		}
	}

	dev := OnlineDevice{
		DeviceID:     devID,
		DeviceName:   deviceName,
		ClientType:   clientType,
		Brand:        brand,
		Model:        model,
		OSName:       osName,
		BrowserName:  browserName,
		AppVersion:   clipRunes(in.AppVersion, 24),
		VersionCode:  in.VersionCode,
		ABI:          clipRunes(in.ABI, 24),
		ScreenRes:    clipRunes(in.ScreenRes, 32),
		HardwareSpec: clipRunes(in.HardwareSpec, 48),
		NetworkType:  clipRunes(in.NetworkType, 24),
		BatteryLevel: battery,
		IsCharging:   in.IsCharging,
		CurrentView:  currentView,
		IP:           strings.TrimSpace(ip),
		Province:     geo.Province,
		City:         geo.City,
		ISP:          geo.ISP,
		FirstSeenAt:  firstSeen.Format(time.RFC3339),
		LastSeenAt:   now.Format(time.RFC3339),
		OnlineSec:    int64(now.Sub(firstSeen).Seconds()),
		Source:       "presence",
	}
	h.entries[devID] = &presenceEntry{
		device:    dev,
		firstSeen: firstSeen,
		lastSeen:  now,
	}
	return dev, changed
}

// MarkOffline removes a device immediately when it backgrounds or closes its tab.
func (h *OnlinePresenceHub) MarkOffline(rawID, ip, userAgent string) (OnlineDevice, bool) {
	devID := normalizePresenceID(rawID, ip, userAgent)
	h.mu.Lock()
	defer h.mu.Unlock()
	entry, ok := h.entries[devID]
	if !ok {
		return OnlineDevice{}, false
	}
	delete(h.entries, devID)
	return entry.device, true
}

// MarkOfflineByID removes a device directly by its device ID when its live WS or SSE connection drops.
func (h *OnlinePresenceHub) MarkOfflineByID(rawID string) (OnlineDevice, bool) {
	devID := clipRunes(rawID, 64)
	if devID == "" {
		return OnlineDevice{}, false
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	entry, ok := h.entries[devID]
	if !ok {
		return OnlineDevice{}, false
	}
	delete(h.entries, devID)
	delete(h.commands, devID)
	return entry.device, true
}

// RemoveByMatcher evicts all tracked online presence entries whose IP satisfies match.
func (h *OnlinePresenceHub) RemoveByMatcher(match func(ip string) bool) []OnlineDevice {
	if h == nil || match == nil {
		return nil
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	var removed []OnlineDevice
	for id, entry := range h.entries {
		if entry.device.IP != "" && match(entry.device.IP) {
			removed = append(removed, entry.device)
			delete(h.entries, id)
			delete(h.commands, id)
		}
	}
	return removed
}

// TouchDevice refreshes lastSeen for a device with an active live WS/SSE connection.
func (h *OnlinePresenceHub) TouchDevice(rawID string) {
	devID := clipRunes(rawID, 64)
	if devID == "" {
		return
	}
	h.mu.Lock()
	if entry, ok := h.entries[devID]; ok {
		entry.lastSeen = time.Now().UTC()
	}
	h.mu.Unlock()
}

// PruneExpired removes stale HTTP-only entries whose TTL elapsed while refreshing any entry that still
// holds an active WS/SSE stream, returning the list of removed devices so callers can notify Admin SSE.
func (h *OnlinePresenceHub) PruneExpired(isLive func(deviceID string) bool) []OnlineDevice {
	now := time.Now().UTC()
	h.mu.Lock()
	defer h.mu.Unlock()
	var expired []OnlineDevice
	for id, entry := range h.entries {
		if isLive != nil && isLive(id) {
			entry.lastSeen = now
			continue
		}
		if now.Sub(entry.lastSeen) > h.ttl {
			expired = append(expired, entry.device)
			delete(h.entries, id)
		}
	}
	return expired
}

// Snapshot merges active foreground presence devices with live WebSocket signaling peers.
func (h *OnlinePresenceHub) Snapshot(
	livePeers []signaling.LivePeerSnapshot,
	geoLookup func(string) analytics.GeoInfo,
) ([]OnlineDevice, OnlineSummary) {
	now := time.Now().UTC()
	h.mu.Lock()
	h.pruneLocked(now)
	merged := make(map[string]*OnlineDevice, len(h.entries)+len(livePeers))
	for id, entry := range h.entries {
		d := entry.device
		d.OnlineSec = maxInt64(0, int64(now.Sub(entry.firstSeen).Seconds()))
		d.LastSeenAt = entry.lastSeen.Format(time.RFC3339)
		if geoLookup != nil && d.IP != "" && (d.Province == "" || d.Province == "解析中") {
			g := geoLookup(d.IP)
			if g.Province != "" {
				d.Province = g.Province
				d.City = g.City
				d.ISP = g.ISP
				entry.device.Province = g.Province
				entry.device.City = g.City
				entry.device.ISP = g.ISP
			}
		}
		if d.Province == "" {
			d.Province = "解析中"
		}
		cp := d
		merged[id] = &cp
	}
	h.mu.Unlock()

	for _, peer := range livePeers {
		matchKey := ""
		if peer.VisitorID != "" && merged[peer.VisitorID] != nil {
			matchKey = peer.VisitorID
		} else if peer.ClientID != "" && merged[peer.ClientID] != nil {
			matchKey = peer.ClientID
		} else if peer.IP != "" {
			// Match same IP + clientType when signaling peer didn't pass visitorId
			for k, d := range merged {
				if !d.SignalOnline && d.IP == peer.IP && d.ClientType == peer.DeviceType {
					matchKey = k
					break
				}
			}
		}

		if matchKey != "" {
			d := merged[matchKey]
			d.SignalOnline = true
			d.Paired = peer.Paired
			d.PairedWithName = peer.PairedWithName
			d.PeerID = peer.PeerID
			d.LanRoomTag = peer.LanRoomTag
			d.Source = "both"
			if peer.Name != "" && (d.DeviceName == "" || d.DeviceName == "在线终端") {
				d.DeviceName = peer.Name
			}
			if peer.AppVersion != "" && d.AppVersion == "" {
				d.AppVersion = peer.AppVersion
			}
			if peer.DeviceModel != "" && d.Model == "" {
				d.Model = peer.DeviceModel
			}
			if peer.ConnectedSec > d.OnlineSec {
				d.OnlineSec = peer.ConnectedSec
			}
			continue
		}

		var geo analytics.GeoInfo
		if geoLookup != nil && peer.IP != "" {
			geo = geoLookup(peer.IP)
		}
		if geo.Province == "" {
			geo.Province = "解析中"
		}
		osName := peer.OSName
		browserName := ""
		model := peer.DeviceModel
		if peer.UserAgent != "" {
			pOS, pBr, pMod := analytics.ParseUserAgentSummary(peer.UserAgent)
			if osName == "" {
				osName = pOS
			}
			browserName = pBr
			if model == "" {
				model = pMod
			}
		}
		if peer.DeviceType == "android" {
			browserName = "流匣安卓客户端"
		}
		id := peer.VisitorID
		if id == "" {
			id = peer.ClientID
		}
		if id == "" {
			id = "peer_" + peer.PeerID
		}
		started := now.Add(-time.Duration(peer.ConnectedSec) * time.Second)
		view := "网页互传工作台"
		if peer.DeviceType == "android" {
			view = "局域网互传"
		}
		if peer.Paired {
			view = "正在配对互传"
		}
		merged["sig_"+peer.PeerID] = &OnlineDevice{
			DeviceID:       id,
			DeviceName:     peer.Name,
			ClientType:     peer.DeviceType,
			Model:          model,
			OSName:         osName,
			BrowserName:    browserName,
			AppVersion:     peer.AppVersion,
			BatteryLevel:   -1,
			CurrentView:    view,
			IP:             peer.IP,
			Province:       geo.Province,
			City:           geo.City,
			ISP:            geo.ISP,
			SignalOnline:   true,
			Paired:         peer.Paired,
			PairedWithName: peer.PairedWithName,
			PeerID:         peer.PeerID,
			LanRoomTag:     peer.LanRoomTag,
			FirstSeenAt:    started.Format(time.RFC3339),
			LastSeenAt:     now.Format(time.RFC3339),
			OnlineSec:      peer.ConnectedSec,
			Source:         "signal",
		}
	}

	out := make([]OnlineDevice, 0, len(merged))
	var sum OnlineSummary
	for _, d := range merged {
		out = append(out, *d)
		sum.TotalOnline++
		switch d.ClientType {
		case "android":
			sum.AndroidOnline++
		case "mobile":
			sum.MobileOnline++
		default:
			sum.DesktopOnline++
		}
		if d.SignalOnline {
			sum.SignalOnline++
		}
		if d.Paired {
			sum.PairedCount++
		}
	}

	sort.Slice(out, func(i, j int) bool {
		if out[i].Paired != out[j].Paired {
			return out[i].Paired
		}
		if (out[i].ClientType == "android") != (out[j].ClientType == "android") {
			return out[i].ClientType == "android"
		}
		if out[i].SignalOnline != out[j].SignalOnline {
			return out[i].SignalOnline
		}
		return out[i].LastSeenAt > out[j].LastSeenAt
	})

	return out, sum
}

func (h *OnlinePresenceHub) pruneLocked(now time.Time) {
	for id, entry := range h.entries {
		if now.Sub(entry.lastSeen) > h.ttl {
			delete(h.entries, id)
		}
	}
}

func maxInt64(a, b int64) int64 {
	if a > b {
		return a
	}
	return b
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	var buf [20]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		buf[i] = '-'
	}
	return string(buf[i:])
}
