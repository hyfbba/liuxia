package relay_test

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"github.com/liuxia/server/internal/relay"
	"github.com/liuxia/server/internal/store"
)

type staticValidator map[string]string

func (v staticValidator) ValidateSession(sessionID, token string) bool {
	return token != "" && v[sessionID] == token
}

func countFilesInDir(dir string) int {
	count := 0
	_ = filepath.Walk(dir, func(_ string, info os.FileInfo, err error) error {
		if err == nil && !info.IsDir() {
			count++
		}
		return nil
	})
	return count
}

func TestRelayRejectsInvalidSessionToken(t *testing.T) {
	db, err := store.Open(filepath.Join(t.TempDir(), "relay_auth.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	broker := relay.NewBroker(db, staticValidator{"sess-1": "tok-1"})
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/v1/ws/relay/{sessionId}", broker.ServeWS)
	srv := httptest.NewServer(mux)
	defer srv.Close()

	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/api/v1/ws/relay/sess-1?token=wrong"
	_, resp, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err == nil {
		t.Fatalf("expected dial with wrong token to fail")
	}
	if resp == nil || resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 Forbidden, got %v", resp)
	}
}

func TestRelayBackpressureAndZeroDisk(t *testing.T) {
	workTmp := t.TempDir()
	t.Setenv("TMP", workTmp)
	t.Setenv("TEMP", workTmp)

	dbDir := t.TempDir()
	db, err := store.Open(filepath.Join(dbDir, "relay.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	// High enough throughput for test speed while enforcing bounded channel backpressure
	if _, err := db.UpdateRelaySettings(store.RelaySettings{
		RelayEnabled:          true,
		MaxConcurrentSessions: 16,
		MaxBytesPerSec:        64 * 1024 * 1024,
		GlobalMaxBytesPerSec:  256 * 1024 * 1024,
		IdleTimeoutSec:        30,
	}); err != nil {
		t.Fatalf("UpdateRelaySettings: %v", err)
	}

	tokens := staticValidator{}
	for i := 0; i < 4; i++ {
		tokens[fmt.Sprintf("sess-%d", i)] = fmt.Sprintf("tok-%d", i)
	}
	broker := relay.NewBroker(db, tokens)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/v1/ws/relay/{sessionId}", broker.ServeWS)
	srv := httptest.NewServer(mux)
	defer srv.Close()

	beforeWork := countFilesInDir(workTmp)
	beforeDB := countFilesInDir(dbDir)

	const streamSize = 4 * 1024 * 1024 // 4MB per concurrent stream
	const chunkSize = 64 * 1024

	var wg sync.WaitGroup
	errCh := make(chan error, 8)

	for i := 0; i < 4; i++ {
		idx := i
		sessionID := fmt.Sprintf("sess-%d", idx)
		token := fmt.Sprintf("tok-%d", idx)
		wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/api/v1/ws/relay/" + sessionID + "?token=" + token

		payload := make([]byte, streamSize)
		if _, err := rand.Read(payload); err != nil {
			t.Fatalf("rand.Read: %v", err)
		}
		wantSum := sha256.Sum256(payload)

		sender, _, err := websocket.DefaultDialer.Dial(wsURL+"&role=sender", nil)
		if err != nil {
			t.Fatalf("dial sender %d: %v", idx, err)
		}
		receiver, _, err := websocket.DefaultDialer.Dial(wsURL+"&role=receiver", nil)
		if err != nil {
			t.Fatalf("dial receiver %d: %v", idx, err)
		}

		wg.Add(2)
		go func() {
			defer wg.Done()
			defer sender.Close()
			for off := 0; off < len(payload); off += chunkSize {
				end := off + chunkSize
				if end > len(payload) {
					end = len(payload)
				}
				if err := sender.WriteMessage(websocket.BinaryMessage, payload[off:end]); err != nil {
					errCh <- fmt.Errorf("sender %d write at %d: %w", idx, off, err)
					return
				}
			}
			_ = sender.WriteMessage(websocket.TextMessage, []byte(`{"type":"EOF"}`))
		}()

		go func() {
			defer wg.Done()
			defer receiver.Close()
			var received bytes.Buffer
			paused := false
			for {
				_ = receiver.SetReadDeadline(time.Now().Add(15 * time.Second))
				mt, data, err := receiver.ReadMessage()
				if err != nil {
					errCh <- fmt.Errorf("receiver %d read: %w", idx, err)
					return
				}
				if mt == websocket.TextMessage && string(data) == `{"type":"EOF"}` {
					break
				}
				if mt == websocket.BinaryMessage {
					received.Write(data)
					// Deliberately stall consumer on stream 0 to verify bounded backpressure without OOM
					if idx == 0 && !paused && received.Len() >= 256*1024 {
						paused = true
						time.Sleep(300 * time.Millisecond)
					}
				}
			}
			gotSum := sha256.Sum256(received.Bytes())
			if gotSum != wantSum {
				errCh <- fmt.Errorf("receiver %d sha256 mismatch: len=%d", idx, received.Len())
			}
		}()
	}

	wg.Wait()
	close(errCh)
	for err := range errCh {
		t.Fatal(err)
	}

	// Wait briefly for cleanup goroutines
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if broker.Stats().ActiveSessions == 0 {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}

	stats := broker.Stats()
	if stats.ActiveSessions != 0 {
		t.Fatalf("expected 0 active sessions after disconnect, got %d", stats.ActiveSessions)
	}
	if stats.StoredUserBytes != 0 {
		t.Fatalf("expected StoredUserBytes == 0, got %d", stats.StoredUserBytes)
	}
	if stats.TotalForwardedBytes < int64(4*streamSize) {
		t.Fatalf("expected >= %d forwarded bytes, got %d", 4*streamSize, stats.TotalForwardedBytes)
	}

	afterWork := countFilesInDir(workTmp)
	afterDB := countFilesInDir(dbDir)
	if afterWork != beforeWork || afterDB != beforeDB {
		t.Fatalf("relay wrote files to disk! workTmp %d->%d, dbDir %d->%d", beforeWork, afterWork, beforeDB, afterDB)
	}
}

func TestRelayUnidirectionalExceedsIdleTimeoutAndWaitingCancel(t *testing.T) {
	db, err := store.Open(filepath.Join(t.TempDir(), "relay_uni.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	tokens := staticValidator{
		"uni-1":  "tok-uni-1",
		"wait-1": "tok-wait-1",
	}
	broker := relay.NewBroker(db, tokens)
	broker.ReloadSettings(store.RelaySettings{
		RelayEnabled:          true,
		MaxConcurrentSessions: 1,
		MaxBytesPerSec:        8 * 1024 * 1024,
		GlobalMaxBytesPerSec:  16 * 1024 * 1024,
		IdleTimeoutSec:        1,
	})
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/v1/ws/relay/{sessionId}", broker.ServeWS)
	srv := httptest.NewServer(mux)
	defer srv.Close()

	// 1. Waiting peer disconnects early -> slot must be released promptly (not stuck 30s)
	waitURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/api/v1/ws/relay/wait-1?token=tok-wait-1"
	lonely, _, err := websocket.DefaultDialer.Dial(waitURL, nil)
	if err != nil {
		t.Fatalf("dial lonely: %v", err)
	}
	_ = lonely.Close()
	time.Sleep(150 * time.Millisecond)

	// 2. Unidirectional transfer lasting 1.6s (> 1s idleTimeout) must complete cleanly
	uniURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/api/v1/ws/relay/uni-1?token=tok-uni-1"
	sender, _, err := websocket.DefaultDialer.Dial(uniURL, nil)
	if err != nil {
		t.Fatalf("dial sender: %v", err)
	}
	defer sender.Close()
	receiver, _, err := websocket.DefaultDialer.Dial(uniURL, nil)
	if err != nil {
		t.Fatalf("dial receiver: %v", err)
	}
	defer receiver.Close()

	const frames = 16
	errCh := make(chan error, 2)
	go func() {
		for i := 0; i < frames; i++ {
			if err := sender.WriteMessage(websocket.BinaryMessage, bytes.Repeat([]byte{byte(i)}, 1024)); err != nil {
				errCh <- fmt.Errorf("sender write %d: %w", i, err)
				return
			}
			time.Sleep(100 * time.Millisecond)
		}
		_ = sender.WriteMessage(websocket.TextMessage, []byte(`{"type":"DONE"}`))
		errCh <- nil
	}()
	go func() {
		count := 0
		for {
			_ = receiver.SetReadDeadline(time.Now().Add(4 * time.Second))
			mt, data, err := receiver.ReadMessage()
			if err != nil {
				errCh <- fmt.Errorf("receiver read at %d: %w", count, err)
				return
			}
			if mt == websocket.TextMessage && string(data) == `{"type":"DONE"}` {
				break
			}
			count++
		}
		if count != frames {
			errCh <- fmt.Errorf("expected %d frames, got %d", frames, count)
			return
		}
		errCh <- nil
	}()
	for i := 0; i < 2; i++ {
		if err := <-errCh; err != nil {
			t.Fatal(err)
		}
	}
}

func TestRelayKillSwitchAndDuplicateSessionGuard(t *testing.T) {
	db, err := store.Open(filepath.Join(t.TempDir(), "relay_kill.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	tokens := staticValidator{"ks-1": "tok-ks-1"}
	broker := relay.NewBroker(db, tokens)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/v1/ws/relay/{sessionId}", broker.ServeWS)
	srv := httptest.NewServer(mux)
	defer srv.Close()

	// 1. Disabling relay must reject new connections with 403 Forbidden
	broker.ReloadSettings(store.RelaySettings{
		RelayEnabled:          false,
		MaxConcurrentSessions: 64,
		MaxBytesPerSec:        8 * 1024 * 1024,
		GlobalMaxBytesPerSec:  16 * 1024 * 1024,
		IdleTimeoutSec:        30,
	})
	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/api/v1/ws/relay/ks-1?token=tok-ks-1"
	_, resp, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err == nil || resp == nil || resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 when relay disabled, got err=%v resp=%v", err, resp)
	}

	// 2. Re-enable relay, establish 1 active pipe, verify 2nd pipe on same sessionId gets 409 Conflict
	broker.ReloadSettings(store.RelaySettings{
		RelayEnabled:          true,
		MaxConcurrentSessions: 8,
		MaxBytesPerSec:        8 * 1024 * 1024,
		GlobalMaxBytesPerSec:  16 * 1024 * 1024,
		IdleTimeoutSec:        30,
	})
	c1, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("dial c1: %v", err)
	}
	defer c1.Close()
	c2, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("dial c2: %v", err)
	}
	defer c2.Close()

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) && broker.Stats().ActiveSessions == 0 {
		time.Sleep(15 * time.Millisecond)
	}
	if broker.Stats().ActiveSessions != 1 {
		t.Fatalf("expected 1 active session, got %d", broker.Stats().ActiveSessions)
	}

	_, respDup, errDup := websocket.DefaultDialer.Dial(wsURL, nil)
	if errDup == nil || respDup == nil || respDup.StatusCode != http.StatusConflict {
		t.Fatalf("expected 409 Conflict on duplicate active sessionId, got err=%v resp=%v", errDup, respDup)
	}

	// 3. Force disconnect via DisconnectSession must terminate active pipe cleanly
	if !broker.DisconnectSession("ks-1") {
		t.Fatalf("expected DisconnectSession(ks-1) to return true")
	}
	deadline = time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) && broker.Stats().ActiveSessions != 0 {
		time.Sleep(15 * time.Millisecond)
	}
	if broker.Stats().ActiveSessions != 0 {
		t.Fatalf("expected 0 active sessions after DisconnectSession, got %d", broker.Stats().ActiveSessions)
	}
}

func TestRelayLargeFrameAtMinRateDoesNotDeadlock(t *testing.T) {
	db, err := store.Open(filepath.Join(t.TempDir(), "relay_large_frame.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	tokens := staticValidator{"big-1": "tok-big-1"}
	broker := relay.NewBroker(db, tokens)
	// Minimum rate (64 KB/s) with a 384 KB frame (> old 256 KB burst) must NOT deadlock
	broker.ReloadSettings(store.RelaySettings{
		RelayEnabled:          true,
		MaxConcurrentSessions: 4,
		MaxBytesPerSec:        64 * 1024,
		GlobalMaxBytesPerSec:  64 * 1024,
		IdleTimeoutSec:        10,
	})
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/v1/ws/relay/{sessionId}", broker.ServeWS)
	srv := httptest.NewServer(mux)
	defer srv.Close()

	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/api/v1/ws/relay/big-1?token=tok-big-1"
	sender, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("dial sender: %v", err)
	}
	defer sender.Close()
	receiver, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("dial receiver: %v", err)
	}
	defer receiver.Close()

	bigPayload := bytes.Repeat([]byte("A"), 384*1024)
	if err := sender.WriteMessage(websocket.BinaryMessage, bigPayload); err != nil {
		t.Fatalf("write big frame: %v", err)
	}
	_ = receiver.SetReadDeadline(time.Now().Add(3 * time.Second))
	mt, got, err := receiver.ReadMessage()
	if err != nil {
		t.Fatalf("expected 384KB frame at 64KB/s rate without deadlock, got err=%v", err)
	}
	if mt != websocket.BinaryMessage || len(got) != len(bigPayload) {
		t.Fatalf("unexpected frame type=%d len=%d", mt, len(got))
	}
}
