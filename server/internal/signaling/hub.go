package signaling

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math/big"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

const (
	pairCodeTTL      = 5 * time.Minute
	pendingPairTTL   = 2 * time.Minute
	sessionTTL       = 2 * time.Hour
	maxSignalSize    = 64 * 1024
	pairReqMaxPerMin = 10
	wsPongWait       = 15 * time.Second
	wsPingPeriod     = 6 * time.Second
	maxPeersPerIP    = 24
	maxTotalPeers    = 1024
)

type peerConn struct {
	id          string
	clientID    string
	visitorID   string
	name        string
	deviceType  string
	clientIP    string
	userAgent   string
	appVersion  string
	deviceModel string
	osName      string
	lanGroup    string
	pairCode    string
	pairExp     time.Time
	connectedAt time.Time
	ws          *websocket.Conn
	writeMu     sync.Mutex
	pairReqs    []time.Time
}

type LivePeerSnapshot struct {
	PeerID         string `json:"peerId"`
	ClientID       string `json:"clientId,omitempty"`
	VisitorID      string `json:"visitorId,omitempty"`
	Name           string `json:"name"`
	DeviceType     string `json:"deviceType"`
	IP             string `json:"ip,omitempty"`
	UserAgent      string `json:"userAgent,omitempty"`
	AppVersion     string `json:"appVersion,omitempty"`
	DeviceModel    string `json:"deviceModel,omitempty"`
	OSName         string `json:"osName,omitempty"`
	LanRoomTag     string `json:"lanRoomTag"`
	ConnectedSec   int64  `json:"connectedSec"`
	Paired         bool   `json:"paired"`
	PairedWithName string `json:"pairedWithName,omitempty"`
}

func (p *peerConn) send(m Message) error {
	p.writeMu.Lock()
	defer p.writeMu.Unlock()
	_ = p.ws.SetWriteDeadline(time.Now().Add(10 * time.Second))
	return p.ws.WriteJSON(m)
}

func (p *peerConn) sendPing() error {
	p.writeMu.Lock()
	defer p.writeMu.Unlock()
	_ = p.ws.SetWriteDeadline(time.Now().Add(10 * time.Second))
	return p.ws.WriteMessage(websocket.PingMessage, nil)
}

type sessionRecord struct {
	id        string
	token     string
	peerA     string
	peerB     string
	deviceIDs []string
	expiresAt time.Time
}

type Hub struct {
	salt            []byte
	trustProxy      bool
	upgrader        websocket.Upgrader
	onStateChange   func(event, peerName, devType, ip string)
	onPeerLifecycle func(event string, peer LivePeerSnapshot)
	onPresenceFrame func(peer LivePeerSnapshot, payload json.RawMessage, offline bool)
	onWelcome       func(peer LivePeerSnapshot)

	mu           sync.RWMutex
	peers        map[string]*peerConn
	lanGroups    map[string]map[string]*peerConn
	pairCodes    map[string]string // 6-digit code -> peerId
	pendingPairs map[string]time.Time
	sessions     map[string]*sessionRecord
}

func (h *Hub) SetOnStateChange(fn func(event, peerName, devType, ip string)) {
	h.mu.Lock()
	h.onStateChange = fn
	h.mu.Unlock()
}

func (h *Hub) SetOnPeerLifecycle(fn func(event string, peer LivePeerSnapshot)) {
	h.mu.Lock()
	h.onPeerLifecycle = fn
	h.mu.Unlock()
}

func (h *Hub) SetOnPresenceFrame(fn func(peer LivePeerSnapshot, payload json.RawMessage, offline bool)) {
	h.mu.Lock()
	h.onPresenceFrame = fn
	h.mu.Unlock()
}

func (h *Hub) SetOnWelcome(fn func(peer LivePeerSnapshot)) {
	h.mu.Lock()
	h.onWelcome = fn
	h.mu.Unlock()
}

func (p *peerConn) snapshot(paired bool, pairedWith string) LivePeerSnapshot {
	roomTag := p.lanGroup
	if len(roomTag) > 8 {
		roomTag = roomTag[:8]
	}
	sec := int64(time.Since(p.connectedAt).Seconds())
	if sec < 0 {
		sec = 0
	}
	return LivePeerSnapshot{
		PeerID:         p.id,
		ClientID:       p.clientID,
		VisitorID:      p.visitorID,
		Name:           p.name,
		DeviceType:     p.deviceType,
		IP:             p.clientIP,
		UserAgent:      p.userAgent,
		AppVersion:     p.appVersion,
		DeviceModel:    p.deviceModel,
		OSName:         p.osName,
		LanRoomTag:     roomTag,
		ConnectedSec:   sec,
		Paired:         paired,
		PairedWithName: pairedWith,
	}
}

func (h *Hub) emitStateChange(event, peerName, devType, ip string) {
	h.mu.RLock()
	fn := h.onStateChange
	h.mu.RUnlock()
	if fn != nil {
		fn(event, peerName, devType, ip)
	}
}

func (h *Hub) emitPeerLifecycle(event string, snap LivePeerSnapshot) {
	h.mu.RLock()
	fn := h.onPeerLifecycle
	h.mu.RUnlock()
	if fn != nil {
		fn(event, snap)
	}
}

// BroadcastSystemEvent pushes a real-time system message (e.g. ANNOUNCEMENTS_SYNC, RELEASE_SYNC)
// to every currently connected WebSocket client without holding Hub locks during network writes.
func (h *Hub) BroadcastSystemEvent(msgType string, payload any) int {
	if h == nil || msgType == "" {
		return 0
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return 0
	}
	h.mu.RLock()
	targets := make([]*peerConn, 0, len(h.peers))
	for _, p := range h.peers {
		targets = append(targets, p)
	}
	h.mu.RUnlock()

	msg := Message{Type: msgType, Payload: raw}
	delivered := 0
	for _, p := range targets {
		if err := p.send(msg); err == nil {
			delivered++
		}
	}
	return delivered
}

// SendSystemEventToPeer sends a real-time system message directly to one WebSocket peer ID.
func (h *Hub) SendSystemEventToPeer(peerID, msgType string, payload any) bool {
	if h == nil || peerID == "" || msgType == "" {
		return false
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return false
	}
	p := h.getPeer(peerID)
	if p == nil {
		return false
	}
	return p.send(Message{Type: msgType, Payload: raw}) == nil
}

// SendSystemEventToDevice sends a real-time system message (e.g. REMOTE_COMMAND) to all live WS sockets
// associated with deviceID (matching visitorID or clientID).
func (h *Hub) SendSystemEventToDevice(deviceID, msgType string, payload any) bool {
	if h == nil || deviceID == "" || msgType == "" {
		return false
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return false
	}
	h.mu.RLock()
	var targets []*peerConn
	for _, p := range h.peers {
		if p.visitorID == deviceID || p.clientID == deviceID {
			targets = append(targets, p)
		}
	}
	h.mu.RUnlock()

	msg := Message{Type: msgType, Payload: raw}
	sent := false
	for _, p := range targets {
		if err := p.send(msg); err == nil {
			sent = true
		}
	}
	return sent
}

// HasActiveDevice reports whether deviceID currently holds at least one open signaling WebSocket.
func (h *Hub) HasActiveDevice(deviceID string) bool {
	if h == nil || deviceID == "" {
		return false
	}
	h.mu.RLock()
	defer h.mu.RUnlock()
	for _, p := range h.peers {
		if p.visitorID == deviceID || p.clientID == deviceID {
			return true
		}
	}
	return false
}

func NewHub(salt []byte, trustProxy bool) *Hub {
	return &Hub{
		salt:       append([]byte(nil), salt...),
		trustProxy: trustProxy,
		upgrader: websocket.Upgrader{
			ReadBufferSize:  8192,
			WriteBufferSize: 8192,
			CheckOrigin: func(r *http.Request) bool {
				origin := strings.TrimSpace(r.Header.Get("Origin"))
				// Native Android/CLI clients omit Origin; browser connections must match same host.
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
		peers:        make(map[string]*peerConn),
		lanGroups:    make(map[string]map[string]*peerConn),
		pairCodes:    make(map[string]string),
		pendingPairs: make(map[string]time.Time),
		sessions:     make(map[string]*sessionRecord),
	}
}

func (h *Hub) ServeWS(w http.ResponseWriter, r *http.Request) {
	clientIP := h.extractIP(r)
	h.mu.RLock()
	totalCount := len(h.peers)
	ipCount := 0
	for _, existing := range h.peers {
		if existing.clientIP == clientIP {
			ipCount++
		}
	}
	h.mu.RUnlock()
	if totalCount >= maxTotalPeers || ipCount >= maxPeersPerIP {
		http.Error(w, `{"error":"当前网络信令连接数已达上限，请关闭多余窗口后重试"}`, http.StatusTooManyRequests)
		return
	}

	conn, err := h.upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	conn.SetReadLimit(maxSignalSize)

	name := strings.TrimSpace(r.URL.Query().Get("name"))
	if name == "" {
		name = "未命名设备"
	}
	if len([]rune(name)) > 32 {
		name = string([]rune(name)[:32])
	}
	devType := strings.TrimSpace(r.URL.Query().Get("deviceType"))
	switch devType {
	case "android", "desktop", "mobile":
	default:
		devType = "desktop"
	}
	clientID := strings.TrimSpace(r.URL.Query().Get("clientId"))
	if len(clientID) > 64 {
		clientID = clientID[:64]
	}
	visitorID := strings.TrimSpace(r.URL.Query().Get("visitorId"))
	if len(visitorID) > 64 {
		visitorID = visitorID[:64]
	}
	appVersion := strings.TrimSpace(r.URL.Query().Get("appVersion"))
	if len(appVersion) > 32 {
		appVersion = appVersion[:32]
	}
	deviceModel := strings.TrimSpace(r.URL.Query().Get("model"))
	if len(deviceModel) > 64 {
		deviceModel = deviceModel[:64]
	}
	osName := strings.TrimSpace(r.URL.Query().Get("osName"))
	if osName == "" {
		if sdk := strings.TrimSpace(r.URL.Query().Get("sdk")); sdk != "" {
			osName = "安卓系统（SDK " + sdk + "）"
		}
	}
	if len(osName) > 48 {
		osName = osName[:48]
	}

	lanGroup := h.hashLAN(clientIP)

	peer := &peerConn{
		id:          randomHex(8),
		clientID:    clientID,
		visitorID:   visitorID,
		name:        name,
		deviceType:  devType,
		clientIP:    clientIP,
		userAgent:   strings.TrimSpace(r.UserAgent()),
		appVersion:  appVersion,
		deviceModel: deviceModel,
		osName:      osName,
		lanGroup:    lanGroup,
		connectedAt: time.Now(),
		ws:          conn,
	}

	evicted := h.register(peer)
	peerSnap := peer.snapshot(false, "")
	h.emitStateChange("online", peer.name, peer.deviceType, peer.clientIP)
	h.emitPeerLifecycle("online", peerSnap)
	staleGroups := make(map[string]struct{})
	for _, old := range evicted {
		if old.lanGroup != "" && old.lanGroup != lanGroup {
			staleGroups[old.lanGroup] = struct{}{}
		}
		old.writeMu.Lock()
		_ = old.ws.WriteControl(
			websocket.CloseMessage,
			websocket.FormatCloseMessage(4001, "duplicate_session"),
			time.Now().Add(time.Second),
		)
		old.writeMu.Unlock()
		_ = old.ws.Close()
	}
	for oldGrp := range staleGroups {
		h.broadcastLANPeers(oldGrp)
	}

	_ = conn.SetReadDeadline(time.Now().Add(wsPongWait))
	conn.SetPongHandler(func(string) error {
		_ = conn.SetReadDeadline(time.Now().Add(wsPongWait))
		return nil
	})

	pingDone := make(chan struct{})
	go func() {
		ticker := time.NewTicker(wsPingPeriod)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				if err := peer.sendPing(); err != nil {
					_ = conn.Close()
					return
				}
			case <-pingDone:
				return
			}
		}
	}()

	defer func() {
		close(pingDone)
		h.unregister(peer)
		_ = conn.Close()
	}()

	_ = peer.send(Message{
		Type:          "WELCOME",
		PeerID:        peer.id,
		PairCode:      peer.pairCode,
		PairExpiresAt: peer.pairExp.UnixMilli(),
	})
	h.mu.RLock()
	welcomeFn := h.onWelcome
	h.mu.RUnlock()
	if welcomeFn != nil {
		go welcomeFn(peer.snapshot(false, ""))
	}
	h.broadcastLANPeers(lanGroup)

	for {
		var msg Message
		if err := conn.ReadJSON(&msg); err != nil {
			break
		}
		_ = conn.SetReadDeadline(time.Now().Add(wsPongWait))
		h.handleMessage(peer, msg)
	}
}

func (h *Hub) register(p *peerConn) []*peerConn {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.pruneExpiredLocked(time.Now())

	var evicted []*peerConn
	if p.clientID != "" {
		for oldID, oldPeer := range h.peers {
			if oldPeer.clientID == p.clientID {
				delete(h.peers, oldID)
				if oldGrp := h.lanGroups[oldPeer.lanGroup]; oldGrp != nil {
					delete(oldGrp, oldID)
					if len(oldGrp) == 0 {
						delete(h.lanGroups, oldPeer.lanGroup)
					}
				}
				if oldPeer.pairCode != "" && h.pairCodes[oldPeer.pairCode] == oldID {
					delete(h.pairCodes, oldPeer.pairCode)
				}
				for sid, sess := range h.sessions {
					if sess.peerA == oldID || sess.peerB == oldID {
						delete(h.sessions, sid)
					}
				}
				for pkey := range h.pendingPairs {
					if strings.HasPrefix(pkey, oldID+"->") || strings.HasSuffix(pkey, "->"+oldID) {
						delete(h.pendingPairs, pkey)
					}
				}
				evicted = append(evicted, oldPeer)
			}
		}
	}

	code := h.generateUniqueCodeLocked()
	p.pairCode = code
	p.pairExp = time.Now().Add(pairCodeTTL)

	h.peers[p.id] = p
	h.pairCodes[code] = p.id
	if h.lanGroups[p.lanGroup] == nil {
		h.lanGroups[p.lanGroup] = make(map[string]*peerConn)
	}
	h.lanGroups[p.lanGroup][p.id] = p
	return evicted
}

func (h *Hub) unregister(p *peerConn) {
	h.mu.Lock()
	cur, ok := h.peers[p.id]
	if !ok || cur != p {
		h.mu.Unlock()
		return
	}
	delete(h.peers, p.id)
	if p.pairCode != "" && h.pairCodes[p.pairCode] == p.id {
		delete(h.pairCodes, p.pairCode)
	}
	if grp := h.lanGroups[p.lanGroup]; grp != nil {
		delete(grp, p.id)
		if len(grp) == 0 {
			delete(h.lanGroups, p.lanGroup)
		}
	}
	for sid, sess := range h.sessions {
		if sess.peerA == p.id || sess.peerB == p.id {
			delete(h.sessions, sid)
		}
	}
	h.mu.Unlock()
	h.broadcastLANPeers(p.lanGroup)
	h.emitStateChange("offline", p.name, p.deviceType, p.clientIP)
	h.emitPeerLifecycle("offline", p.snapshot(false, ""))
}

func (h *Hub) broadcastLANPeers(lanGroup string) {
	h.mu.RLock()
	grp := h.lanGroups[lanGroup]
	members := make([]*peerConn, 0, len(grp))
	for _, p := range grp {
		members = append(members, p)
	}
	h.mu.RUnlock()

	for _, recipient := range members {
		others := make([]PeerInfo, 0, len(members))
		for _, candidate := range members {
			if candidate.id == recipient.id {
				continue
			}
			clientKey := ""
			if rawKey := candidate.visitorID; rawKey != "" {
				clientKey = h.hashLAN("dev:" + rawKey)
			} else if candidate.clientID != "" {
				clientKey = h.hashLAN("dev:" + candidate.clientID)
			}
			others = append(others, PeerInfo{
				PeerID:     candidate.id,
				Name:       candidate.name,
				DeviceType: candidate.deviceType,
				ClientKey:  clientKey,
			})
		}
		_ = recipient.send(Message{
			Type:  "PEERS",
			Peers: others,
		})
	}
}

func (h *Hub) handleMessage(sender *peerConn, msg Message) {
	switch msg.Type {
	case "REFRESH_CODE":
		h.mu.Lock()
		if sender.pairCode != "" && h.pairCodes[sender.pairCode] == sender.id {
			delete(h.pairCodes, sender.pairCode)
		}
		sender.pairCode = h.generateUniqueCodeLocked()
		sender.pairExp = time.Now().Add(pairCodeTTL)
		h.pairCodes[sender.pairCode] = sender.id
		code, exp := sender.pairCode, sender.pairExp.UnixMilli()
		h.mu.Unlock()
		_ = sender.send(Message{
			Type:          "PAIR_CODE_UPDATED",
			PairCode:      code,
			PairExpiresAt: exp,
		})

	case "PAIR_REQUEST":
		if !h.allowPairRequest(sender) {
			_ = sender.send(Message{Type: "ERROR", Message: "配对请求过于频繁，请稍后再试"})
			return
		}
		target := h.resolveTargetPeer(sender, msg.TargetPeer, msg.PairCode)
		if target == nil {
			_ = sender.send(Message{Type: "ERROR", Message: "配对码无效、已过期或设备已离线"})
			return
		}
		if target.id == sender.id {
			_ = sender.send(Message{Type: "ERROR", Message: "不能与当前设备自身配对"})
			return
		}
		h.mu.Lock()
		h.pendingPairs[pendingPairKey(sender.id, target.id)] = time.Now().Add(pendingPairTTL)
		h.mu.Unlock()
		_ = target.send(Message{
			Type:           "PAIR_REQUEST",
			FromPeerID:     sender.id,
			FromName:       sender.name,
			FromDeviceType: sender.deviceType,
		})

	case "PAIR_REJECT":
		h.mu.Lock()
		delete(h.pendingPairs, pendingPairKey(msg.TargetPeer, sender.id))
		h.mu.Unlock()
		target := h.getPeer(msg.TargetPeer)
		if target != nil {
			_ = target.send(Message{
				Type:       "PAIR_REJECT",
				FromPeerID: sender.id,
				Message:    "对方拒绝了配对请求",
			})
		}

	case "PAIR_ACCEPT":
		requester := h.getPeer(msg.TargetPeer)
		if requester == nil {
			_ = sender.send(Message{Type: "ERROR", Message: "请求配对的设备已离线"})
			return
		}
		key := pendingPairKey(requester.id, sender.id)
		h.mu.Lock()
		exp, ok := h.pendingPairs[key]
		if !ok || time.Now().After(exp) {
			delete(h.pendingPairs, key)
			h.mu.Unlock()
			_ = sender.send(Message{Type: "ERROR", Message: "未找到有效的待确认配对请求"})
			return
		}
		delete(h.pendingPairs, key)
		devSet := make(map[string]struct{}, 4)
		devIDs := make([]string, 0, 4)
		for _, raw := range []string{requester.visitorID, requester.clientID, sender.visitorID, sender.clientID} {
			v := strings.TrimSpace(raw)
			if v == "" {
				continue
			}
			if _, seen := devSet[v]; !seen {
				devSet[v] = struct{}{}
				devIDs = append(devIDs, v)
			}
		}
		sess := &sessionRecord{
			id:        randomHex(12),
			token:     randomHex(16),
			peerA:     requester.id,
			peerB:     sender.id,
			deviceIDs: devIDs,
			expiresAt: time.Now().Add(sessionTTL),
		}
		// Rotate sender's one-time pair code immediately so the old code cannot be replayed while keeping a fresh code visible.
		if sender.pairCode != "" && h.pairCodes[sender.pairCode] == sender.id {
			delete(h.pairCodes, sender.pairCode)
		}
		sender.pairCode = h.generateUniqueCodeLocked()
		sender.pairExp = time.Now().Add(pairCodeTTL)
		h.pairCodes[sender.pairCode] = sender.id
		freshCode, freshExp := sender.pairCode, sender.pairExp.UnixMilli()
		h.sessions[sess.id] = sess
		h.mu.Unlock()

		_ = sender.send(Message{
			Type:          "PAIR_CODE_UPDATED",
			PairCode:      freshCode,
			PairExpiresAt: freshExp,
		})

		_ = requester.send(Message{
			Type:           "PAIR_ESTABLISHED",
			SessionID:      sess.id,
			RelayToken:     sess.token,
			TargetPeer:     sender.id,
			FromName:       sender.name,
			FromDeviceType: sender.deviceType,
			Initiator:      true,
		})
		_ = sender.send(Message{
			Type:           "PAIR_ESTABLISHED",
			SessionID:      sess.id,
			RelayToken:     sess.token,
			TargetPeer:     requester.id,
			FromName:       requester.name,
			FromDeviceType: requester.deviceType,
			Initiator:      false,
		})
		h.emitStateChange("paired", requester.name+" ⇄ "+sender.name, sender.deviceType, sender.clientIP)
		h.emitPeerLifecycle("paired", sender.snapshot(true, requester.name))

	case "SDP_OFFER", "SDP_ANSWER", "ICE_CANDIDATE", "RELAY_FALLBACK", "ECDH_PUBKEY":
		target := h.resolveSessionPeer(msg.SessionID, sender.id, msg.TargetPeer)
		if target == nil {
			_ = sender.send(Message{Type: "ERROR", Message: "无效的配对会话"})
			return
		}
		_ = target.send(Message{
			Type:       msg.Type,
			SessionID:  msg.SessionID,
			FromPeerID: sender.id,
			Payload:    msg.Payload,
		})

	case "PRESENCE_UPDATE", "CLIENT_OFFLINE":
		h.mu.RLock()
		presenceFn := h.onPresenceFrame
		h.mu.RUnlock()
		if presenceFn != nil {
			presenceFn(sender.snapshot(false, ""), msg.Payload, msg.Type == "CLIENT_OFFLINE")
		}

	case "PING":
		_ = sender.send(Message{Type: "PONG"})
	}
}

func (h *Hub) resolveTargetPeer(sender *peerConn, targetPeerID, pairCode string) *peerConn {
	h.mu.Lock()
	defer h.mu.Unlock()
	now := time.Now()
	h.pruneExpiredLocked(now)

	if strings.TrimSpace(pairCode) != "" {
		code := strings.TrimSpace(pairCode)
		pid, ok := h.pairCodes[code]
		if !ok {
			return nil
		}
		target := h.peers[pid]
		if target == nil || now.After(target.pairExp) {
			delete(h.pairCodes, code)
			return nil
		}
		return target
	}
	if strings.TrimSpace(targetPeerID) != "" {
		target := h.peers[targetPeerID]
		if target != nil && target.lanGroup == sender.lanGroup {
			return target
		}
	}
	return nil
}

func (h *Hub) resolveSessionPeer(sessionID, senderID, explicitTarget string) *peerConn {
	h.mu.RLock()
	defer h.mu.RUnlock()
	sess, ok := h.sessions[sessionID]
	if !ok || time.Now().After(sess.expiresAt) {
		return nil
	}
	var otherID string
	switch senderID {
	case sess.peerA:
		otherID = sess.peerB
	case sess.peerB:
		otherID = sess.peerA
	default:
		return nil
	}
	if explicitTarget != "" && explicitTarget != otherID {
		return nil
	}
	return h.peers[otherID]
}

func (h *Hub) getPeer(id string) *peerConn {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return h.peers[id]
}

func (h *Hub) ValidateSession(sessionID, token string) bool {
	if sessionID == "" || token == "" {
		return false
	}
	h.mu.RLock()
	defer h.mu.RUnlock()
	sess, ok := h.sessions[sessionID]
	if !ok || time.Now().After(sess.expiresAt) {
		return false
	}
	return hmac.Equal([]byte(sess.token), []byte(token))
}

func (h *Hub) SessionDeviceIDs(sessionID string) []string {
	if h == nil || strings.TrimSpace(sessionID) == "" {
		return nil
	}
	h.mu.RLock()
	defer h.mu.RUnlock()
	sess, ok := h.sessions[sessionID]
	if !ok || time.Now().After(sess.expiresAt) {
		return nil
	}
	out := make([]string, len(sess.deviceIDs))
	copy(out, sess.deviceIDs)
	return out
}

func (h *Hub) Stats() SignalStats {
	h.mu.Lock()
	h.pruneExpiredLocked(time.Now())
	stats := SignalStats{
		OnlinePeers:    len(h.peers),
		ActiveLanRooms: len(h.lanGroups),
		PairedSessions: len(h.sessions),
	}
	h.mu.Unlock()
	return stats
}

func (h *Hub) DisconnectPeer(peerID string) bool {
	h.mu.RLock()
	p := h.peers[peerID]
	h.mu.RUnlock()
	if p == nil {
		return false
	}
	p.writeMu.Lock()
	_ = p.ws.WriteControl(
		websocket.CloseMessage,
		websocket.FormatCloseMessage(4003, "admin_disconnected"),
		time.Now().Add(time.Second),
	)
	p.writeMu.Unlock()
	_ = p.ws.Close()
	return true
}

// DisconnectByMatcher immediately terminates every live signaling WebSocket whose client IP matches.
func (h *Hub) DisconnectByMatcher(match func(ip string) bool) int {
	if h == nil || match == nil {
		return 0
	}
	h.mu.RLock()
	var targets []*peerConn
	for _, p := range h.peers {
		if match(p.clientIP) {
			targets = append(targets, p)
		}
	}
	h.mu.RUnlock()

	for _, p := range targets {
		p.writeMu.Lock()
		_ = p.ws.WriteControl(
			websocket.CloseMessage,
			websocket.FormatCloseMessage(4003, "ip_blocked"),
			time.Now().Add(500*time.Millisecond),
		)
		p.writeMu.Unlock()
		_ = p.ws.Close()
	}
	return len(targets)
}

// DisconnectByDeviceID immediately terminates every live signaling WebSocket belonging to deviceID.
func (h *Hub) DisconnectByDeviceID(deviceID string) int {
	id := strings.TrimSpace(deviceID)
	if h == nil || id == "" {
		return 0
	}
	h.mu.RLock()
	var targets []*peerConn
	for _, p := range h.peers {
		if p.visitorID == id || p.clientID == id {
			targets = append(targets, p)
		}
	}
	h.mu.RUnlock()

	for _, p := range targets {
		p.writeMu.Lock()
		_ = p.ws.WriteControl(
			websocket.CloseMessage,
			websocket.FormatCloseMessage(4003, "device_blocked"),
			time.Now().Add(500*time.Millisecond),
		)
		p.writeMu.Unlock()
		_ = p.ws.Close()
	}
	return len(targets)
}

func (h *Hub) ListLivePeers() []LivePeerSnapshot {
	h.mu.RLock()
	defer h.mu.RUnlock()
	now := time.Now()
	pairedPartner := make(map[string]string, len(h.sessions)*2)
	for _, s := range h.sessions {
		if now.Before(s.expiresAt) {
			nameA := ""
			nameB := ""
			if pa := h.peers[s.peerA]; pa != nil {
				nameA = pa.name
			}
			if pb := h.peers[s.peerB]; pb != nil {
				nameB = pb.name
			}
			pairedPartner[s.peerA] = nameB
			pairedPartner[s.peerB] = nameA
		}
	}
	out := make([]LivePeerSnapshot, 0, len(h.peers))
	for _, p := range h.peers {
		roomTag := p.lanGroup
		if len(roomTag) > 8 {
			roomTag = roomTag[:8]
		}
		sec := int64(now.Sub(p.connectedAt).Seconds())
		if sec < 0 {
			sec = 0
		}
		partnerName, isPaired := pairedPartner[p.id]
		out = append(out, LivePeerSnapshot{
			PeerID:         p.id,
			ClientID:       p.clientID,
			VisitorID:      p.visitorID,
			Name:           p.name,
			DeviceType:     p.deviceType,
			IP:             p.clientIP,
			UserAgent:      p.userAgent,
			AppVersion:     p.appVersion,
			DeviceModel:    p.deviceModel,
			OSName:         p.osName,
			LanRoomTag:     roomTag,
			ConnectedSec:   sec,
			Paired:         isPaired,
			PairedWithName: partnerName,
		})
	}
	return out
}

func (h *Hub) pruneExpiredLocked(now time.Time) {
	for code, pid := range h.pairCodes {
		p := h.peers[pid]
		if p == nil || now.After(p.pairExp) {
			delete(h.pairCodes, code)
		}
	}
	for sid, sess := range h.sessions {
		if now.After(sess.expiresAt) {
			delete(h.sessions, sid)
		}
	}
	for k, exp := range h.pendingPairs {
		if now.After(exp) {
			delete(h.pendingPairs, k)
		}
	}
}

func pendingPairKey(requesterID, targetID string) string {
	return requesterID + "->" + targetID
}

func (h *Hub) allowPairRequest(p *peerConn) bool {
	now := time.Now()
	cutoff := now.Add(-time.Minute)
	h.mu.Lock()
	defer h.mu.Unlock()
	kept := p.pairReqs[:0]
	for _, ts := range p.pairReqs {
		if ts.After(cutoff) {
			kept = append(kept, ts)
		}
	}
	if len(kept) >= pairReqMaxPerMin {
		p.pairReqs = kept
		return false
	}
	p.pairReqs = append(kept, now)
	return true
}

func (h *Hub) generateUniqueCodeLocked() string {
	for i := 0; i < 64; i++ {
		n, err := rand.Int(rand.Reader, big.NewInt(1000000))
		if err != nil {
			continue
		}
		code := fmt.Sprintf("%06d", n.Int64())
		if _, exists := h.pairCodes[code]; !exists {
			return code
		}
	}
	base := int(time.Now().UnixNano() % 1000000)
	for offset := 0; offset < 10000; offset++ {
		code := fmt.Sprintf("%06d", (base+offset)%1000000)
		if _, exists := h.pairCodes[code]; !exists {
			return code
		}
	}
	return fmt.Sprintf("%06d", base)
}

func (h *Hub) extractIP(r *http.Request) string {
	if h.trustProxy {
		// Prefer X-Real-IP set directly by the trusted reverse proxy.
		if xri := strings.TrimSpace(r.Header.Get("X-Real-IP")); xri != "" {
			return xri
		}
		// Use the rightmost entry in X-Forwarded-For (appended by the trusted proxy) to defeat leftmost IP spoofing.
		if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
			parts := strings.Split(xff, ",")
			for i := len(parts) - 1; i >= 0; i-- {
				if ip := strings.TrimSpace(parts[i]); ip != "" {
					return ip
				}
			}
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

func (h *Hub) hashLAN(ip string) string {
	// Normalize IPv6 addresses to their /64 LAN prefix so phones & PCs on the same Wi-Fi router discover each other
	lanKey := strings.TrimSpace(ip)
	if parsed := net.ParseIP(lanKey); parsed != nil {
		if v4 := parsed.To4(); v4 != nil {
			lanKey = v4.String()
		} else if v6 := parsed.To16(); v6 != nil {
			lanKey = v6.Mask(net.CIDRMask(64, 128)).String()
		}
	}
	mac := hmac.New(sha256.New, h.salt)
	mac.Write([]byte(lanKey))
	return hex.EncodeToString(mac.Sum(nil))[:24]
}

func randomHex(nBytes int) string {
	b := make([]byte, nBytes)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}
