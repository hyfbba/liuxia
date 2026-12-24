# 流匣服务端自主部署指南

流匣服务端为**零落盘流式架构**，采用单二进制 Go 服务 + 内嵌 SQLite（WAL 模式），无需安装 MySQL 或 Redis，普通 **1 核 1G / 2 核 4G Linux 服务器**即可长期稳定运行。

> **重要提示**：浏览器 WebRTC 局域网直连与桌面端保存目录选择依赖安全上下文（`https://`），生产环境请务必配置 HTTPS（推荐使用下方 Caddy 自动签发免费证书）。

## 方式一：Docker Compose + Caddy 自动 HTTPS（最省心）

1. 在服务器的 `deploy/` 目录创建 `.env`：

```env
LIUXIA_DOMAIN=your-domain.com
LIUXIA_ADMIN_USER=admin
LIUXIA_ADMIN_PASSWORD=你的高强度密码
```

2. 启动服务：

```bash
cd deploy
docker compose up -d --build
```

3. 打开 `https://your-domain.com` 即可访问官网与网页互传工作台，访问 `https://your-domain.com/admin` 登录管理后台上传发布 APK。

## 方式二：单二进制 + systemd + Nginx / Caddy（最省内存）

1. 在本地交叉编译 Linux 静态二进制与前端产物：

```powershell
Set-Location web; npm ci; npm run build
Set-Location ..\server
$env:CGO_ENABLED="0"; $env:GOOS="linux"; $env:GOARCH="amd64"
go build -trimpath -ldflags="-s -w" -o ..\deploy\liuxia-server .\cmd\liuxia-server
```

2. 将 `deploy/liuxia-server`、`web/dist`（重命名为 `web`）、`deploy/liuxia.service` 与 `deploy/deploy.sh` 上传到服务器同一目录，执行 `bash deploy.sh`。
3. 参考 `deploy/nginx.conf.example` 或 `deploy/Caddyfile` 配置 HTTPS 反向代理（注意关闭 `proxy_buffering` 并开启 WebSocket Upgrade）。
