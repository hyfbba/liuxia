package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/liuxia/server/internal/alerts"
	"github.com/liuxia/server/internal/analytics"
	"github.com/liuxia/server/internal/announcements"
	"github.com/liuxia/server/internal/auth"
	"github.com/liuxia/server/internal/cloudcfg"
	"github.com/liuxia/server/internal/config"
	"github.com/liuxia/server/internal/feedback"
	"github.com/liuxia/server/internal/httpapi"
	"github.com/liuxia/server/internal/relay"
	"github.com/liuxia/server/internal/release"
	"github.com/liuxia/server/internal/resources"
	"github.com/liuxia/server/internal/security"
	"github.com/liuxia/server/internal/signaling"
	"github.com/liuxia/server/internal/store"
	"github.com/liuxia/server/internal/sysmon"
	"github.com/liuxia/server/internal/telemetry"
)

func main() {
	cfg, err := config.Load()
	if err != nil {
		log.Fatalf("load config: %v", err)
	}

	tmpDir := filepath.Join(cfg.DataDir, "tmp")
	if err := os.MkdirAll(tmpDir, 0o750); err == nil {
		_ = os.Setenv("TMPDIR", tmpDir)
		sweepTempDir(tmpDir)
	}
	sweepUploadingFiles(filepath.Join(cfg.DataDir, "releases"))
	sweepUploadingFiles(filepath.Join(cfg.DataDir, "resources"))

	db, err := store.Open(filepath.Join(cfg.DataDir, "liuxia.db"))
	if err != nil {
		log.Fatalf("open database: %v", err)
	}
	defer db.Close()

	authMgr := auth.NewManager(db, cfg.SessionSecret)
	generatedPwd, created, err := authMgr.EnsureAdmin(context.Background(), cfg.AdminUser, cfg.AdminPassword)
	if err != nil {
		log.Fatalf("ensure admin: %v", err)
	}
	if created && cfg.AdminPassword == "" {
		log.Printf("首次启动已自动生成管理员账号 [%s] 的随机初始密码（仅显示一次）：%s", cfg.AdminUser, generatedPwd)
	}

	sigHub := signaling.NewHub(cfg.SignalSalt, cfg.TrustProxy)
	relayBroker := relay.NewBroker(db, sigHub)
	relSvc := release.NewService(db, filepath.Join(cfg.DataDir, "releases"))
	resSvc := resources.NewService(db, filepath.Join(cfg.DataDir, "resources"))
	cfgSvc := cloudcfg.NewService(db)
	telSvc := telemetry.NewService(db)
	analyticsSvc := analytics.NewService(db)
	annSvc := announcements.NewService(db)
	fbSvc := feedback.NewService(db)
	blSvc := security.NewBlocklistService(db)
	alertSvc := alerts.NewService(db)
	sysMon := sysmon.NewMonitor(cfg.DataDir, "bbaai.top")

	go func() {
		ticker := time.NewTicker(6 * time.Hour)
		defer ticker.Stop()
		for range ticker.C {
			if cfgRet, err := db.GetRetentionSettings(); err == nil && cfgRet.AutoEnabled {
				ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
				_, _ = db.PruneOldData(ctx)
				cancel()
			}
		}
	}()

	handler := httpapi.NewHandler(httpapi.Deps{
		Config:        cfg,
		DB:            db,
		Auth:          authMgr,
		Signaling:     sigHub,
		Relay:         relayBroker,
		Releases:      relSvc,
		Resources:     resSvc,
		CloudCfg:      cfgSvc,
		Telemetry:     telSvc,
		Analytics:     analyticsSvc,
		Announcements: annSvc,
		Feedback:      fbSvc,
		Blocklist:     blSvc,
		Alerts:        alertSvc,
		SysMon:        sysMon,
		StartedAt:     time.Now(),
	})

	srv := &http.Server{
		Addr:              cfg.Addr,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
	}

	go func() {
		log.Printf("流匣服务端已启动，监听地址：%s（零落盘流式架构）", cfg.Addr)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("listen: %v", err)
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	<-stop

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = srv.Shutdown(ctx)
}

func sweepTempDir(dir string) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	for _, e := range entries {
		_ = os.RemoveAll(filepath.Join(dir, e.Name()))
	}
}

func sweepUploadingFiles(dir string) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	for _, e := range entries {
		if !e.IsDir() && filepath.Ext(e.Name()) == ".uploading" {
			_ = os.Remove(filepath.Join(dir, e.Name()))
		}
	}
}
