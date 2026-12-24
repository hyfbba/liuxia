package config

import (
	"crypto/rand"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
)

type Config struct {
	Addr          string
	DataDir       string
	WebDir        string
	AdminUser     string
	AdminPassword string
	SessionSecret []byte
	SignalSalt    []byte
	TrustProxy    bool
	PublicOrigin  string
}

func Load() (Config, error) {
	addr := envOr("LIUXIA_ADDR", ":8080")
	dataDir := envOr("LIUXIA_DATA_DIR", "./data")
	webDir := envOr("LIUXIA_WEB_DIR", "../web/dist")
	adminUser := envOr("LIUXIA_ADMIN_USER", "admin")
	adminPassword := os.Getenv("LIUXIA_ADMIN_PASSWORD")
	trustProxy := strings.EqualFold(os.Getenv("LIUXIA_TRUST_PROXY"), "true") || os.Getenv("LIUXIA_TRUST_PROXY") == "1"
	publicOrigin := strings.TrimRight(os.Getenv("LIUXIA_PUBLIC_ORIGIN"), "/")

	for _, sub := range []string{"", "releases", "resources"} {
		dir := filepath.Join(dataDir, sub)
		if err := os.MkdirAll(dir, 0o750); err != nil {
			return Config{}, err
		}
	}

	secret, err := loadOrGenerateSecret(os.Getenv("LIUXIA_SESSION_SECRET"), filepath.Join(dataDir, ".session_secret"))
	if err != nil {
		return Config{}, err
	}
	salt, err := loadOrGenerateSecret(os.Getenv("LIUXIA_SIGNAL_SALT"), filepath.Join(dataDir, ".signal_salt"))
	if err != nil {
		return Config{}, err
	}

	return Config{
		Addr:          addr,
		DataDir:       dataDir,
		WebDir:        webDir,
		AdminUser:     adminUser,
		AdminPassword: adminPassword,
		SessionSecret: secret,
		SignalSalt:    salt,
		TrustProxy:    trustProxy,
		PublicOrigin:  publicOrigin,
	}, nil
}

func envOr(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func loadOrGenerateSecret(envVal, filePath string) ([]byte, error) {
	if strings.TrimSpace(envVal) != "" {
		return []byte(envVal), nil
	}
	if raw, err := os.ReadFile(filePath); err == nil && len(strings.TrimSpace(string(raw))) >= 32 {
		return []byte(strings.TrimSpace(string(raw))), nil
	}
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return nil, err
	}
	encoded := hex.EncodeToString(buf)
	if err := os.WriteFile(filePath, []byte(encoded), 0o600); err != nil {
		return nil, err
	}
	return []byte(encoded), nil
}
