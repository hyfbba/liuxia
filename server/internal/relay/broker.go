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
	// Bounded memory buffer per direction: 32 frames * <= 68KB (~2.1MB max per direction).
	channelFrameCapacity = 32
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

	cfg := b.getSettings()
	if int(b.activeSessions.Load()) >= cfg.MaxConcurrentSessions {
		http.Error(w, `{"error":"当前流式转发并发已达上限，请稍后重试"}`, http.StatusServiceUnavailable)
		return
	}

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

	slot = &waitingSlot{
		conn:   conn,
		paired: make(chan *websocket.Conn, 1),
	}
	b.waiting[sessionID] = slot
	b.mu.Unlock()

	var peerB *websocket.Conn
	select {
	case peerB = <-slot.paired:
	case <-time.After(pairWaitTimeout):
		b.mu.Lock()
		if b.waiting[sessionID] == slot {
			delete(b.waiting, sessionID)
		}
		b.mu.Unlock()
		_ = conn.Close()
		return
	}

	b.pipeFullDuplex(conn, peerB)
}

func (b *Broker) pipeFullDuplex(connA, connB *websocket.Conn) {
	b.activeSessions.Add(1)
	defer func() {
		_ = connA.Close()
		_ = connB.Close()
		b.activeSessions.Add(-1)
	}()

	cfg := b.getSettings()
	idleTimeout := time.Duration(cfg.IdleTimeoutSec) * time.Second
	done := make(chan struct{})
	var closeOnce sync.Once
	stop := func() {
		closeOnce.Do(func() {
			close(done)
			_ = connA.Close()
			_ = connB.Close()
		})
	}

	chAB := make(chan wsFrame, channelFrameCapacity)
	chBA := make(chan wsFrame, channelFrameCapacity)

	limiterAB := newByteLimiter(cfg.MaxBytesPerSec)
	limiterBA := newByteLimiter(cfg.MaxBytesPerSec)

	var wg sync.WaitGroup
	wg.Add(4)

	// Reader A -> chAB (zero disk: pure in-memory bounded channel applies backpressure).
	// On EOF/close from A, close chAB without killing connB so already-queued frames drain cleanly.
	go func() {
		defer wg.Done()
		defer close(chAB)
		for {
			_ = connA.SetReadDeadline(time.Now().Add(idleTimeout))
			mt, data, err := connA.ReadMessage()
			if err != nil {
				return
			}
			select {
			case chAB <- wsFrame{msgType: mt, data: data}:
			case <-done:
				return
			}
		}
	}()

	// Writer chAB -> B: drains all buffered frames from A before gracefully closing B.
	go func() {
		defer wg.Done()
		for frame := range chAB {
			if !limiterAB.wait(len(frame.data), done) {
				return
			}
			_ = connB.SetWriteDeadline(time.Now().Add(idleTimeout))
			if err := connB.WriteMessage(frame.msgType, frame.data); err != nil {
				stop()
				return
			}
			b.recordBytes(int64(len(frame.data)))
		}
		_ = connB.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, ""), time.Now().Add(2*time.Second))
		stop()
	}()

	// Reader B -> chBA
	go func() {
		defer wg.Done()
		defer close(chBA)
		for {
			_ = connB.SetReadDeadline(time.Now().Add(idleTimeout))
			mt, data, err := connB.ReadMessage()
			if err != nil {
				return
			}
			select {
			case chBA <- wsFrame{msgType: mt, data: data}:
			case <-done:
				return
			}
		}
	}()

	// Writer chBA -> A
	go func() {
		defer wg.Done()
		for frame := range chBA {
			if !limiterBA.wait(len(frame.data), done) {
				return
			}
			_ = connA.SetWriteDeadline(time.Now().Add(idleTimeout))
			if err := connA.WriteMessage(frame.msgType, frame.data); err != nil {
				stop()
				return
			}
			b.recordBytes(int64(len(frame.data)))
		}
		_ = connA.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, ""), time.Now().Add(2*time.Second))
		stop()
	}()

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
