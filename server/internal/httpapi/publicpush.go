package httpapi

import (
	"encoding/json"
	"sync"
)

type publicSub struct {
	deviceID string
	ip       string
	ch       chan SSEFrame
	kick     chan struct{}
	kickOnce sync.Once
}

func (s *publicSub) closeKick() {
	s.kickOnce.Do(func() {
		close(s.kick)
	})
}

// PublicPushHub fans out sub-second live updates (announcements, release versions, remote notices)
// to open website tabs over SSE and tracks per-device and per-IP active stream counts strictly in RAM (0 disk bytes).
type PublicPushHub struct {
	mu       sync.RWMutex
	subs     map[*publicSub]struct{}
	byDevice map[string]map[*publicSub]struct{}
	byIP     map[string]map[*publicSub]struct{}
}

func NewPublicPushHub() *PublicPushHub {
	return &PublicPushHub{
		subs:     make(map[*publicSub]struct{}),
		byDevice: make(map[string]map[*publicSub]struct{}),
		byIP:     make(map[string]map[*publicSub]struct{}),
	}
}

// Subscribe registers a live public SSE stream without IP caps (used by internal callers/tests).
func (h *PublicPushHub) Subscribe(deviceID string) (<-chan SSEFrame, int, func() int) {
	ch, _, count, unsub, _ := h.TrySubscribeWithKick(deviceID, "", 0, 0)
	return ch, count, unsub
}

// TrySubscribeWithCap atomically enforces per-IP and global concurrent SSE limits to prevent Slowloris/FD exhaustion.
func (h *PublicPushHub) TrySubscribeWithCap(deviceID, ip string, maxPerIP, maxGlobal int) (<-chan SSEFrame, int, func() int, bool) {
	ch, _, count, unsub, ok := h.TrySubscribeWithKick(deviceID, ip, maxPerIP, maxGlobal)
	return ch, count, unsub, ok
}

// TrySubscribeWithKick also returns a kick channel closed immediately when the subscriber's IP is banned.
func (h *PublicPushHub) TrySubscribeWithKick(deviceID, ip string, maxPerIP, maxGlobal int) (<-chan SSEFrame, <-chan struct{}, int, func() int, bool) {
	sub := &publicSub{
		deviceID: deviceID,
		ip:       ip,
		ch:       make(chan SSEFrame, 32),
		kick:     make(chan struct{}),
	}
	h.mu.Lock()
	if maxGlobal > 0 && len(h.subs) >= maxGlobal {
		h.mu.Unlock()
		return nil, nil, 0, func() int { return 0 }, false
	}
	if maxPerIP > 0 && ip != "" && len(h.byIP[ip]) >= maxPerIP {
		h.mu.Unlock()
		return nil, nil, 0, func() int { return 0 }, false
	}
	h.subs[sub] = struct{}{}
	if deviceID != "" {
		if h.byDevice[deviceID] == nil {
			h.byDevice[deviceID] = make(map[*publicSub]struct{})
		}
		h.byDevice[deviceID][sub] = struct{}{}
	}
	if ip != "" {
		if h.byIP[ip] == nil {
			h.byIP[ip] = make(map[*publicSub]struct{})
		}
		h.byIP[ip][sub] = struct{}{}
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
			if ip != "" && h.byIP[ip] != nil {
				delete(h.byIP[ip], sub)
				if len(h.byIP[ip]) == 0 {
					delete(h.byIP, ip)
				}
			}
			h.mu.Unlock()
		})
		return remaining
	}
	return sub.ch, sub.kick, count, unsub, true
}

// DisconnectByMatcher immediately kicks all live public SSE streams whose client IP satisfies match.
func (h *PublicPushHub) DisconnectByMatcher(match func(ip string) bool) int {
	if h == nil || match == nil {
		return 0
	}
	h.mu.RLock()
	var targets []*publicSub
	for sub := range h.subs {
		if sub.ip != "" && match(sub.ip) {
			targets = append(targets, sub)
		}
	}
	h.mu.RUnlock()

	for _, sub := range targets {
		sub.closeKick()
	}
	return len(targets)
}

// DisconnectByDeviceID immediately kicks all live public SSE streams belonging to deviceID.
func (h *PublicPushHub) DisconnectByDeviceID(deviceID string) int {
	if h == nil || deviceID == "" {
		return 0
	}
	h.mu.RLock()
	set := h.byDevice[deviceID]
	targets := make([]*publicSub, 0, len(set))
	for sub := range set {
		targets = append(targets, sub)
	}
	h.mu.RUnlock()

	for _, sub := range targets {
		sub.closeKick()
	}
	return len(targets)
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
