package relay

import (
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"

	"github.com/liuxia/server/internal/store"
)

const (
	// Strictly <= 2 MB bounded memory buffer per direction: 28 * 68KB = 1.904 MB max.
	channelFrameCapacity = 28
	maxRelayFrameBytes   = 68 * 1024
	pairWaitTimeout      = 30 * time.Second
)

type SessionValidator interface {
	ValidateSession(sessionID, token string) bool
}

type RelayStats struct {
	ActiveSessions        int   `json:"activeSessions"`
	TotalForwardedBytes   int64 `json:"totalForwardedBytes"`
	CurrentBytesPerSec    int64 `json:"currentBytesPerSec"`
	StoredUserBytes       int64 `json:"storedUserBytes"` // Structurally guaranteed 0
	MaxConcurrentSessions int   `json:"maxConcurrentSessions"`
	MaxBytesPerSec        int64 `json:"maxBytesPerSec"`
	IdleTimeoutSec        int   `json:"idleTimeoutSec"`
}

type wsFrame struct {
	msgType int
	data    []byte
}

type waitingSlot struct {
	conn   *websocket.Conn
	paired chan *websocket.Conn
}

type Broker struct {
	validator SessionValidator
	upgrader  websocket.Upgrader

	settingsMu sync.RWMutex
	settings   store.RelaySettings

	mu      sync.Mutex
	waiting map[string]*waitingSlot

	activeSessions  atomic.Int64
	totalBytes      atomic.Int64
	windowMu        sync.Mutex
	windowBytes     int64
	windowStart     time.Time
	lastRatePerSec  int64
}

func NewBroker(db *store.DB, validator SessionValidator) *Broker {
	settings := store.RelaySettings{
		MaxConcurrentSessions: 64,
		MaxBytesPerSec:        8 * 1024 * 1024,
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
				return true
			},
		},
		settings:    settings,
		waiting:     make(map[string]*waitingSlot),
		windowStart: time.Now(),
	}
}

func (b *Broker) ReloadSettings(s store.RelaySettings) {
	b.settingsMu.Lock()
	b.settings = s
	b.settingsMu.Unlock()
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

	// Atomically check capacity (active + waiting) before upgrading unless joining an existing waiting slot.
	cfg := b.getSettings()
	b.mu.Lock()
	_, joiningExisting := b.waiting[sessionID]
	if !joiningExisting && int(b.activeSessions.Load())+len(b.waiting) >= cfg.MaxConcurrentSessions {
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

	b.mu.Lock()
	slot, exists := b.waiting[sessionID]
	if exists {
		delete(b.waiting, sessionID)
		b.mu.Unlock()
		slot.paired <- conn
		// Second peer joins; the first goroutine orchestrates the full-duplex zero-disk pipe.
		return
	}

	cfg = b.getSettings()
	if int(b.activeSessions.Load())+len(b.waiting) >= cfg.MaxConcurrentSessions {
		b.mu.Unlock()
		_ = conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseTryAgainLater, "busy"), time.Now().Add(time.Second))
		_ = conn.Close()
		return
	}

	slot = &waitingSlot{
		conn:   conn,
		paired: make(chan *websocket.Conn, 1),
	}
	b.waiting[sessionID] = slot
	b.mu.Unlock()

	done := make(chan struct{})
	var closeOnce sync.Once
	var connBRef atomic.Pointer[websocket.Conn]
	stop := func() {
		closeOnce.Do(func() {
			close(done)
			_ = conn.Close()
			if cb := connBRef.Load(); cb != nil {
				_ = cb.Close()
			}
		})
	}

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
		b.cleanupWaiting(sessionID, slot, conn)
		stop()
		return
	case <-r.Context().Done():
		b.cleanupWaiting(sessionID, slot, conn)
		stop()
		<-aExited
		return
	case <-waitTimer.C:
		b.cleanupWaiting(sessionID, slot, conn)
		stop()
		<-aExited
		return
	}

	connBRef.Store(peerB)
	touch()
	b.pipeFullDuplex(conn, peerB, chAB, aExited, done, stop, &lastActivity, readLoop)
}

func (b *Broker) cleanupWaiting(sessionID string, slot *waitingSlot, conn *websocket.Conn) {
	b.mu.Lock()
	if b.waiting[sessionID] == slot {
		delete(b.waiting, sessionID)
	}
	b.mu.Unlock()
	select {
	case peerB := <-slot.paired:
		_ = peerB.Close()
	default:
	}
	_ = conn.Close()
}

func (b *Broker) pipeFullDuplex(
	connA, connB *websocket.Conn,
	chAB <-chan wsFrame,
	aExited <-chan struct{},
	done <-chan struct{},
	stop func(),
	lastActivity *atomic.Int64,
	readLoop func(src *websocket.Conn, dstCh chan<- wsFrame),
) {
	b.activeSessions.Add(1)
	defer func() {
		stop()
		<-aExited
		b.activeSessions.Add(-1)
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
			lim.setRate(curCfg.MaxBytesPerSec)
			if !lim.wait(len(frame.data), done) {
				return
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
			b.recordBytes(int64(len(frame.data)))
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
	} else if b.windowBytes > 0 && rate == 0 {
		elapsed := time.Since(b.windowStart).Seconds()
		if elapsed > 0.05 {
			rate = int64(float64(b.windowBytes) / elapsed)
		}
	}
	b.windowMu.Unlock()

	return RelayStats{
		ActiveSessions:        int(b.activeSessions.Load()),
		TotalForwardedBytes:   b.totalBytes.Load(),
		CurrentBytesPerSec:    rate,
		StoredUserBytes:       0,
		MaxConcurrentSessions: cfg.MaxConcurrentSessions,
		MaxBytesPerSec:        cfg.MaxBytesPerSec,
		IdleTimeoutSec:        cfg.IdleTimeoutSec,
	}
}
