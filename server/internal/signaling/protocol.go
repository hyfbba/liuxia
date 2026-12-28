package signaling

import "encoding/json"

type PeerInfo struct {
	PeerID     string `json:"peerId"`
	Name       string `json:"name"`
	DeviceType string `json:"deviceType"`
	ClientKey  string `json:"clientKey,omitempty"`
}

type Message struct {
	Type           string          `json:"type"`
	PeerID         string          `json:"peerId,omitempty"`
	PairCode       string          `json:"pairCode,omitempty"`
	PairExpiresAt  int64           `json:"pairExpiresAt,omitempty"`
	FromPeerID     string          `json:"fromPeerId,omitempty"`
	FromName       string          `json:"fromName,omitempty"`
	FromDeviceType string          `json:"fromDeviceType,omitempty"`
	TargetPeer     string          `json:"targetPeer,omitempty"`
	SessionID      string          `json:"sessionId,omitempty"`
	RelayToken     string          `json:"relayToken,omitempty"`
	Initiator      bool            `json:"initiator,omitempty"`
	Peers          []PeerInfo      `json:"peers,omitempty"`
	Payload        json.RawMessage `json:"payload,omitempty"`
	Message        string          `json:"message,omitempty"`
}

type SignalStats struct {
	OnlinePeers    int `json:"onlinePeers"`
	ActiveLanRooms int `json:"activeLanRooms"`
	PairedSessions int `json:"pairedSessions"`
}
