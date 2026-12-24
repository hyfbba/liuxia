#!/usr/bin/env bash
set -euo pipefail

# 流匣单二进制 + systemd 一键部署脚本（适用于 1C1G / 2C4G Linux 服务器）
INSTALL_DIR="/opt/liuxia"

if [ ! -f "./liuxia-server" ] || [ ! -d "./web" ]; then
  echo "请先将编译好的 liuxia-server 二进制与 web 静态目录放到当前目录再执行。"
  exit 1
fi

id -u liuxia >/dev/null 2>&1 || sudo useradd -r -s /sbin/nologin liuxia
sudo mkdir -p "$INSTALL_DIR/data" "$INSTALL_DIR/web"
sudo cp ./liuxia-server "$INSTALL_DIR/liuxia-server"
sudo chmod +x "$INSTALL_DIR/liuxia-server"
sudo rm -rf "$INSTALL_DIR/web" && sudo cp -r ./web "$INSTALL_DIR/web"

if [ ! -f "$INSTALL_DIR/.env" ]; then
  cat <<'EOF' | sudo tee "$INSTALL_DIR/.env" >/dev/null
LIUXIA_ADDR=127.0.0.1:8080
LIUXIA_DATA_DIR=/opt/liuxia/data
LIUXIA_WEB_DIR=/opt/liuxia/web
LIUXIA_ADMIN_USER=admin
# 留空时首次启动将自动生成 24 位随机强密码并输出至 systemd 日志（journalctl -u liuxia）
LIUXIA_ADMIN_PASSWORD=
LIUXIA_TRUST_PROXY=true
LIUXIA_PUBLIC_ORIGIN=https://你的域名
EOF
  sudo chmod 600 "$INSTALL_DIR/.env"
  echo "已生成 $INSTALL_DIR/.env（首次启动将自动生成随机高强度管理员密码，可通过 journalctl -u liuxia 查看）。"
fi

sudo chown -R liuxia:liuxia "$INSTALL_DIR"
sudo cp ./liuxia.service /etc/systemd/system/liuxia.service
sudo systemctl daemon-reload
sudo systemctl enable --now liuxia
sudo systemctl status liuxia --no-pager
