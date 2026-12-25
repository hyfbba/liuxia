package signaling_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"github.com/liuxia/server/internal/signaling"
)

func dialSignal(t *testing.T, baseURL, xff, name, devType string) *websocket.Conn {
	t.Helper()
	wsURL := "ws" + strings.TrimPrefix(baseURL, "http") + "/api/v1/ws/signal?name=" + name + "&deviceType=" + devType
	hdr := http.Header{}
	if xff != "" {
		hdr.Set("X-Forwarded-For", xff)
	}
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, hdr)
	if err != nil {
		t.Fatalf("dial signal: %v", err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	return conn
}

func readMsg(t *testing.T, conn *websocket.Conn) signaling.Message {
	t.Helper()
	_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	var m signaling.Message
	if err := conn.ReadJSON(&m); err != nil {
		t.Fatalf("read ws json: %v", err)
	}
	return m
}

func readUntilType(t *testing.T, conn *websocket.Conn, want string) signaling.Message {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		_ = conn.SetReadDeadline(deadline)
		var m signaling.Message
		if err := conn.ReadJSON(&m); err != nil {
			t.Fatalf("waiting for %q: %v", want, err)
		}
		if m.Type == want {
			return m
		}
	}
	t.Fatalf("timed out waiting for message type %q", want)
	return signaling.Message{}
}

func TestLanDiscoveryGroupingAndPairingFlow(t *testing.T) {
	hub := signaling.NewHub([]byte("signal-salt-test-32-bytes-012345"), true)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/v1/ws/signal", hub.ServeWS)
	srv := httptest.NewServer(mux)
	defer srv.Close()

	// Two devices on same LAN public IP
	pc := dialSignal(t, srv.URL, "198.51.100.42", "办公电脑", "desktop")
	welcomePC := readUntilType(t, pc, "WELCOME")
	if welcomePC.PeerID == "" || len(welcomePC.PairCode) != 6 {
		t.Fatalf("expected peerId and 6-digit pairCode, got %+v", welcomePC)
	}
	initialPCPeers := readUntilType(t, pc, "PEERS")
	if len(initialPCPeers.Peers) != 0 {
		t.Fatalf("expected 0 initial peers for pc, got %+v", initialPCPeers.Peers)
	}

	phone := dialSignal(t, srv.URL, "198.51.100.42", "安卓手机", "android")
	welcomePhone := readUntilType(t, phone, "WELCOME")

	// Different LAN IP must NOT see pc/phone
	outsider := dialSignal(t, srv.URL, "203.0.113.99", "外部设备", "desktop")
	_ = readUntilType(t, outsider, "WELCOME")
	outsiderPeers := readUntilType(t, outsider, "PEERS")
	if len(outsiderPeers.Peers) != 0 {
		t.Fatalf("outsider must see 0 peers, got %+v", outsiderPeers.Peers)
	}

	// PC should receive PEERS containing phone (and never exposing raw IP)
	pcPeers := readUntilType(t, pc, "PEERS")
	if len(pcPeers.Peers) != 1 || pcPeers.Peers[0].PeerID != welcomePhone.PeerID {
		t.Fatalf("expected pc to discover phone, got %+v", pcPeers.Peers)
	}
	rawPeersJSON, _ := json.Marshal(pcPeers)
	if strings.Contains(string(rawPeersJSON), "198.51.100.42") {
		t.Fatalf("PEERS payload must never expose raw IP: %s", string(rawPeersJSON))
	}

	// Cross-network outsider pairs with PC using 6-digit code
	if err := outsider.WriteJSON(signaling.Message{
		Type:     "PAIR_REQUEST",
		PairCode: welcomePC.PairCode,
	}); err != nil {
		t.Fatalf("write PAIR_REQUEST: %v", err)
	}
	reqMsg := readUntilType(t, pc, "PAIR_REQUEST")
	if reqMsg.FromPeerID == "" {
		t.Fatalf("expected FromPeerID on PAIR_REQUEST, got %+v", reqMsg)
	}

	// PC accepts pairing
	if err := pc.WriteJSON(signaling.Message{
		Type:       "PAIR_ACCEPT",
		TargetPeer: reqMsg.FromPeerID,
	}); err != nil {
		t.Fatalf("write PAIR_ACCEPT: %v", err)
	}

	estPC := readUntilType(t, pc, "PAIR_ESTABLISHED")
	estOut := readUntilType(t, outsider, "PAIR_ESTABLISHED")
	if estPC.SessionID == "" || estPC.SessionID != estOut.SessionID || estPC.RelayToken == "" {
		t.Fatalf("mismatched session establishment: pc=%+v out=%+v", estPC, estOut)
	}
	if !hub.ValidateSession(estPC.SessionID, estPC.RelayToken) {
		t.Fatalf("expected ValidateSession to accept issued token")
	}

	// Route SDP_OFFER between paired peers
	if err := outsider.WriteJSON(signaling.Message{
		Type:       "SDP_OFFER",
		SessionID:  estOut.SessionID,
		TargetPeer: welcomePC.PeerID,
		Payload:    json.RawMessage(`{"sdp":"v=0\r\n"}`),
	}); err != nil {
		t.Fatalf("write SDP_OFFER: %v", err)
	}
	gotOffer := readUntilType(t, pc, "SDP_OFFER")
	if string(gotOffer.Payload) != `{"sdp":"v=0\r\n"}` {
		t.Fatalf("unexpected SDP payload: %s", string(gotOffer.Payload))
	}

	// Consumed pair code cannot be reused
	if err := phone.WriteJSON(signaling.Message{
		Type:     "PAIR_REQUEST",
		PairCode: welcomePC.PairCode,
	}); err != nil {
		t.Fatalf("reuse code write: %v", err)
	}
	errMsg := readUntilType(t, phone, "ERROR")
	if errMsg.Message == "" {
		t.Fatalf("expected error on reused pairCode")
	}
}

func TestSignalOriginSpoofIPPendingPairAndRateLimit(t *testing.T) {
	hub := signaling.NewHub([]byte("signal-salt-security-32-bytes-0123"), true)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/v1/ws/signal", hub.ServeWS)
	srv := httptest.NewServer(mux)
	defer srv.Close()

	// 1. Cross-origin browser WebSocket must be rejected
	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/api/v1/ws/signal?name=evil"
	evilHdr := http.Header{}
	evilHdr.Set("Origin", "https://evil.attacker.invalid")
	_, resp, err := websocket.DefaultDialer.Dial(wsURL, evilHdr)
	if err == nil || resp == nil || resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected cross-origin dial to fail with 403, err=%v resp=%v", err, resp)
	}

	// 2. Spoofed leftmost X-Forwarded-For must NOT join victim LAN room
	victim := dialSignal(t, srv.URL, "198.51.100.42", "受害者", "desktop")
	wVictim := readUntilType(t, victim, "WELCOME")
	_ = readUntilType(t, victim, "PEERS")

	spoofHdr := http.Header{}
	spoofHdr.Set("X-Forwarded-For", "198.51.100.42, 203.0.113.77")
	spoofConn, _, err := websocket.DefaultDialer.Dial(wsURL, spoofHdr)
	if err != nil {
		t.Fatalf("dial spoofConn: %v", err)
	}
	defer spoofConn.Close()
	_ = readUntilType(t, spoofConn, "WELCOME")
	spoofPeers := readUntilType(t, spoofConn, "PEERS")
	if len(spoofPeers.Peers) != 0 {
		t.Fatalf("spoofed leftmost XFF must not see victim LAN room, got %+v", spoofPeers.Peers)
	}

	// 3. Unsolicited PAIR_ACCEPT without pending PAIR_REQUEST must be rejected
	if err := spoofConn.WriteJSON(signaling.Message{
		Type:       "PAIR_ACCEPT",
		TargetPeer: wVictim.PeerID,
	}); err != nil {
		t.Fatalf("write unsolicited PAIR_ACCEPT: %v", err)
	}
	unsolicitedErr := readUntilType(t, spoofConn, "ERROR")
	if unsolicitedErr.Message == "" {
		t.Fatalf("expected ERROR on unsolicited PAIR_ACCEPT")
	}

	// 4. Rapid brute-force PAIR_REQUESTs must trigger rate limit
	rateLimited := false
	for i := 0; i < 15; i++ {
		_ = spoofConn.WriteJSON(signaling.Message{
			Type:     "PAIR_REQUEST",
			PairCode: "000000",
		})
		m := readUntilType(t, spoofConn, "ERROR")
		if strings.Contains(m.Message, "频繁") {
			rateLimited = true
			break
		}
	}
	if !rateLimited {
		t.Fatalf("expected PAIR_REQUEST brute-force attempts to be rate limited")
	}
}

func TestClientIdDeduplicationEvictsGhostPeer(t *testing.T) {
	hub := signaling.NewHub([]byte("signal-salt-dedup-32-bytes-01234"), true)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/v1/ws/signal", hub.ServeWS)
	srv := httptest.NewServer(mux)
	defer srv.Close()

	dialWithClient := func(name, clientID string) *websocket.Conn {
		wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/api/v1/ws/signal?name=" + name + "&deviceType=desktop&clientId=" + clientID
		hdr := http.Header{}
		hdr.Set("X-Forwarded-For", "198.51.100.88")
		c, _, err := websocket.DefaultDialer.Dial(wsURL, hdr)
		if err != nil {
			t.Fatalf("dial %s: %v", name, err)
		}
		t.Cleanup(func() { _ = c.Close() })
		return c
	}

	phone := dialWithClient("Redmi", "android-phone-1")
	_ = readUntilType(t, phone, "WELCOME")
	_ = readUntilType(t, phone, "PEERS")

	pcOld := dialWithClient("PC-Old", "browser-pc-1")
	_ = readUntilType(t, pcOld, "WELCOME")
	_ = readUntilType(t, phone, "PEERS")

	// Second connection from same browser clientId must immediately evict pcOld (never show 2 PCs!)
	pcNew := dialWithClient("PC-New", "browser-pc-1")
	wNew := readUntilType(t, pcNew, "WELCOME")
	peersOnPhone := readUntilType(t, phone, "PEERS")

	if len(peersOnPhone.Peers) != 1 || peersOnPhone.Peers[0].PeerID != wNew.PeerID {
		t.Fatalf("expected strictly 1 deduplicated PC peer (%s), got %+v", wNew.PeerID, peersOnPhone.Peers)
	}
	if stats := hub.Stats(); stats.OnlinePeers != 2 {
		t.Fatalf("expected 2 total online peers (1 phone + 1 PC), got %+v", stats)
	}
}
