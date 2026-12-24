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

	"github.com/liuxia/server/internal/auth"
	"github.com/liuxia/server/internal/config"
	"github.com/liuxia/server/internal/httpapi"
	"github.com/liuxia/server/internal/store"
)

func main() {
	cfg, err := config.Load()
	if err != nil {
		log.Fatalf("load config: %v", err)
	}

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

	handler := httpapi.NewHandler(httpapi.Deps{
		Config: cfg,
		DB:     db,
		Auth:   authMgr,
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
