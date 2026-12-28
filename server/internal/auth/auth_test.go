package auth_test

import (
	"context"
	"path/filepath"
	"testing"

	"github.com/liuxia/server/internal/auth"
	"github.com/liuxia/server/internal/store"
)

func TestEnsureAdminGeneratesStrongRandomPasswordAndBcryptHash(t *testing.T) {
	db, err := store.Open(filepath.Join(t.TempDir(), "auth.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	mgr := auth.NewManager(db, []byte("test-session-secret-32-bytes-long!!"))
	generated, created, err := mgr.EnsureAdmin(context.Background(), "admin", "")
	if err != nil {
		t.Fatalf("EnsureAdmin: %v", err)
	}
	if !created {
		t.Fatalf("expected admin to be created")
	}
	if len(generated) < 20 {
		t.Fatalf("expected generated password length >= 20, got %d", len(generated))
	}

	var hash string
	if err := db.SQL().QueryRow("SELECT password_hash FROM admin_users WHERE username='admin';").Scan(&hash); err != nil {
		t.Fatalf("query password_hash: %v", err)
	}
	if hash == generated || len(hash) < 50 {
		t.Fatalf("expected bcrypt hash in database, got %q", hash)
	}

	token, err := mgr.Login(context.Background(), "admin", generated, "127.0.0.1")
	if err != nil {
		t.Fatalf("Login with generated password failed: %v", err)
	}
	user, err := mgr.VerifySession(token)
	if err != nil || user != "admin" {
		t.Fatalf("VerifySession expected admin, got user=%q err=%v", user, err)
	}
}

func TestLoginRateLimitBlocksAfterFiveFailures(t *testing.T) {
	db, err := store.Open(filepath.Join(t.TempDir(), "rate.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	mgr := auth.NewManager(db, []byte("test-session-secret-32-bytes-long!!"))
	if _, _, err := mgr.EnsureAdmin(context.Background(), "admin", "StrongPass!2026#99"); err != nil {
		t.Fatalf("EnsureAdmin: %v", err)
	}

	for i := 0; i < 5; i++ {
		_, err := mgr.Login(context.Background(), "admin", "wrong-password", "203.0.113.10")
		if err != auth.ErrInvalidCredentials {
			t.Fatalf("attempt %d: expected ErrInvalidCredentials, got %v", i+1, err)
		}
	}

	_, err = mgr.Login(context.Background(), "admin", "StrongPass!2026#99", "203.0.113.10")
	if err != auth.ErrRateLimited {
		t.Fatalf("6th attempt: expected ErrRateLimited, got %v", err)
	}
}

func TestUpdateCredentialsChangesUsernameAndPasswordAndRevokesOldSession(t *testing.T) {
	db, err := store.Open(filepath.Join(t.TempDir(), "creds.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	mgr := auth.NewManager(db, []byte("test-session-secret-32-bytes-long!!"))
	if _, _, err := mgr.EnsureAdmin(context.Background(), "admin", "OldStrongPass#2026"); err != nil {
		t.Fatalf("EnsureAdmin: %v", err)
	}
	oldToken, err := mgr.Login(context.Background(), "admin", "OldStrongPass#2026", "127.0.0.1")
	if err != nil {
		t.Fatalf("Login: %v", err)
	}

	// Wrong current password must fail
	if _, _, err := mgr.UpdateCredentials(context.Background(), "admin", "wrong", "boss_admin", "NewPass#9999", oldToken, "127.0.0.1"); err != auth.ErrInvalidCredentials {
		t.Fatalf("expected ErrInvalidCredentials, got %v", err)
	}

	// Valid update rotates username, password, and revokes old session
	newToken, finalUser, err := mgr.UpdateCredentials(context.Background(), "admin", "OldStrongPass#2026", "boss_admin", "NewPass#9999", oldToken, "127.0.0.1")
	if err != nil {
		t.Fatalf("UpdateCredentials: %v", err)
	}
	if finalUser != "boss_admin" {
		t.Fatalf("expected boss_admin, got %q", finalUser)
	}
	if _, err := mgr.VerifySession(oldToken); err == nil {
		t.Fatalf("old token should be revoked after credential update")
	}
	verifiedUser, err := mgr.VerifySession(newToken)
	if err != nil || verifiedUser != "boss_admin" {
		t.Fatalf("new token invalid: user=%q err=%v", verifiedUser, err)
	}
	if _, err := mgr.Login(context.Background(), "boss_admin", "NewPass#9999", "127.0.0.1"); err != nil {
		t.Fatalf("login with new credentials failed: %v", err)
	}
	// EnsureAdmin must NOT recreate a duplicate "admin" account after rename
	_, recreated, err := mgr.EnsureAdmin(context.Background(), "admin", "")
	if err != nil || recreated {
		t.Fatalf("EnsureAdmin should not recreate admin after rename, recreated=%v err=%v", recreated, err)
	}
}

func TestRevokeOtherSessionsAndSessionInfo(t *testing.T) {
	db, err := store.Open(filepath.Join(t.TempDir(), "sessions.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer func() {
		_, _ = db.SQL().Exec(`PRAGMA wal_checkpoint(TRUNCATE);`)
		_, _ = db.SQL().Exec(`PRAGMA journal_mode=DELETE;`)
		_ = db.Close()
	}()

	mgr := auth.NewManager(db, []byte("test-session-secret-32-bytes-long!!"))
	if _, _, err := mgr.EnsureAdmin(context.Background(), "admin", "StrongPass#2026!"); err != nil {
		t.Fatalf("EnsureAdmin: %v", err)
	}

	tokA, err := mgr.Login(context.Background(), "admin", "StrongPass#2026!", "10.0.0.1")
	if err != nil {
		t.Fatalf("login A: %v", err)
	}
	tokB, err := mgr.Login(context.Background(), "admin", "StrongPass#2026!", "10.0.0.2")
	if err != nil {
		t.Fatalf("login B: %v", err)
	}
	if _, err := mgr.VerifySession(tokA); err != nil {
		t.Fatalf("tokA should be valid: %v", err)
	}
	if _, err := mgr.VerifySession(tokB); err != nil {
		t.Fatalf("tokB should be valid: %v", err)
	}

	infoBefore, err := mgr.SessionInfo(context.Background(), "admin")
	if err != nil {
		t.Fatalf("SessionInfo before: %v", err)
	}
	if infoBefore.ActiveCount < 2 {
		t.Fatalf("expected activeCount >= 2, got %+v", infoBefore)
	}

	freshA, newVer, err := mgr.RevokeOtherSessions(context.Background(), "admin", tokA, "10.0.0.1")
	if err != nil {
		t.Fatalf("RevokeOtherSessions: %v", err)
	}
	if newVer <= infoBefore.TokenVersion {
		t.Fatalf("expected tokenVersion incremented, before=%d after=%d", infoBefore.TokenVersion, newVer)
	}
	if _, err := mgr.VerifySession(tokB); err == nil {
		t.Fatalf("expected tokB to be invalidated after RevokeOtherSessions")
	}
	if user, err := mgr.VerifySession(freshA); err != nil || user != "admin" {
		t.Fatalf("expected freshA valid for admin, got user=%q err=%v", user, err)
	}
}
