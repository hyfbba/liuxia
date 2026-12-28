package httpapi

import (
	"encoding/json"
	"sync"
)

type publicSub struct {
	deviceID string
	ch       chan SSEFrame
}

// PublicPushHub fans out sub-second live updates (announcements, release versions, remote notices)
// to open website tabs over SSE and tracks per-device active tab counts strictly in RAM (0 disk bytes).
type PublicPushHub struct {
	mu       sync.RWMutex
	subs     map[*publicSub]struct{}
	byDevice map[string]map[*publicSub]struct{}
}

func NewPublicPushHub() *PublicPushHub {
	return &PublicPushHub{
		subs:     make(map[*publicSub]struct{}),
		byDevice: make(map[string]map[*publicSub]struct{}),
	}
}

// Subscribe registers a live public SSE stream for deviceID and returns:
// (frame channel, active tab count for deviceID, unsubscribe callback returning remaining count).
func (h *PublicPushHub) Subscribe(deviceID string) (<-chan SSEFrame, int, func() int) {
	sub := &publicSub{
		deviceID: deviceID,
		ch:       make(chan SSEFrame, 32),
	}
	h.mu.Lock()
	h.subs[sub] = struct{}{}
	if deviceID != "" {
		if h.byDevice[deviceID] == nil {
			h.byDevice[deviceID] = make(map[*publicSub]struct{})
		}
		h.byDevice[deviceID][sub] = struct{}{}
	}
	count := len(h.byDevice[deviceID])
	h.mu.Unlock()

	var once sync.Once
	unsub := func() int {
		remaining := 0
		once.Do(func() {
			h.mu.Lock()
			delete(h.subs, sub)
			if deviceID != "" && h.byDevice[deviceID] != nil {
				delete(h.byDevice[deviceID], sub)
				remaining = len(h.byDevice[deviceID])
				if remaining == 0 {
					delete(h.byDevice, deviceID)
				}
			}
			h.mu.Unlock()
		})
		return remaining
	}
	return sub.ch, count, unsub
}

func (h *PublicPushHub) HasActiveDevice(deviceID string) bool {
	if h == nil || deviceID == "" {
		return false
	}
	h.mu.RLock()
	n := len(h.byDevice[deviceID])
	h.mu.RUnlock()
	return n > 0
}

func (h *PublicPushHub) CountSubscribers() int {
	if h == nil {
		return 0
	}
	h.mu.RLock()
	n := len(h.subs)
	h.mu.RUnlock()
	return n
}

func (h *PublicPushHub) Broadcast(event string, payload any) int {
	if h == nil || event == "" {
		return 0
	}
	b, err := json.Marshal(payload)
	if err != nil {
		return 0
	}
	frame := SSEFrame{Event: event, Data: b}
	h.mu.RLock()
	delivered := 0
	for sub := range h.subs {
		select {
		case sub.ch <- frame:
			delivered++
		default:
		}
	}
	h.mu.RUnlock()
	return delivered
}

func (h *PublicPushHub) SendToDevice(deviceID, event string, payload any) bool {
	if h == nil || deviceID == "" || event == "" {
		return false
	}
	b, err := json.Marshal(payload)
	if err != nil {
		return false
	}
	frame := SSEFrame{Event: event, Data: b}
	h.mu.RLock()
	set := h.byDevice[deviceID]
	sent := false
	for sub := range set {
		select {
		case sub.ch <- frame:
			sent = true
		default:
		}
	}
	h.mu.RUnlock()
	return sent
}
