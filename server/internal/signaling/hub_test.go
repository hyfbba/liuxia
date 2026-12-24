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
