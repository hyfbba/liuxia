package httpapi

import (
	"encoding/json"
	"sync"
	"sync/atomic"
	"time"
)

// LiveEvent represents a single real-time server event held strictly in RAM (zero disk writes).
type LiveEvent struct {
	ID        int64  `json:"id"`
	Kind      string `json:"kind"`      // visit | download | signal | relay | diagnostic | admin | presence | feedback
	Level     string `json:"level"`     // info | success | warn
	Title     string `json:"title"`
	Detail    string `json:"detail"`
	CreatedAt string `json:"createdAt"`
}

// SSEFrame is a pre-encoded Server-Sent Event frame delivered to live stream subscribers.
type SSEFrame struct {
	Event string
	Data  []byte
}

// LiveEventHub is an in-memory ring buffer + typed SSE pub-sub fanout hub for the Admin Console.
type LiveEventHub struct {
	mu        sync.RWMutex
	maxLen    int
	events    []LiveEvent
	subs      map[chan LiveEvent]struct{}
	frameSubs map[chan SSEFrame]struct{}
	counter   atomic.Int64
}

func NewLiveEventHub(maxLen int) *LiveEventHub {
	if maxLen <= 0 {
		maxLen = 100
	}
	return &LiveEventHub{
		maxLen:    maxLen,
		events:    make([]LiveEvent, 0, maxLen),
		subs:      make(map[chan LiveEvent]struct{}),
		frameSubs: make(map[chan SSEFrame]struct{}),
	}
}

func (h *LiveEventHub) Publish(kind, title, detail, level string) LiveEvent {
	if h == nil {
		return LiveEvent{}
	}
	if level == "" {
		level = "info"
	}
	ev := LiveEvent{
		ID:        h.counter.Add(1),
		Kind:      kind,
		Level:     level,
		Title:     title,
		Detail:    detail,
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	}
	encoded, _ := json.Marshal(ev)
	frame := SSEFrame{Event: "activity", Data: encoded}

	h.mu.Lock()
	if len(h.events) >= h.maxLen {
		copy(h.events, h.events[1:])
		h.events[len(h.events)-1] = ev
	} else {
		h.events = append(h.events, ev)
	}
	for ch := range h.subs {
		select {
		case ch <- ev:
		default:
		}
	}
	for ch := range h.frameSubs {
		select {
		case ch <- frame:
		default:
		}
	}
	h.mu.Unlock()
	return ev
}

// BroadcastFrame pushes a typed real-time snapshot frame (e.g. presence_sync, data_invalidate) to all Admin SSE streams.
func (h *LiveEventHub) BroadcastFrame(event string, payload any) {
	if h == nil || event == "" {
		return
	}
	b, err := json.Marshal(payload)
	if err != nil {
		return
	}
	frame := SSEFrame{Event: event, Data: b}
	h.mu.RLock()
	for ch := range h.frameSubs {
		select {
		case ch <- frame:
		default:
			// Drop slow consumer frame instead of blocking server handlers
		}
	}
	h.mu.RUnlock()
}

func (h *LiveEventHub) Recent() []LiveEvent {
	h.mu.RLock()
	out := make([]LiveEvent, len(h.events))
	copy(out, h.events)
	h.mu.RUnlock()
	return out
}

func (h *LiveEventHub) Subscribe() ([]LiveEvent, <-chan LiveEvent, func()) {
	ch := make(chan LiveEvent, 32)
	h.mu.Lock()
	snapshot := make([]LiveEvent, len(h.events))
	copy(snapshot, h.events)
	h.subs[ch] = struct{}{}
	h.mu.Unlock()

	var once sync.Once
	unsub := func() {
		once.Do(func() {
			h.mu.Lock()
			delete(h.subs, ch)
			h.mu.Unlock()
		})
	}
	return snapshot, ch, unsub
}

func (h *LiveEventHub) SubscribeFrames() ([]LiveEvent, <-chan SSEFrame, func()) {
	ch := make(chan SSEFrame, 64)
	h.mu.Lock()
	snapshot := make([]LiveEvent, len(h.events))
	copy(snapshot, h.events)
	h.frameSubs[ch] = struct{}{}
	h.mu.Unlock()

	var once sync.Once
	unsub := func() {
		once.Do(func() {
			h.mu.Lock()
			delete(h.frameSubs, ch)
			h.mu.Unlock()
		})
	}
	return snapshot, ch, unsub
}
