# 流匣（LiuXia）

开源、无广告、零落盘隐私保护的**跨端高速文件互传与手机深度本地文件处理工作站**。

电脑或手机浏览器直接打开官网，即可与安装「流匣」的安卓设备局域网满速互传相册、视频、音频、文档、已安装应用 APK 与文字；跨网络时自动降级为服务器**纯内存零落盘流式加密转发**（服务器硬盘 0 字节存留用户文件）；手机端内置自研计算视觉文档扫描、双层 PDF、按需离线 OCR、Media3 硬件音视频工坊与 AES-256-GCM 跨端加密保险箱。

## 核心亮点

- **零安装跨端互传（电脑/移动官网 ↔ 安卓 App）**：
  - 同局域网通过轻量信令自动发现，建立 **WebRTC DataChannel** 端到端加密直连（0 字节经过服务器）；
  - 跨网或隔离 Wi-Fi 自动切换 Go 服务端**纯内存有界背压流式转发**（每方向 ≤ 2 MB 内存上限，0 字节落盘）+ ECDH P-256 / AES-256-GCM 应用层端到端加密；
  - 纯断网内置手机端本地 HTTP 兜底服务；
  - 接收端强制弹出**确认保存弹窗**、支持**自选保存目录**（Android SAF / 桌面 File System Access API）与**双档删除清理开关**。
- **安卓全原生深度本地处理（绝不越用越大）**：
  - **酷安同源液态玻璃悬浮底栏**：基于 `Kyant0/AndroidLiquidGlass` (`io.github.kyant0:backdrop:2.0.2`) 对齐 iOS 26/27 液态玻璃质感（Android 13+ AGSL 实时折射，低版本优雅降级）；
  - **纯 Kotlin 计算视觉文档扫描**：Sobel + Otsu 边缘检测、8 自由度单应性透视拉正、积分图去阴影与 Sauvola 黑白增强、隐私打码、防盗平铺水印、彻底去 EXIF 与按体积二分压图；
  - **PDF 引擎与按需离线 OCR**：`PDFBox-Android` 合并/拆分/重排/手写签章/AES-256 加密/双层可搜索 PDF；`Tesseract4Android` 语言包绝不打进 APK，按需从后台下载校验并支持在「存储空间治理」中一键卸载；
  - **Media3 硬件音视频工坊**：按目标体积反推码率压缩、帧级时间轴裁剪、提取纯音频、消除原声、纯 Kotlin LZW 视频转 GIF，支持后台机型云控降级；
  - **跨端加密保险箱（`.lxvault`）**：PBKDF2-HMAC-SHA256 + 64KB 分块 AES-256-GCM，手机与网页端 100% 离线互通（共享黄金测试向量验证），并内置防 Zip Slip 安全压缩解压、哈希校验与离线二维码。
- **生产级服务端与大厂风双端官网 + 独立管理后台**：
  - Go 1.26+ 单二进制 + 纯 Go SQLite（WAL 模式，无 CGO），1C1G 服务器轻松部署；
  - 电脑端 + 移动端双适配纯中文极简官网（无 AI 发光风、无装饰性英文小字，含微信/QQ 内置浏览器下载引导）；
  - `/admin` 独立管理后台：按 ABI 灰度发布与强制更新、APK SHA-256 自动校验、按需资源包下发、机型云控降级、零落盘流控热更新与脱敏诊断审计。

## 仓库结构

- `server/` — Go 1.26+ 零落盘服务端与全部公开/客户端/后台 API
- `web/` — TypeScript + React + Vite 双端官网、网页互传工作台、离线 `.lxvault` 与 `/admin` 后台
- `android/` — 多模块 Gradle Kotlin DSL 原生安卓工程（`:app`, `:core:*`, `:feature:*`）
- `deploy/` — Docker Compose + Caddy 自动 HTTPS、单二进制 + systemd + Nginx 自部署套件与中文指南
- `docs/` — 设计文档、架构说明、传输协议规范与跨语言加密黄金测试向量

## 本地构建与全量测试

### 1. 服务端（Go）
```bash
cd server
go test -v ./...
```

### 2. 官网与管理后台（Web）
```bash
cd web
npm install
npm test
npm run build
```

### 3. 安卓客户端（Android）
```bash
cd android
./gradlew testDebugUnitTest assembleDebug assembleRelease
```

### 4. 部署到自有服务器
详细步骤见 [deploy/README.md](deploy/README.md)。

## 开源协议

本项目基于 [Apache License 2.0](LICENSE) 开源，第三方依赖清单与协议声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
