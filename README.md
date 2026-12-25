# 流匣（LiuXia）

<p align="center">
  <strong>开源、无广告、零落盘隐私保护的跨端局域网高速互传与安卓全能本地文件处理工作站</strong>
</p>

<p align="center">
  <a href="https://bbaai.top"><strong>在线官网与网页互传：https://bbaai.top</strong></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Live%20Demo-bbaai.top-0672BE?style=flat-square" alt="Live Demo" />
  <img src="https://img.shields.io/badge/Go-1.26+-00ADD8?style=flat-square&logo=go&logoColor=white" alt="Go" />
  <img src="https://img.shields.io/badge/React-19%20%2B%20TypeScript-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React" />
  <img src="https://img.shields.io/badge/Android-Kotlin%20%2B%20Compose-3DDC84?style=flat-square&logo=android&logoColor=white" alt="Android" />
  <img src="https://img.shields.io/badge/License-Apache%202.0-blue?style=flat-square" alt="Apache 2.0" />
</p>

---

## 项目简介

**流匣（LiuXia）** 是一套包含 **Go 零落盘服务端**、**React + TypeScript 双端官网与云控运维后台**、以及 **Kotlin + Jetpack Compose 8 模块化安卓客户端** 的全栈开源项目，已部署于阿里云生产环境运行（[https://bbaai.top](https://bbaai.top)）。

- **电脑 / 手机浏览器打开官网即用**：无需在电脑端安装任何客户端，打开网页即可与同局域网安卓设备建立 **4 通道并行 WebRTC DataChannel** 直连，千兆内网零云端流量高速互传照片、视频、音频、文档、已安装 APK 与剪贴板文字。
- **服务端用户文件 0 字节落盘**：跨网或隔离 Wi-Fi 自动切换至 Go 服务端**纯内存有界背压流式转发** + **ECDH P-256 / AES-256-GCM** 端到端加密，服务器磁盘始终保持 **0 字节用户文件存留**；断网环境下自动启用手机端内置 `OfflineLanHttpServer` 局域网直传。
- **全本地端侧文件工坊（绝不越用越大）**：安卓端内置计算视觉文档扫描、多模板防盗水印与马赛克、PDF 合并拆分与离线 OCR、Media3 音视频压缩裁剪转 GIF、以及与网页端离线互通的 `.lxvault` AES-256-GCM 加密保险箱，并配套缓存回收与旧安装包自动清理治理。

---

## 系统架构

```mermaid
flowchart LR
    subgraph Android["Android 客户端 (Kotlin / Compose · 8 模块)"]
        A1["液态玻璃悬浮底栏 & 多主题 HSL"]
        A2["4 通道 WebRTC / 局域网 HTTP 兜底"]
        A3["文档扫描 / PDF / 离线 OCR / Media3 / .lxvault"]
    end

    subgraph Web["双端官网 & 运维后台 (React 19 / TypeScript / Vite)"]
        W1["电脑 / 手机网页互传工作台"]
        W2["离线 .lxvault 加解密"]
        W3["/admin 云控运维与数据大盘"]
    end

    subgraph Server["Go 1.26 零落盘服务端 (SQLite WAL + Nginx HTTPS)"]
        S1["WebSocket 信令中心 (clientId 去重)"]
        S2["纯内存有界背压 E2EE 转发 (0 字节落盘)"]
        S3["Geo-IP 访客统计 / 脱敏日志聚类 / 双 ABI 灰度发版 / 全局公告"]
    end

    A2 <== "同网 4 通道 WebRTC P2P 直连 (0 云端流量)" ==> W1
    A2 -. "轻量信令 / 跨网纯内存 E2EE 转发" .-> S1
    W1 -. "轻量信令 / 跨网纯内存 E2EE 转发" .-> S1
    S1 --- S2
    A1 -- "版本检查 / 公告同步 / 脱敏诊断上报" --> S3
    W3 -- "灰度发布 / 机型云控 / 日志解析" --> S3
```

---

## 核心特性

### 1. 跨端高速互传（电脑/手机网页 ↔ 安卓端）
- **4 通道并行 WebRTC DataChannel**：同局域网自动发现配对，支持 128 KB 二进制分帧与 8 MB 背压窗口，过滤虚拟代理网段（`198.18.0.0/15`）避免误绕公网，真正零服务器流量直连。
- **零落盘纯内存 E2EE 转发**：跨网段自动切换 Go 纯内存流式管道（0 字节磁盘写入），配合 ECDH P-256 + AES-256-GCM 应用层加密与流式 SHA-256 完整性校验。
- **内置离线局域网兜底**：纯局域网/热点无公网时，安卓端启动内置 HTTP 服务，电脑扫码或输入内网地址即可双向互传。
- **传输安全与存储治理**：接收端强制弹出**确认保存弹窗**，支持自选保存目录（Android SAF / 桌面 File System Access API）与保存后清理开关。

### 2. 安卓原生客户端（8 模块 Clean Architecture · Android 16 适配）
- **3 层光学液态玻璃底部导航栏**：参考 iOS 26/27 液态玻璃折射质感，采用零协程同步手势追踪，消除 240Hz–480Hz 高刷屏拖动卡顿与乱跳；内置 6 套精选主题与自定义 HSL 配色引擎。
- **纯本地文档扫描与隐私处理**：自研降采样去阴影与 8 自由度透视矫正管线（峰值内存 < 2 MB）、多模板/自定义平铺防盗水印、局部马赛克、彻底清除 EXIF 元数据。
- **PDF 引擎与按需离线 OCR**：支持 PDF 合并、拆分、重排、手写签章、加密与双层可搜索 PDF；`Tesseract` 离线语言包按需下载并可随时一键卸载。
- **Media3 音视频工坊**：目标体积反推码率压缩、精准裁剪、提取音频/消除原声、流式 LZW 视频转 GIF。
- **跨端 `.lxvault` 加密保险箱**：PBKDF2-HMAC-SHA256 + 64 KB 分块 AES-256-GCM，手机端与网页端 100% 离线互通（共享黄金测试向量），另附防 Zip Slip 安全压缩解压、SHA-256 校验与 CameraX 二维码扫描。
- **防膨胀与高速自更新**：4 线程 HTTP Range (206) 分段并发更新 + SHA-256 校验，启动自动清理过期安装包与超限缓存。

### 3. Go 后端与 `/admin` 一体化云控运维后台
- **单二进制轻量部署**：Go 1.26+ + 纯 Go SQLite（WAL 模式，无 CGO），配合 Nginx（HTTPS / HTTP2 / WebSocket 反代）与 systemd，1C1G 服务器即可稳定承载。
- **实时观测与地域分布**：统计累计 UV / DAU / WAU、终端占比、每日趋势与 Geo-IP 归属省份分布，支持一键按条件清理历史记录。
- **智能脱敏日志解析**：客户端上传前自动抹除路径/IP/敏感字段，后台按异常堆栈指纹自动聚类并定位问题模块。
- **版本发布与运营控制**：双 ABI（`arm64-v8a` / `armeabi-v7a`）安装包上传与 SHA-256 自动计算、灰度发布、强制更新、全局公告实时推送与机型云控降级策略。

---

## 仓库目录结构

```text
liuxia/
├── android/                 # Android 原生多模块工程 (Kotlin + Jetpack Compose)
│   ├── app/                 # 主壳、导航、多主题、OTA 自更新、个人中心与使用指南
│   ├── core/
│   │   ├── common/          # 任务管线、流式 SHA-256、公共目录存储与防膨胀治理
│   │   ├── network/         # API 客户端、WebSocket 信令、脱敏器与端点管理
│   │   └── ui/              # 3 层液态玻璃底栏、多主题 HSL 配色与通用组件
│   └── feature/
│       ├── transfer/        # 4 通道 WebRTC、纯内存 E2EE 转发、内置局域网 HTTP
│       ├── docscan/         # 文档扫描 CV、水印/马赛克、PDF 引擎与离线 OCR
│       ├── media/           # Media3 视频转码裁剪与流式 GIF 编码
│       └── vault/           # .lxvault 加密箱、安全 ZIP、哈希与二维码工具
├── server/                  # Go 1.26+ 零落盘服务端（信令、转发、统计、云控 API）
├── web/                     # React 19 + TypeScript + Vite 双端官网、网页互传与 /admin 后台
├── deploy/                  # Docker Compose / Caddy / Nginx / systemd 部署套件与文档
├── docs/                    # 系统架构说明、传输协议规范与跨端加密黄金测试向量
└── .github/workflows/       # GitHub Actions 三端自动化构建与测试流水线
```

---

## 本地开发与测试

### 1. 服务端（Go 1.26+）
```bash
cd server
go test -race -v ./...
go run ./cmd/liuxia-server
```

### 2. 双端官网与管理后台（Node.js 20+）
```bash
cd web
npm ci
npm test
npm run dev
# 生产构建
npm run build
```

### 3. 安卓客户端（JDK 21 + Android SDK）
```bash
cd android
./gradlew testDebugUnitTest assembleDebug
# 双 ABI 精简正式包（通过环境变量注入签名配置，切勿将 keystore 提交至仓库）
./gradlew assembleRelease
```

### 4. 自有服务器部署
支持 **Docker Compose + Caddy 自动 HTTPS** 或 **单二进制 + Nginx + systemd**，详见部署文档：[deploy/README.md](deploy/README.md)。

---

## 开源协议与致谢

- 本项目基于 [Apache License 2.0](LICENSE) 开源。
- 第三方开源依赖清单与许可证声明详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
