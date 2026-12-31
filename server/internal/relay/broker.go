package relay

import (
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"

	"github.com/liuxia/server/internal/store"
)

const (
	// Strictly bounded memory buffer per direction: max 28 frames (~1.9 MB for 64 KB binary chunks),
	// while allowing encrypted FILE_OFFER JSON control frames up to 512 KB.
	channelFrameCapacity = 28
	maxRelayFrameBytes   = 512 * 1024
	pairWaitTimeout      = 30 * time.Second
)

type SessionValidator interface {
	ValidateSession(sessionID, token string) bool
}

type sessionDeviceLookup interface {
	SessionDeviceIDs(sessionID string) []string
}

type ActiveRelaySnapshot struct {
	SessionID      string `json:"sessionId"`
	DurationSec    int64  `json:"durationSec"`
	ForwardedBytes int64  `json:"forwardedBytes"`
}

type RelayStats struct {
	RelayEnabled          bool                  `json:"relayEnabled"`
	ActiveSessions        int                   `json:"activeSessions"`
	TotalForwardedBytes   int64                 `json:"totalForwardedBytes"`
	CurrentBytesPerSec    int64                 `json:"currentBytesPerSec"`
	StoredUserBytes       int64                 `json:"storedUserBytes"` // Structurally guaranteed 0
	MaxConcurrentSessions int                   `json:"maxConcurrentSessions"`
	MaxBytesPerSec        int64                 `json:"maxBytesPerSec"`
	GlobalMaxBytesPerSec  int64                 `json:"globalMaxBytesPerSec"`
	IdleTimeoutSec        int                   `json:"idleTimeoutSec"`
	Sessions              []ActiveRelaySnapshot `json:"sessions"`
}

type activeRelayPipe struct {
	sessionID      string
	ipA            string
	ipB            string
	deviceIDs      []string
	startedAt      time.Time
	bytes          atomic.Int64
	stop           func()
	stopWithReason func(string)
}

type wsFrame struct {
	msgType int
	data    []byte
}

type waitingSlot struct {
	conn      *websocket.Conn
	clientIP  string
	deviceIDs []string
	paired    chan *websocket.Conn
	connBRef  *atomic.Pointer[websocket.Conn]
	pipeRec   *activeRelayPipe
}

type Broker struct {
	validator         SessionValidator
	upgrader          websocket.Upgrader
	ipExtractor       func(*http.Request) string
	deviceIDExtractor func(*http.Request) []string

	settingsMu sync.RWMutex
	settings   store.RelaySettings

	mu            sync.Mutex
	waiting       map[string]*waitingSlot
	activeByID    map[string]*activeRelayPipe
	globalLimiter *byteLimiter

	activeSessions atomic.Int64
	totalBytes     atomic.Int64
	windowMu       sync.Mutex
	windowBytes    int64
	windowStart    time.Time
	lastRatePerSec int64
}

func NewBroker(db *store.DB, validator SessionValidator) *Broker {
	settings := store.RelaySettings{
		RelayEnabled:          true,
		MaxConcurrentSessions: 64,
		MaxBytesPerSec:        8 * 1024 * 1024,
		GlobalMaxBytesPerSec:  16 * 1024 * 1024,
		IdleTimeoutSec:        60,
	}
	if db != nil {
		if s, err := db.GetRelaySettings(); err == nil {
			settings = s
		}
	}
	return &Broker{
		validator: validator,
		upgrader: websocket.Upgrader{
			ReadBufferSize:  64 * 1024,
			WriteBufferSize: 64 * 1024,
			CheckOrigin: func(r *http.Request) bool {
				origin := strings.TrimSpace(r.Header.Get("Origin"))
				if origin == "" {
					return true
				}
				u, err := url.Parse(origin)
				if err != nil || u.Host == "" {
					return false
				}
				return strings.EqualFold(u.Host, r.Host)
			},
		},
		settings:      settings,
		waiting:       make(map[string]*waitingSlot),
		activeByID:    make(map[string]*activeRelayPipe),
		globalLimiter: newByteLimiter(settings.GlobalMaxBytesPerSec),
		windowStart:   time.Now(),
	}
}

func (b *Broker) ReloadSettings(s store.RelaySettings) {
	b.settingsMu.Lock()
	b.settings = s
	b.settingsMu.Unlock()
	if b.globalLimiter != nil && s.GlobalMaxBytesPerSec > 0 {
		b.globalLimiter.setRate(s.GlobalMaxBytesPerSec)
	}
	// If operator turned off server relay master kill-switch, immediately sever active pipes with explicit reason!
	if !s.RelayEnabled || s.MaxConcurrentSessions <= 0 {
		b.DisconnectAllWithReason("relay_disabled")
	}
}

func (b *Broker) DisconnectSession(sessionID string) bool {
	b.mu.Lock()
	pipe := b.activeByID[sessionID]
	b.mu.Unlock()
	if pipe == nil {
		return false
	}
	pipe.stopWithReason("admin_disconnected")
	return true
}

func (b *Broker) DisconnectAll() {
	b.DisconnectAllWithReason("admin_disconnected")
}

func (b *Broker) DisconnectAllWithReason(reason string) {
	b.mu.Lock()
	pipes := make([]*activeRelayPipe, 0, len(b.activeByID))
	for _, p := range b.activeByID {
		pipes = append(pipes, p)
	}
	waiting := make([]*waitingSlot, 0, len(b.waiting))
	for id, w := range b.waiting {
		waiting = append(waiting, w)
		delete(b.waiting, id)
	}
	b.mu.Unlock()
	for _, p := range pipes {
		p.stopWithReason(reason)
	}
	for _, w := range waiting {
		_ = w.conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.ClosePolicyViolation, reason), time.Now().Add(500*time.Millisecond))
		_ = w.conn.Close()
	}
}

func (b *Broker) SetIPExtractor(fn func(*http.Request) string) {
	b.mu.Lock()
	b.ipExtractor = fn
	b.mu.Unlock()
}

func (b *Broker) SetDeviceIDExtractor(fn func(*http.Request) []string) {
	b.mu.Lock()
	b.deviceIDExtractor = fn
	b.mu.Unlock()
}

func (b *Broker) extractDeviceIDs(r *http.Request, sessionID string) []string {
	seen := make(map[string]struct{}, 6)
	out := make([]string, 0, 6)
	add := func(raw string) {
		v := strings.TrimSpace(raw)
		if v == "" {
			return
		}
		if _, ok := seen[v]; !ok {
			seen[v] = struct{}{}
			out = append(out, v)
		}
	}
	b.mu.Lock()
	fn := b.deviceIDExtractor
	b.mu.Unlock()
	if fn != nil {
		for _, id := range fn(r) {
			add(id)
		}
	}
	if lookup, ok := b.validator.(sessionDeviceLookup); ok {
		for _, id := range lookup.SessionDeviceIDs(sessionID) {
			add(id)
		}
	}
	return out
}

func mergeDeviceIDs(base, extra []string) []string {
	seen := make(map[string]struct{}, len(base)+len(extra))
	out := make([]string, 0, len(base)+len(extra))
	for _, list := range [][]string{base, extra} {
		for _, raw := range list {
			v := strings.TrimSpace(raw)
			if v == "" {
				continue
			}
			if _, ok := seen[v]; !ok {
				seen[v] = struct{}{}
				out = append(out, v)
			}
		}
	}
	return out
}

func containsDeviceID(ids []string, target string) bool {
	for _, id := range ids {
		if id == target {
			return true
		}
	}
	return false
}

// DisconnectByDeviceID immediately severs active relay pipes and waiting slots belonging to deviceID.
func (b *Broker) DisconnectByDeviceID(deviceID string) int {
	id := strings.TrimSpace(deviceID)
	if b == nil || id == "" {
		return 0
	}
	b.mu.Lock()
	var pipes []*activeRelayPipe
	for _, p := range b.activeByID {
		if containsDeviceID(p.deviceIDs, id) {
			pipes = append(pipes, p)
		}
	}
	var waiting []*waitingSlot
	for sid, w := range b.waiting {
		if containsDeviceID(w.deviceIDs, id) {
			waiting = append(waiting, w)
			delete(b.waiting, sid)
		}
	}
	b.mu.Unlock()

	for _, p := range pipes {
		p.stopWithReason("device_blocked")
	}
	for _, w := range waiting {
		_ = w.conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.ClosePolicyViolation, "device_blocked"), time.Now().Add(500*time.Millisecond))
		_ = w.conn.Close()
	}
	return len(pipes) + len(waiting)
}

func (b *Broker) extractIP(r *http.Request) string {
	b.mu.Lock()
	fn := b.ipExtractor
	b.mu.Unlock()
	if fn != nil {
		if ip := strings.TrimSpace(fn(r)); ip != "" {
			return ip
		}
	}
	host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
	if err == nil && host != "" {
		return host
	}
	return strings.TrimSpace(r.RemoteAddr)
}

// DisconnectByMatcher immediately severs active relay pipes and waiting relay slots matching the IP predicate.
func (b *Broker) DisconnectByMatcher(match func(ip string) bool) int {
	if b == nil || match == nil {
		return 0
	}
	b.mu.Lock()
	var pipes []*activeRelayPipe
	for _, p := range b.activeByID {
		if match(p.ipA) || match(p.ipB) {
			pipes = append(pipes, p)
		}
	}
	var waiting []*waitingSlot
	for id, w := range b.waiting {
		if match(w.clientIP) {
			waiting = append(waiting, w)
			delete(b.waiting, id)
		}
	}
	b.mu.Unlock()

	for _, p := range pipes {
		p.stopWithReason("ip_blocked")
	}
	for _, w := range waiting {
		_ = w.conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.ClosePolicyViolation, "ip_blocked"), time.Now().Add(500*time.Millisecond))
		_ = w.conn.Close()
	}
	return len(pipes) + len(waiting)
}

func (b *Broker) Settings() store.RelaySettings {
	return b.getSettings()
}

func (b *Broker) getSettings() store.RelaySettings {
	b.settingsMu.RLock()
	defer b.settingsMu.RUnlock()
	return b.settings
}

func (b *Broker) ServeWS(w http.ResponseWriter, r *http.Request) {
	sessionID := r.PathValue("sessionId")
	token := r.URL.Query().Get("token")
	if b.validator == nil || !b.validator.ValidateSession(sessionID, token) {
		http.Error(w, `{"error":"无效或已过期的转发会话令牌"}`, http.StatusForbidden)
		return
	}

	// Atomically check relay kill-switch, duplicate active pipe, and capacity before upgrading.
	cfg := b.getSettings()
	if !cfg.RelayEnabled || cfg.MaxConcurrentSessions <= 0 {
		http.Error(w, `{"error":"服务器管理员已关闭跨网流量转发，当前仅支持局域网点对点直连"}`, http.StatusForbidden)
		return
	}
	b.mu.Lock()
	if _, alreadyActive := b.activeByID[sessionID]; alreadyActive {
		b.mu.Unlock()
		http.Error(w, `{"error":"该会话已有活跃的转发通道，禁止重复建立"}`, http.StatusConflict)
		return
	}
	_, joiningExisting := b.waiting[sessionID]
	if !joiningExisting && len(b.activeByID)+len(b.waiting) >= cfg.MaxConcurrentSessions {
		b.mu.Unlock()
		http.Error(w, `{"error":"当前流式转发并发已达上限，请稍后重试"}`, http.StatusServiceUnavailable)
		return
	}
	b.mu.Unlock()

	conn, err := b.upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	conn.SetReadLimit(maxRelayFrameBytes)
	clientIP := b.extractIP(r)
	clientDeviceIDs := b.extractDeviceIDs(r, sessionID)

	done := make(chan struct{})
	var closeOnce sync.Once
	var connBRef atomic.Pointer[websocket.Conn]
	stopWithReason := func(reason string) {
		closeOnce.Do(func() {
			close(done)
			if reason != "" {
				msg := websocket.FormatCloseMessage(websocket.ClosePolicyViolation, reason)
				_ = conn.WriteControl(websocket.CloseMessage, msg, time.Now().Add(500*time.Millisecond))
				if cb := connBRef.Load(); cb != nil {
					_ = cb.WriteControl(websocket.CloseMessage, msg, time.Now().Add(500*time.Millisecond))
				}
			}
			_ = conn.Close()
			if cb := connBRef.Load(); cb != nil {
				_ = cb.Close()
			}
		})
	}
	stop := func() { stopWithReason("") }
	pipeRec := &activeRelayPipe{
		sessionID:      sessionID,
		ipA:            clientIP,
		deviceIDs:      clientDeviceIDs,
		startedAt:      time.Now(),
		stop:           stop,
		stopWithReason: stopWithReason,
	}

	b.mu.Lock()
	cfg = b.getSettings()
	if !cfg.RelayEnabled || cfg.MaxConcurrentSessions <= 0 {
		b.mu.Unlock()
		_ = conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.ClosePolicyViolation, "relay_disabled"), time.Now().Add(time.Second))
		_ = conn.Close()
		return
	}
	if _, alreadyActive := b.activeByID[sessionID]; alreadyActive {
		b.mu.Unlock()
		_ = conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.ClosePolicyViolation, "duplicate_session"), time.Now().Add(time.Second))
		_ = conn.Close()
		return
	}
	slot, exists := b.waiting[sessionID]
	if exists {
		// Atomically transition waiting -> activeByID under the same mutex so DisconnectAll / 3rd peer cannot race.
		delete(b.waiting, sessionID)
		slot.connBRef.Store(conn)
		slot.pipeRec.ipB = clientIP
		slot.pipeRec.deviceIDs = mergeDeviceIDs(slot.pipeRec.deviceIDs, clientDeviceIDs)
		slot.pipeRec.startedAt = time.Now()
		b.activeByID[sessionID] = slot.pipeRec
		b.activeSessions.Store(int64(len(b.activeByID)))
		b.mu.Unlock()
		slot.paired <- conn
		// Second peer joins; the first goroutine orchestrates the full-duplex zero-disk pipe.
		return
	}

	if len(b.activeByID)+len(b.waiting) >= cfg.MaxConcurrentSessions {
		b.mu.Unlock()
		_ = conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseTryAgainLater, "busy"), time.Now().Add(time.Second))
		_ = conn.Close()
		return
	}

	slot = &waitingSlot{
		conn:      conn,
		clientIP:  clientIP,
		deviceIDs: clientDeviceIDs,
		paired:    make(chan *websocket.Conn, 1),
		connBRef:  &connBRef,
		pipeRec:   pipeRec,
	}
	b.waiting[sessionID] = slot
	b.mu.Unlock()

	var lastActivity atomic.Int64
	lastActivity.Store(time.Now().UnixNano())
	touch := func() {
		lastActivity.Store(time.Now().UnixNano())
	}

	chAB := make(chan wsFrame, channelFrameCapacity)
	aExited := make(chan struct{})

	readLoop := func(src *websocket.Conn, dstCh chan<- wsFrame) {
		defer close(dstCh)
		_ = src.SetReadDeadline(time.Time{})
		for {
			mt, data, err := src.ReadMessage()
			if err != nil {
				return
			}
			touch()
			select {
			case dstCh <- wsFrame{msgType: mt, data: data}:
			case <-done:
				return
			}
		}
	}

	// Start Reader A immediately so an early disconnect frees the waiting slot in <1ms without losing early frames.
	go func() {
		defer close(aExited)
		readLoop(conn, chAB)
	}()

	waitTimer := time.NewTimer(pairWaitTimeout)
	defer waitTimer.Stop()

	var peerB *websocket.Conn
	select {
	case peerB = <-slot.paired:
	case <-aExited:
		b.cleanupWaiting(sessionID, slot, stop)
		return
	case <-r.Context().Done():
		b.cleanupWaiting(sessionID, slot, stop)
		<-aExited
		return
	case <-waitTimer.C:
		b.cleanupWaiting(sessionID, slot, stop)
		<-aExited
		return
	}

	connBRef.Store(peerB)
	touch()
	b.pipeFullDuplex(sessionID, pipeRec, conn, peerB, chAB, aExited, done, stop, &lastActivity, readLoop)
}

func (b *Broker) cleanupWaiting(sessionID string, slot *waitingSlot, stop func()) {
	b.mu.Lock()
	if b.waiting[sessionID] == slot {
		delete(b.waiting, sessionID)
	}
	if b.activeByID[sessionID] == slot.pipeRec {
		delete(b.activeByID, sessionID)
		b.activeSessions.Store(int64(len(b.activeByID)))
	}
	b.mu.Unlock()
	select {
	case peerB := <-slot.paired:
		slot.connBRef.Store(peerB)
	default:
	}
	stop()
}

func (b *Broker) pipeFullDuplex(
	sessionID string,
	pipeRec *activeRelayPipe,
	connA, connB *websocket.Conn,
	chAB <-chan wsFrame,
	aExited <-chan struct{},
	done <-chan struct{},
	stop func(),
	lastActivity *atomic.Int64,
	readLoop func(src *websocket.Conn, dstCh chan<- wsFrame),
) {
	defer func() {
		stop()
		<-aExited
		b.mu.Lock()
		if b.activeByID[sessionID] == pipeRec {
			delete(b.activeByID, sessionID)
		}
		b.activeSessions.Store(int64(len(b.activeByID)))
		b.mu.Unlock()
	}()

	cfg := b.getSettings()
	touch := func() {
		lastActivity.Store(time.Now().UnixNano())
	}

	chBA := make(chan wsFrame, channelFrameCapacity)
	limiterAB := newByteLimiter(cfg.MaxBytesPerSec)
	limiterBA := newByteLimiter(cfg.MaxBytesPerSec)

	writeLoop := func(srcCh <-chan wsFrame, dst *websocket.Conn, lim *byteLimiter) {
		for frame := range srcCh {
			curCfg := b.getSettings()
			if !curCfg.RelayEnabled || curCfg.MaxConcurrentSessions <= 0 {
				stop()
				return
			}
			lim.setRate(curCfg.MaxBytesPerSec)
			if !lim.wait(len(frame.data), done) {
				return
			}
			if b.globalLimiter != nil && curCfg.GlobalMaxBytesPerSec > 0 {
				b.globalLimiter.setRate(curCfg.GlobalMaxBytesPerSec)
				if !b.globalLimiter.wait(len(frame.data), done) {
					return
				}
			}
			writeTimeout := time.Duration(curCfg.IdleTimeoutSec) * time.Second
			if writeTimeout < 5*time.Second {
				writeTimeout = 5 * time.Second
			}
			_ = dst.SetWriteDeadline(time.Now().Add(writeTimeout))
			if err := dst.WriteMessage(frame.msgType, frame.data); err != nil {
				stop()
				return
			}
			touch()
			n := int64(len(frame.data))
			pipeRec.bytes.Add(n)
			b.recordBytes(n)
		}
		_ = dst.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, ""), time.Now().Add(2*time.Second))
		stop()
	}

	var wg sync.WaitGroup
	wg.Add(4)
	go func() {
		defer wg.Done()
		ticker := time.NewTicker(250 * time.Millisecond)
		defer ticker.Stop()
		for {
			select {
			case <-done:
				return
			case <-ticker.C:
				idleTimeout := time.Duration(b.getSettings().IdleTimeoutSec) * time.Second
				if idleTimeout <= 0 {
					idleTimeout = 60 * time.Second
				}
				if time.Since(time.Unix(0, lastActivity.Load())) >= idleTimeout {
					stop()
					return
				}
			}
		}
	}()
	go func() { defer wg.Done(); writeLoop(chAB, connB, limiterAB) }()
	go func() { defer wg.Done(); readLoop(connB, chBA) }()
	go func() { defer wg.Done(); writeLoop(chBA, connA, limiterBA) }()
	wg.Wait()
}

func (b *Broker) recordBytes(n int64) {
	b.totalBytes.Add(n)
	b.windowMu.Lock()
	defer b.windowMu.Unlock()
	now := time.Now()
	elapsed := now.Sub(b.windowStart)
	if elapsed >= time.Second {
		b.lastRatePerSec = int64(float64(b.windowBytes) / elapsed.Seconds())
		b.windowBytes = n
		b.windowStart = now
	} else {
		b.windowBytes += n
	}
}

func (b *Broker) Stats() RelayStats {
	cfg := b.getSettings()
	b.windowMu.Lock()
	rate := b.lastRatePerSec
	if time.Since(b.windowStart) > 3*time.Second {
		rate = 0
		b.windowBytes = 0
	} else if b.windowBytes > 0 && rate == 0 {
		elapsed := time.Since(b.windowStart).Seconds()
		if elapsed > 0.05 {
			rate = int64(float64(b.windowBytes) / elapsed)
		}
	}
	b.windowMu.Unlock()

	b.mu.Lock()
	now := time.Now()
	sessions := make([]ActiveRelaySnapshot, 0, len(b.activeByID))
	for _, p := range b.activeByID {
		dur := int64(now.Sub(p.startedAt).Seconds())
		if dur < 0 {
			dur = 0
		}
		sessions = append(sessions, ActiveRelaySnapshot{
			SessionID:      p.sessionID,
			DurationSec:    dur,
			ForwardedBytes: p.bytes.Load(),
		})
	}
	b.mu.Unlock()

	return RelayStats{
		RelayEnabled:          cfg.RelayEnabled,
		ActiveSessions:        len(sessions),
		TotalForwardedBytes:   b.totalBytes.Load(),
		CurrentBytesPerSec:    rate,
		StoredUserBytes:       0,
		MaxConcurrentSessions: cfg.MaxConcurrentSessions,
		MaxBytesPerSec:        cfg.MaxBytesPerSec,
		GlobalMaxBytesPerSec:  cfg.GlobalMaxBytesPerSec,
		IdleTimeoutSec:        cfg.IdleTimeoutSec,
		Sessions:              sessions,
	}
}
