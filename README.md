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

- **电脑 / 手机浏览器打开官网即用**：无需在电脑端安装任何客户端，打开网页即可与同局域网安卓设备建立 **WebRTC DataChannel（4 路可靠无序并发通道 + 16 KB 最优分片 + 全通道排空背压）** 直连，并支持**一键拉起千兆原生 TCP 纯内网直连工作台（50~100+ MB/s）**，零云端流量高速互传几百 MB / GB 级照片、视频、音频、文档、完整 Split APK（`.apks`）与剪贴板文字。
- **严格零服务器流量与零落盘**：默认开启「严格仅局域网直连」，未获用户手动授权绝不触发服务器中继；管理后台内置**全服跨网中继总闸**与实时会话强断。确需跨网时才按需启用 Go 服务端**纯内存有界背压流式转发** + **ECDH P-256 / AES-256-GCM** 端到端加密（0 字节磁盘留存）；同 Wi-Fi 下也可一键开启手机端内置 `OfflineLanHttpServer`（支持 HTTP Range 206 断点续传与纯内网剪贴板同步）。
- **全本地端侧文件工坊（绝不越用越大）**：安卓端内置低内存文档扫描（4× 降采样去阴影与 Sauvola 二值化）、多模板防盗水印与马赛克、PDF 合并/拆分/多页签章/离线 OCR、Media3 硬件视频压缩裁剪转 GIF、以及与网页端离线互通的 `.lxvault` AES-256-GCM 加密箱、Wi-Fi 二维码、预期哈希比对器与系统分享接管；网页端同步内置本地图片压缩去定位、流式 SHA-256 核对器与离线证件水印工作台。

---

## 系统架构

```mermaid
flowchart LR
    subgraph Android["Android 客户端 (Kotlin / Compose · 8 模块)"]
        A1["液态玻璃悬浮底栏 & 多主题 HSL & 系统分享接管"]
        A2["4 通道无阻塞 WebRTC / 一键千兆原生 TCP"]
        A3["文档扫描 / PDF / 离线 OCR / Media3 / .lxvault"]
    end

    subgraph Web["双端官网 & 运维后台 (React 19 / TypeScript / Vite)"]
        W1["电脑 / 手机网页互传工作台"]
        W2["离线 .lxvault / 水印 / 图片压缩去定位 / 哈希核对"]
        W3["/admin 云控运维与中继总闸大盘"]
    end

    subgraph Server["Go 1.26 零落盘服务端 (SQLite WAL + Nginx HTTPS)"]
        S1["WebSocket 信令中心 (clientId 去重 + 4001 互踢)"]
        S2["纯内存有界背压 E2EE 转发 (全服总闸 + 0 字节落盘)"]
        S3["Geo-IP 访客统计 / 脱敏日志聚类 / 双 ABI 灰度发版 / 全局公告"]
    end

    A2 <== "同网 WebRTC P2P 直连 (0 云端流量)" ==> W1
    A2 -. "轻量信令 / 跨网纯内存 E2EE 转发" .-> S1
    W1 -. "轻量信令 / 跨网纯内存 E2EE 转发" .-> S1
    S1 --- S2
    A1 -- "版本检查 / 公告同步 / 脱敏诊断上报" --> S3
    W3 -- "灰度发布 / 机型云控 / 日志解析" --> S3
```

---

## 核心特性

### 1. 跨端高速互传（电脑/手机网页 ↔ 安卓端）
- **4 通道无阻塞 WebRTC + 一键千兆原生 TCP 双引擎**：控制/数据通道分离，4 路可靠无序 SCTP 数据通道搭配 16 KB 黄金分片消除 Wi-Fi 单包丢包队头阻塞，发送端采用最低缓冲均衡分发并在 `FILE_DONE` 前排空全部通道，接收端逐字节与流式 SHA-256 双重校验，过滤虚拟代理网段（`198.18.0.0/15`）。传几百 MB / GB 级超大文件时，还可在已配对网页端**一键拉起手机原生千兆 TCP 工作台**跑满千兆路由器极限速率。
- **Split APK 零拷贝完整提取**：自动识别现代安卓多包应用（`base.apk` + `split_*.apk`），零磁盘复制实时封装标准 `.apks` 流式传输。
- **内置千兆纯内网双向工作台**：前台服务保活不掉线，零拷贝流式分享、文件列表 2 秒自动同步、实时瞬时测速与取消上传、支持 HTTP `Range` (206) 断点续传与纯内网双向剪贴板同步（0 服务器流量）。
- **零落盘纯内存 E2EE 转发与总闸保护**：严格尊重本地「仅局域网直连」开关不静默绕过；后台可一键关闭全服中继总闸或强断单路会话，开启时亦保持 0 字节磁盘留存。

### 2. 安卓原生客户端（8 模块 Clean Architecture · Android 16 适配）
- **iOS 26 液态玻璃 5 通道弹簧流体底栏 & 精工纯色底栏双模切换**：采用 `64dp` 磨砂胶囊与原版 `56dp → 78dp` 按压溢出水滴比例（上下溢出 `7dp`，栏内不透底、边缘无黑圈），自研帧锁 `withFrameNanos` 5 通道弹簧物理引擎与横滑 1:1 零闪烁跟随；提供直观「液态玻璃水滴导航」独立开关，关闭后零 GPU 着色器负担并自动切换为「精工实色浮雕悬浮底栏」；内置 10 套建筑美学非 AI 精选主题与自定义 HSL 调色盘。
- **纯本地文档扫描与隐私处理**：自研降采样去阴影与 8 自由度透视矫正管线（峰值内存 < 2 MB）、多模板/自定义平铺防盗水印、局部马赛克、彻底清除 EXIF 元数据。
- **PDF 引擎与按需离线 OCR**：支持 PDF 合并、拆分、重排、手写签章、加密与双层可搜索 PDF；`Tesseract` 离线语言包按需下载并可随时一键卸载。
- **Media3 音视频工坊**：目标体积反推码率压缩、精准裁剪、提取音频/消除原声、流式 LZW 视频转 GIF。
- **跨端 `.lxvault` 加密保险箱**：PBKDF2-HMAC-SHA256 + 64 KB 分块 AES-256-GCM，手机端与网页端 100% 离线互通（共享黄金测试向量），另附防 Zip Slip 安全压缩解压、SHA-256 校验与 CameraX 二维码扫描。
- **防膨胀与多核自适应自更新**：自动识别手机 CPU 核心数动态调度 HTTP Range (206) 并发下载线程（如 8 核手机自动 8 线程并发，最高 12 线程）+ SHA-256 完整性校验，启动自动清理过期安装包与超限缓存。

### 3. Go 后端与 `/admin` 一体化云控运维后台
- **单二进制轻量部署**：Go 1.26+ + 纯 Go SQLite（WAL 模式，无 CGO），配合 Nginx（HTTPS / HTTP2 / WebSocket 反代）与 systemd，1C1G 服务器即可稳定承载。
- **实时观测与 34 省地域大屏**：统计累计 UV / DAU / WAU、终端占比、每日趋势与全中国 34 省无重叠交互热力地图（含港澳台与精细标注），支持一键按条件清理历史记录。
- **智能脱敏日志解析**：客户端上传前自动抹除路径/IP/敏感字段，后台按异常堆栈指纹自动聚类并定位问题模块。
- **版本发布与运营控制**：双 ABI（`arm64-v8a` / `armeabi-v7a`）安装包上传与 SHA-256 自动计算、灰度发布、强制更新、全局公告实时推送与机型云控降级策略。

### 4. Windows 轻量桌面客户端（`desktop/` · Rust + Tauri v2 · 千兆满速 & SSD 护盘）
- **极小体积与零窗口托盘常驻**：复用 Windows 内置 WebView2（绝不打包 Chromium），安装包/绿色便携版仅数 MB；关闭窗口时彻底销毁 WebView2 界面，托盘常驻仅保留纯 Rust 引擎（~8–15 MB 内存、0 磁盘写入），传输 50 GB 大文件核心内存亦严格受有界缓冲池约束（≤ 32 MB）。
- **千兆局域网直连（0 云流量）**：内置 **LiuXia LAN v2**（物理千兆网卡优选过滤 Clash/WSL/VMware、UDP/mDNS 发现、mTLS 1.3 硬件加密、TOFU 指纹绑定、文件夹结构与 `mtime` 保留、64 MB 分块零重读断点续传、纯内存千兆测速），同时内置无代理高速 HTTP 客户端，原生兼容安卓端 v1.3.x「纯内网双向传」。
- **固态硬盘（SSD）长寿护盘**：目标保存盘直接创建 `.liuxia.part` 并一次性预分配空间，采用 2/4 MB 顺序对齐合并刷盘与单次 `sync_data()`，杜绝 `Temp`/`AppData` 双倍写入放大；Win32 原子防覆盖重命名，永不静默覆盖同名文件。
- **离线加密与隐私克制**：内置与手机/网页端 100% 互通的 `.lxvault` 恒定内存流式加解密、硬件加速 SHA-256 校验、纯内存不落盘双向剪贴板（自动跳过密码管理器）、10 套非 AI 高定主题与可选迷你悬浮投递小窗，默认不开机自启、退出零残留。

---

## 仓库目录结构

```text
liuxia/
├── desktop/                 # Windows 轻量桌面客户端 (Rust + Tauri v2 + React 19)
│   ├── src/                 # 10 套非 AI 主题纯中文界面、四大工作台与迷你悬浮投递小窗
│   ├── src-tauri/           # mTLS 1.3 LAN v2、SSD 顺序直写、.lxvault 流式加解密、Win32 剪贴板与托盘核心
│   └── scripts/             # 绿色便携包打包脚本（含 portable.flag 零注册表模式）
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
