# 流匣（LiuXia）全栈开源软件实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 构建开源全栈跨端文件深度处理与局域网/零落盘流式快传工作站「流匣」，包含 Go 1.27 零落盘服务端与管理后台 API、电脑端与移动端双适配纯中文大厂风官网/网页互传工作台/独立管理后台，以及基于 Kotlin + Jetpack Compose + 酷安同源液态玻璃导航栏的轻量化多模块 Android 原生客户端，并交付自部署套件与全链路自动化测试。

**Architecture:** 采用 Monorepo 单仓分三端推进：`server/` 为纯 Go 单二进制（`modernc.org/sqlite` 无 CGO，静态交叉编译友好）负责 WebSocket 信令、纯内存有界背压零落盘流式转发与按 ABI 灰度发布/资源/云控/脱敏诊断；`web/` 为 TypeScript + React + Vite 单仓，实现与 Android 完全对齐的分片协议、纯浏览器 WebCrypto `.lxvault` 离线加解密、大厂级纯中文双端官网与 `/admin` 后台；`android/` 为多模块 Gradle Kotlin DSL 工程（`:core:common`, `:core:ui`, `:core:network`, `:feature:transfer`, `:feature:docscan`, `:feature:media`, `:feature:vault`, `:app`），结合 `io.github.kyant0:backdrop:2.0.2`、`stream-webrtc-android:1.3.10`、纯 Kotlin 计算视觉、`PDFBox-Android`、按需 `Tesseract4Android` 与 `Media3 Transformer` 控制包体不膨胀。

**Tech Stack:** Go 1.27 (`modernc.org/sqlite`, `coder/websocket` 或 `gorilla/websocket`, `golang.org/x/crypto`), TypeScript + React 19 + Vite + Vitest + WebCrypto API + WebRTC + File System Access API, Kotlin + Jetpack Compose + AGP + `io.github.kyant0:backdrop:2.0.2` + `io.getstream:stream-webrtc-android:1.3.10` + `androidx.media3:media3-transformer` + `com.tom-roush:pdfbox-android:2.0.27.0` + `Tesseract4Android:4.9.0` + `CameraX` + `ZXing core`.

**Spec:** `docs/superpowers/specs/2026-12-24-liuxia-design.md`

## Global Constraints

- 代码仓库路径为 `C:\Users\NB\.gemini\antigravity\scratch\liuxia`，包名标识 `com.liuxia.app`，主协议 Apache-2.0，所有第三方核心依赖须为 Apache-2.0 / MIT / BSD 并记入 `THIRD_PARTY_NOTICES.md`。
- 服务端传输用户文件必须 **0 字节落盘**：不得调用文件写入保存用户传输载荷，不得将用户文件元数据写入数据库或日志；仅官方 APK 与 OCR/预设资源包存入受控 `DATA_DIR`。
- 网站界面（官网、网页互传、更新日志、管理后台）严禁 AI 紫黑霓虹发光风、严禁 emoji 充当特性图标、**严禁任何装饰性英文小字或中英夹杂副标题**（仅允许 `APK`、`PDF`、`SHA-256`、`GIF`、`ZIP`、版本号等标准技术缩写）。
- 电脑端（>=1024px）与移动端（<768px，含微信/QQ 内置浏览器下载引导）均须独立精细适配。
- 文件接收在网页端与安卓端均须强制弹出**确认保存弹窗**、支持**自选保存目录**、并提供**显式删除开关**（默认自动清理临时缓存；发送后删原文件默认关闭且须二次风险确认）。
- 安卓导航栏须基于酷安同源 `io.github.kyant0:backdrop:2.0.2` 还原 iOS 26/27 液态玻璃悬浮胶囊（4 主入口：互传/处理/工具/我的），API 31–32 降级 `RenderEffect`，API <31 降级克制磨砂，禁止夸张畸变光晕。
- 安卓发行渠道为官网直装 APK（非 Google Play），启用 Gradle ABI Splits + R8 压缩，主推 `arm64-v8a` 精简包（软目标 ~20–26 MB），绝不打包 OpenCV、FFmpegKit 或大体积 OCR 语言包。
- 安卓端扫描外部互传二维码或运行时切换传输服务器时，**绝不允许静默修改 `/check-update`、`/resources` 或 `/cloud-config` 源**；`network_security_config` 公网强制 HTTPS，仅 RFC1918 内网与 localhost 允许明文 HTTP。
- 诊断与崩溃上报（`POST /api/v1/client/telemetry`）默认关闭（严格 Opt-In），上传前自动脱敏清除本地路径与 PII；灰度 `deviceHash` 须为本地随机生成、可重置 UUID。
- 本地 Windows 环境无 `gcc` / Docker / NDK：Go 使用纯 Go `modernc.org/sqlite` 保证 `CGO_ENABLED=0` 静态构建与本地 `go test ./...` 零阻塞（`-race` 纳入 Linux GitHub Actions CI）；不远程连接用户服务器部署，全部交付于 `deploy/`。

## Review Focus

- **慢消费者/高并发流式转发防 OOM 与零落盘**：多路大文件经 Go 流式转发且接收端故意暂停消费时，有界管道（每方向 ≤ 2MB）必须施加背压阻滞发送端、不爆内存、且运行目录与系统临时目录新增文件数为 0 → 固定在 **Task 2** 测试 `TestRelayBackpressureAndZeroDisk`。
- **恶意互传二维码与公网明文劫持防护**：扫描含第三方 `origin` 或公网 `http://` 链接的配对二维码时，公网明文必须被拒，合法 HTTPS 第三方源仅允许绑定本次传输通道且严禁覆盖更新源与资源源 → 固定在 **Task 6** 测试 `ServerTrustBoundaryTest`。
- **篡改/截断的 `.lxvault` 加密包与 Zip Slip 路径穿越**：对 `.lxvault` 任意密文字节/标签篡改或截断末块、以及解压含 `../../evil.txt` 条目的 ZIP 时，必须拒绝并清理半成品，绝不释放明文或写穿目标目录 → 固定在 **Task 4**（WebCrypto）与 **Task 9**（Android Kotlin）测试 `lxvault.test.ts` / `VaultCryptoAndZipTest`。
- **非常规中文/路径分隔符文件名与重名防覆盖**：接收名为 `../合同(终版)#1.pdf` 或目标目录已存在同名文件时，必须剥离危险路径字符并自动去重命名（如 `合同(终版)#1 (1).pdf`），绝不覆盖已有文件 → 固定在 **Task 4** 测试 `filename.test.ts` 与 **Task 7** 测试 `SafeFileNameResolverTest`。
- **纯黑/纯白无边框图像、0 时长损坏视频与拒绝全盘文件权限降级**：文档扫描遇空白图必须优雅回退默认内缩四角而不除零崩溃；音视频目标码率反推遇 0 时长/极小目标体积必须夹紧安全区间并报错；拒绝 `MANAGE_EXTERNAL_STORAGE` 时文档选择器降级为系统 SAF 而不崩溃 → 固定在 **Task 8** 测试 `DocumentVisionEngineTest`、**Task 9** 测试 `TargetBitrateCalculatorTest` 与 **Task 7** 测试 `StoragePermissionFallbackTest`。

---

### Task 1: Go 服务端骨架、SQLite WAL 存储、管理员鉴权与自部署套件

**Files:**
- Create: `server/go.mod`, `server/cmd/liuxia-server/main.go`
- Create: `server/internal/config/config.go`
- Create: `server/internal/store/db.go`, `server/internal/store/migrations.sql`
- Create: `server/internal/auth/auth.go`
- Create: `server/internal/httpapi/server.go`, `server/internal/httpapi/middleware.go`
- Create: `deploy/Dockerfile`, `deploy/docker-compose.yml`, `deploy/Caddyfile`, `deploy/nginx.conf.example`, `deploy/liuxia.service`, `deploy/deploy.sh`, `deploy/README.md`
- Create: `LICENSE`, `THIRD_PARTY_NOTICES.md`, `.github/workflows/ci.yml`, `.gitignore`
- Test: `server/internal/store/db_test.go`, `server/internal/auth/auth_test.go`, `server/internal/httpapi/auth_api_test.go`

**Interfaces:**
- Consumes: 环境变量 (`LIUXIA_ADDR`, `LIUXIA_DATA_DIR`, `LIUXIA_WEB_DIR`, `LIUXIA_ADMIN_USER`, `LIUXIA_ADMIN_PASSWORD`, `LIUXIA_SESSION_SECRET`, `LIUXIA_TRUST_PROXY`, `LIUXIA_PUBLIC_ORIGIN`)
- Produces:
  - `config.Load() (Config, error)`
  - `store.Open(dbPath string) (*DB, error)`（初始化 SQLite WAL 及 7 张表：`admin_users`, `app_releases`, `resource_packs`, `cloud_configs`, `crash_reports`, `relay_settings`, `audit_logs`）
  - `auth.NewManager(db *store.DB, secret []byte) *Manager`（`EnsureAdmin`, `Login`, `VerifySession`, `Middleware`, `RecordAudit`）
  - `httpapi.NewHandler(deps Deps) http.Handler`（`/api/v1/health`, `/api/v1/admin/login`, `/api/v1/admin/logout`, `/api/v1/admin/me`）

- [ ] **Step 1: 初始化 Go 模块并编写 SQLite 迁移与管理员鉴权失败测试**

在 `server/internal/store/db_test.go` 断言 `Open()` 开启 WAL 模式并建齐 7 张元数据表（且绝无 `user_files` 表）；在 `server/internal/auth/auth_test.go` 与 `auth_api_test.go` 断言：
- `EnsureAdmin` 未设密码时生成 ≥20 位随机强口令且入库为 bcrypt 哈希；
- 错误口令返回 401，连续失败 5 次触发 429 登录限流；
- 正确登录下发 `HttpOnly; SameSite=Lax` Cookie，访问 `/api/v1/admin/me` 返回 200 并写入 `audit_logs`，登出后立即失效。

- [ ] **Step 2: 运行测试确认失败**

Run: `Set-Location C:\Users\NB\.gemini\antigravity\scratch\liuxia\server; go test ./internal/store/... ./internal/auth/... ./internal/httpapi/...`
Expected: FAIL（尚未实现包与方法）

- [ ] **Step 3: 实现 `config`、`store`（纯 Go `modernc.org/sqlite` + WAL）、`auth`（bcrypt + HMAC-SHA256 会话 + IP 令牌桶限流）与 `httpapi` 基础框架**

- `server/internal/config/config.go` 实现 `Load() (Config, error)` 与受控目录创建（`DATA_DIR/releases`, `DATA_DIR/resources`）。
- `server/internal/store/db.go` 使用 `modernc.org/sqlite` 执行 `PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;` 及内嵌 `migrations.sql`，同时初始化默认 `relay_settings`（并发 64、单连接 8MB/s、空闲超时 60s）。
- `server/internal/auth/auth.go` 实现安全鉴权、登录防爆破与 `RecordAudit(ctx, user, action, target, detail, ip)`。
- `server/cmd/liuxia-server/main.go` 挂载优雅退出与静态文件托管；同步创建 `deploy/*` 自部署套件、`LICENSE`（Apache-2.0）、`THIRD_PARTY_NOTICES.md` 与 `.github/workflows/ci.yml`。

- [ ] **Step 4: 运行测试并验证静态交叉编译**

Run: `Set-Location C:\Users\NB\.gemini\antigravity\scratch\liuxia\server; go test -v ./...; $env:CGO_ENABLED="0"; $env:GOOS="linux"; $env:GOARCH="amd64"; go build -o ../deploy/bin-check ./cmd/liuxia-server; Remove-Item ../deploy/bin-check`
Expected: 全部 PASS，Linux amd64 静态二进制编译成功。

- [ ] **Step 5: 提交 Task 1**

```powershell
git add server deploy LICENSE THIRD_PARTY_NOTICES.md .github .gitignore
git commit -m "feat(server): bootstrap Go server, SQLite WAL store, admin auth, and deploy kit"
```

---

### Task 2: Go 实时信令发现与纯内存零落盘流式转发引擎

**Files:**
- Create: `server/internal/signaling/hub.go`, `server/internal/signaling/protocol.go`
- Create: `server/internal/relay/broker.go`, `server/internal/relay/limiter.go`
- Modify: `server/internal/httpapi/server.go`
- Test: `server/internal/signaling/hub_test.go`, `server/internal/relay/broker_test.go`

**Interfaces:**
- Consumes: `store.DB`（读取/热更新 `relay_settings`）, `config.Config`（`TrustProxy`）
- Produces:
  - `signaling.NewHub(salt []byte, trustProxy bool) *Hub`（`ServeWS(w, r)`, `Stats() SignalStats`, `ValidateSession(sessionId, token string) bool`）
  - `relay.NewBroker(db *store.DB, validator SessionValidator) *Broker`（`ServeWS(w, r)`, `Stats() RelayStats`, `ReloadSettings(RelaySettings)`）
  - HTTP 路由：`GET /api/v1/ws/signal`, `GET /api/v1/ws/relay/{sessionId}`

- [ ] **Step 1: 编写信令分组/配对与零落盘流式转发失败测试**

在 `hub_test.go` 断言：
- 相同出口 IP 的两个客户端自动在同一发现组互相可见（暴露昵称/类型/临时 ID，不暴露 IP）；不同出口 IP 互不可见；
- 6 位配对码仅 5 分钟有效且消费或断线即销毁；配对确认后双方收到一次性 `sessionId` + `relayToken` 且能转发 `SDP_OFFER` / `SDP_ANSWER` / `ICE_CANDIDATE`。
在 `broker_test.go` 编写 **`TestRelayBackpressureAndZeroDisk`**（对应 Review Focus #1）：
- 在独立 `t.TempDir()` 与临时环境变量 `TMP`/`TEMP` 监控下，并发启动 4 组 4MB 二进制分片双向流式转发；
- 刻意让一组接收端暂停读取 300ms 验证有界管道（每方向 `32 * 64KB = 2MB`）自然施加背压且恢复后字节 SHA-256 100% 一致；
- 断言传输过程中与结束后磁盘新增文件数严格为 **0**，且单端断开后对端在 1 秒内收到关闭并归零活跃会话数。

- [ ] **Step 2: 运行测试确认失败**

Run: `Set-Location C:\Users\NB\.gemini\antigravity\scratch\liuxia\server; go test ./internal/signaling/... ./internal/relay/...`
Expected: FAIL

- [ ] **Step 3: 实现 `signaling.Hub` 与 `relay.Broker`**

- `signaling/hub.go`：WebSocket 连接管理、出口 IP 盐值 SHA-256 分组、6 位加密随机配对码生成与 TTL 定时回收、配对双向确认、WebRTC SDP/ICE 透明路由、实时在线计数。
- `relay/broker.go`：仅凭有效 `sessionId` + `relayToken` 配对两端 WebSocket；每方向使用固定容量有界 `chan []byte`（32 槽 × 最大 64KB 帧）与令牌桶限速器直通拷贝；任何字节不碰磁盘、不进日志；支持 `ReloadSettings` 实时生效后台调整的并发/限速/空闲超时参数。
- 挂载路由至 `httpapi/server.go`。

- [ ] **Step 4: 运行全部 Go 测试确认通过**

Run: `Set-Location C:\Users\NB\.gemini\antigravity\scratch\liuxia\server; go test -v ./...`
Expected: 全部 PASS（含 `TestRelayBackpressureAndZeroDisk`）。

- [ ] **Step 5: 提交 Task 2**

```powershell
git add server/internal/signaling server/internal/relay server/internal/httpapi
git commit -m "feat(server): add LAN/pairing signaling hub and zero-disk bounded memory relay"
```

---

### Task 3: Go 按 ABI 灰度发布、按需资源包、机型云控降级与脱敏诊断 API

**Files:**
- Create: `server/internal/release/service.go`, `server/internal/release/rollout.go`
- Create: `server/internal/resources/service.go`
- Create: `server/internal/cloudcfg/service.go`
- Create: `server/internal/telemetry/service.go`
- Modify: `server/internal/httpapi/server.go`
- Test: `server/internal/release/rollout_test.go`, `server/internal/httpapi/api_integration_test.go`

**Interfaces:**
- Consumes: `store.DB`, `auth.Manager`, `signaling.Hub`, `relay.Broker`
- Produces:
  - 公开接口：`GET /api/v1/public/latest?abi=`, `GET /dl/latest?abi=`, `GET /api/v1/public/releases`
  - 客户端接口：`GET /api/v1/client/check-update`, `GET /api/v1/client/resources`, `GET /api/v1/client/resources/{packKey}/download`, `GET /api/v1/client/cloud-config`, `POST /api/v1/client/telemetry`
  - 后台管理接口：`/api/v1/admin/dashboard`, `/api/v1/admin/releases`, `/api/v1/admin/resources`, `/api/v1/admin/cloud-configs`, `/api/v1/admin/relay-settings`, `/api/v1/admin/crashes`, `/api/v1/admin/audit-logs`

- [ ] **Step 1: 编写按 ABI 灰度匹配与全量管理/客户端 API 失败测试**

在 `rollout_test.go` 断言：
- 同一 `deviceHash` 在 `rollout_percent=30` 下匹配结果确定稳定；机型白名单命中绕过百分比直接命中；`arm64-v8a` 优先匹配同架构版本否则回退 `universal`；低版本低于 `min_os_sdk` 不推送；`force_update` 标志正确返回。
在 `api_integration_test.go` 端到端断言：
- 管理员登录 → 上传模拟 `arm64-v8a` APK → 自动计算准确 `file_size` 与 `sha256` → 访问 `/dl/latest?abi=arm64-v8a` 返回 200、支持 `Range: bytes=0-15` 断点下载且 `download_count` 自增；
- 上传模拟 OCR 资源包 → 客户端列出并 Range 下载校验 SHA-256；
- 新增机型云控规则（支持通配符如 `Xiaomi*`）→ 客户端匹配返回合并后的降级 JSON；
- 上报诊断日志 → 服务端校验体量上限并写入聚合列表，后台 `/dashboard` 准确汇总在线数、转发速率、落盘字节恒为 0 与崩溃数，并记录 `audit_logs`。

- [ ] **Step 2: 运行测试确认失败**

Run: `Set-Location C:\Users\NB\.gemini\antigravity\scratch\liuxia\server; go test ./internal/release/... ./internal/httpapi/...`
Expected: FAIL

- [ ] **Step 3: 实现 `release`、`resources`、`cloudcfg`、`telemetry` 服务并挂载全部路由**

- APK 与资源包上传使用流式写盘（受控目录 `DATA_DIR/releases` / `DATA_DIR/resources`）同步 `io.MultiWriter(file, sha256.New())` 计算哈希并防路径穿越；下载采用 `http.ServeContent` 天然支持 HTTP Range 断点续传。
- `telemetry` 对单 IP 限流并截断超长堆栈，拒绝任何非预期大包。

- [ ] **Step 4: 运行全量服务端测试确认通过**

Run: `Set-Location C:\Users\NB\.gemini\antigravity\scratch\liuxia\server; go test -v ./...`
Expected: 全部 PASS。

- [ ] **Step 5: 提交 Task 3**

```powershell
git add server
git commit -m "feat(server): add ABI-aware staged releases, dynamic resources, cloud config, and telemetry APIs"
```

---

### Task 4: Web 核心协议层与跨语言 `.lxvault` 离线 WebCrypto 加解密库

**Files:**
- Create: `docs/test-vectors/lxvault-golden.json`（Kotlin 与 TypeScript 共享黄金加密向量规范）
- Create: `web/package.json`, `web/tsconfig.json`, `web/vite.config.ts`, `web/vitest.config.ts`
- Create: `web/src/protocol/frame.ts`, `web/src/protocol/filename.ts`, `web/src/protocol/ua.ts`
- Create: `web/src/protocol/transferClient.ts`（信令、WebRTC DataChannel、ECDH+AES-GCM 零落盘流式转发自动回退状态机）
- Create: `web/src/crypto/lxvault.ts`（纯浏览器离线 WebCrypto PBKDF2-SHA256 + 64KB 分块 AES-256-GCM 流式加解密）
- Test: `web/src/protocol/__tests__/frame.test.ts`, `web/src/protocol/__tests__/filename.test.ts`, `web/src/protocol/__tests__/ua.test.ts`, `web/src/crypto/__tests__/lxvault.test.ts`

**Interfaces:**
- Consumes: `server/` WebSocket `/api/v1/ws/signal` 与 `/api/v1/ws/relay/{sessionId}` 契约
- Produces:
  - `encodeChunkFrame(transferHash: number, fileId: number, chunkIndex: number, payload: Uint8Array): Uint8Array` & `decodeChunkFrame(raw: Uint8Array): ChunkFrame`
  - `sanitizeFileName(raw: string): string` & `resolveUniqueFileName(name: string, existing: Set<string>): string`
  - `detectInAppBrowser(userAgent: string): 'wechat' | 'qq' | 'none'`
  - `encryptVaultStream(input: AsyncIterable<Uint8Array>, meta: VaultMeta, password: string, onProgress?): AsyncGenerator<Uint8Array>` & `decryptVaultStream(input: Uint8Array | ReadableStream<Uint8Array>, password: string, onProgress?): Promise<{ meta: VaultMeta; chunks: Uint8Array[] }>`（并支持流式直写 `WritableStream`）
  - `class TransferClient`（事件：`peers`, `pairRequest`, `connected`, `channelMode`, `fileOffer`, `progress`, `fileReceived`, `textMessage`, `error`；方法：`connect`, `requestPair`, `acceptPair`, `sendFiles`, `acceptOffer`, `rejectOffer`, `cancelTransfer`, `sendText`）

- [ ] **Step 1: 初始化 `web/` Vite + React + Vitest 工程并编写协议、文件名与 `.lxvault` 失败测试**

- `frame.test.ts`：验证 12 字节大端二进制头编解码与短帧异常拒收。
- `filename.test.ts`（对应 Review Focus #4）：断言 `../合同(终版)#1.pdf`、`a/b\c:*.png`、空文件名安全消毒，及重复文件名自动生成 `合同(终版)#1 (1).pdf`、`合同(终版)#1 (2).pdf`。
- `ua.test.ts`：断言微信 `MicroMessenger`、QQ 内置浏览器与常规 Chrome/Safari UA 准确识别。
- `lxvault.test.ts`（对应 Review Focus #3）：断言 200KB 多分块加解密往返一致、跨语言黄金向量解析匹配（魔数 `LXV1`、Version `1`、200,000 次 PBKDF2-HMAC-SHA256、64KB 递增 Nonce AES-256-GCM）、错误口令拒收、**篡改单字节密文/标签拒收**、**截断末块拒收**。

- [ ] **Step 2: 运行 Vitest 确认失败**

Run: `Set-Location C:\Users\NB\.gemini\antigravity\scratch\liuxia\web; npm test`
Expected: FAIL

- [ ] **Step 3: 实现 `frame.ts`、`filename.ts`、`ua.ts`、`lxvault.ts`、`transferClient.ts` 并生成黄金测试向量**

- `lxvault.ts` 严格实现规范二进制布局：`Magic("LXV1", 4B) + Version(1B) + Salt(16B) + BaseNonce(12B) + ChunkSize(4B BE) + MetaLen(4B BE) + EncryptedMeta(GCM) + [ChunkLen(4B BE) + EncryptedChunk(GCM)]* + FinalMarker(0x00000000, 4B)`（将块索引与是否末块写入 AAD，防重排与防截断！），并导出固定 Salt/Nonce/Password 的黄金测试向量至 `docs/test-vectors/lxvault-golden.json` 供 Android Kotlin 端共同校验。
- `transferClient.ts` 实现先 WebRTC `RTCDataChannel`（64KB 分片 + `bufferedAmount` 1MB/256KB 流控），5 秒 ICE 未通自动切 `ws/relay/{sessionId}`（带 ECDH P-256 + AES-256-GCM 应用层加密），接收方未发 `FILE_ACCEPT` 前绝不推流。

- [ ] **Step 4: 运行 Vitest 确认通过**

Run: `Set-Location C:\Users\NB\.gemini\antigravity\scratch\liuxia\web; npm test`
Expected: 全部 PASS。

- [ ] **Step 5: 提交 Task 4**

```powershell
git add web docs/test-vectors
git commit -m "feat(web): implement transfer protocol, filename sanitizer, and offline WebCrypto lxvault"
```

---

### Task 5: 电脑端与移动端双适配大厂风纯中文官网、网页互传工作台与管理后台

**Files:**
- Create: `web/index.html`, `web/src/main.tsx`, `web/src/App.tsx`
- Create: `web/src/styles/tokens.css`, `web/src/styles/layout.css`, `web/src/styles/components.css`
- Create: `web/src/api/client.ts`
- Create: `web/src/components/Icons.tsx`, `web/src/components/Navbar.tsx`, `web/src/components/DeviceStage.tsx`, `web/src/components/ConfirmSaveModal.tsx`, `web/src/components/VaultDrawer.tsx`, `web/src/components/WeChatGuideOverlay.tsx`
- Create: `web/src/pages/HomePage.tsx`, `web/src/pages/TransferPage.tsx`, `web/src/pages/ChangelogPage.tsx`
- Create: `web/src/pages/admin/AdminLoginPage.tsx`, `web/src/pages/admin/AdminLayout.tsx`, `web/src/pages/admin/DashboardPanel.tsx`, `web/src/pages/admin/ReleasesPanel.tsx`, `web/src/pages/admin/ResourcesPanel.tsx`, `web/src/pages/admin/CloudConfigPanel.tsx`, `web/src/pages/admin/CrashesPanel.tsx`
- Test: `web/src/__tests__/copyRules.test.ts`（自动化校验整站渲染组件不含禁止的英文装饰小字与 emoji 图标）

**Interfaces:**
- Consumes: Task 3 全部服务端 HTTP API、Task 4 `TransferClient` / `lxvault` / `ua` / `filename`
- Produces: `web/dist/` 生产构建静态产物，由 Go 服务端直接托管（支持 SPA 路由回退）

- [ ] **Step 1: 编写界面文案合规与核心组件失败测试**

在 `web/src/__tests__/copyRules.test.ts` 断言：
- 官网、互传页、更新日志页与管理后台源码与渲染文案中不包含常见 AI 装饰英文标签（`FEATURES`, `ABOUT US`, `NEXT-GEN`, `POWERED BY`, `HERO`, `DASHBOARD`, `GET STARTED` 等）与 emoji 装饰符；
- 微信 UA 下点击下载触发 `WeChatGuideOverlay` 提示与一键复制链接按钮；
- 收到 `FILE_OFFER` 时渲染「确认保存」弹窗，显示文件名、大小、当前保存目录与更改位置按钮，未点击确认前不触发接收写入。

- [ ] **Step 2: 运行测试确认失败**

Run: `Set-Location C:\Users\NB\.gemini\antigravity\scratch\liuxia\web; npm test`
Expected: FAIL

- [ ] **Step 3: 遵循 `modern-web-guidance` 最佳实践实现大厂级双端纯中文官网、互传工作台与管理后台**

- 视觉宪法：`#FFFFFF` / `#F5F5F7` 交替分节、`#1D1D1F` 深炭黑字色、`#6E6E73` 辅助色、`#0071E3` 克制品牌蓝、1px 极细分割线、统一 1.75px 线宽精工 SVG 图标；电脑端（>=1024px）展示完整品牌叙事舞台 + 左右分栏互传工作台；移动端（<768px）独立重构单手布局、底部常驻主下载栏、微信/QQ 引导遮罩与单栏移动互传页。
- 网页互传工作台集成：同网自动发现、配对二维码（纯前端 SVG QR 生成）+ 6 位配对码、拖拽/选择文件与文件夹、双向剪贴板文字发送、File System Access API (`showDirectoryPicker`) 自定义保存目录（非 Chromium 优雅回退标准下载）、**确认保存弹窗**、**自动清理/列表快速删除开关**，以及「本地离线加解密（`.lxvault`）」抽屉。
- `/admin` 管理后台完整实现 5 大面板（概览与 0 字节落盘监控+热调流控、按 ABI APK 上传与灰度发布、资源包与预设管理、机型云控规则、脱敏崩溃与审计日志）。

- [ ] **Step 4: 构建前端、运行全量前端测试，并启动真实 Go 服务在浏览器双视口验证**

Run: `Set-Location C:\Users\NB\.gemini\antigravity\scratch\liuxia\web; npm test; npm run build`
Expected: 全部测试 PASS，`web/dist` 构建零警告零错误；随后启动 Go 服务端托管 `web/dist`，实测电脑端（1440×900）与移动端（390×844）首页、微信引导、管理后台登录发版、双标签页互传确认保存与零落盘转发。

- [ ] **Step 5: 提交 Task 5**

```powershell
git add web
git commit -m "feat(web): build desktop and mobile Chinese flagship website, transfer workbench, and admin console"
```

---

### Task 6: Android 多模块底座、流水线、信任域网络与酷安同源液态玻璃导航栏

**Files:**
- Create: `android/settings.gradle.kts`, `android/build.gradle.kts`, `android/gradle.properties`, `android/gradle/libs.versions.toml`, `android/gradle/wrapper/*`
- Create: `android/core/common/build.gradle.kts`, `android/core/common/src/main/java/com/liuxia/core/common/{TaskPipelineEngine.kt,StreamingHash.kt,CacheGovernance.kt,SafeFileNames.kt}`
- Create: `android/core/network/build.gradle.kts`, `android/core/network/src/main/java/com/liuxia/core/network/{ServerTrustBoundary.kt,EndpointStore.kt,LiuxiaApiClient.kt,SignalWsClient.kt,PiiScrubber.kt}`
- Create: `android/core/ui/build.gradle.kts`, `android/core/ui/src/main/java/com/liuxia/core/ui/{Theme.kt,LiquidGlassBottomBar.kt,Components.kt}`
- Test: `android/core/common/src/test/java/com/liuxia/core/common/TaskPipelineAndCacheTest.kt`
- Test: `android/core/network/src/test/java/com/liuxia/core/network/ServerTrustBoundaryTest.kt`

**Interfaces:**
- Consumes: Task 3 服务端公开/客户端 API 契约；Maven 依赖 `io.github.kyant0:backdrop:2.0.2`
- Produces:
  - `TaskPipelineEngine`（`submit(task)`, `cancel(taskId)`, `tasks: StateFlow<List<PipelineTask>>`，自动并发限流与失败清理临时文件）
  - `CacheGovernance`（`inspectBreakdown(): StorageBreakdown`, `cleanTempCache()`, `cleanOcrPack(key)`, `sweepStaleFiles()`）
  - `ServerTrustBoundary`（`parseTransferQr(raw): Result<TransferQrTarget>`, `resolveUpdateOrigin(): String`, `resolveTransferOrigin(sessionOverride?): String`, `isCleartextAllowed(host): Boolean`）
  - `PiiScrubber.scrubStackTrace(raw: String): String`
  - `@Composable fun LiquidGlassBottomBar(tabs, selectedIndex, backdrop, lowPowerMode, onSelect)`

- [ ] **Step 1: 搭建 Gradle Kotlin DSL 多模块工程（无全局 `gradle` 时自动初始化官方 Gradle Wrapper `gradlew.bat` + ABI Splits 与 R8 配置）并编写核心失败测试**

- `ServerTrustBoundaryTest`（对应 Review Focus #2）：断言扫描第三方 HTTPS 互传二维码仅更新本次传输源、`resolveUpdateOrigin()` 与资源源严格保持官方构建地址不变；扫描公网 `http://evil.com` 二维码被拒绝；RFC1918 内网（`192.168.1.5`, `10.0.0.2`, `127.0.0.1`）允许明文；`PiiScrubber` 抹除 `/storage/emulated/0/...` 与手机号/邮箱。
- `TaskPipelineAndCacheTest`：断言任务并发队列排队、取消任务时触发清理回调删光半成品临时文件、`CacheGovernance.cleanTempCache()` 归零临时区占用。

- [ ] **Step 2: 运行 Gradle 单元测试确认失败**

Run: `Set-Location C:\Users\NB\.gemini\antigravity\scratch\liuxia\android; .\gradlew.bat :core:common:testDebugUnitTest :core:network:testDebugUnitTest`
Expected: FAIL

- [ ] **Step 3: 实现 `:core:common`、`:core:network` 与 `:core:ui`（酷安同源液态玻璃悬浮底栏）**

- `LiquidGlassBottomBar.kt` 引入 `io.github.kyant0:backdrop:2.0.2` 的 `drawBackdrop`（API 33+ 启用 AGSL 实时背景折射、克制边缘高光与弹簧液态选中滑块；API 31–32 降级 `Modifier.blur` / `RenderEffect` 实时磨砂；API <31 降级半透明磨砂胶囊；支持 `lowPowerMode` 节能开关），精确对齐 iOS 26/27 干净克制审美（4 主入口：互传/处理/工具/我的）。
- `network_security_config.xml` 放在 `:app` 清单配置中，公网强制 HTTPS、仅内网与本机允许明文。

- [ ] **Step 4: 运行核心模块单测与编译确认通过**

Run: `Set-Location C:\Users\NB\.gemini\antigravity\scratch\liuxia\android; .\gradlew.bat :core:common:testDebugUnitTest :core:network:testDebugUnitTest :core:ui:compileDebugKotlin`
Expected: 全部 PASS。

- [ ] **Step 5: 提交 Task 6**

```powershell
git add android
git commit -m "feat(android): setup multi-module core, task pipeline, trust-boundary network, and Liquid Glass bottom bar"
```

---

### Task 7: Android 跨端互传模块（`:feature:transfer`）

**Files:**
- Create: `android/feature/transfer/build.gradle.kts`
- Create: `android/feature/transfer/src/main/java/com/liuxia/feature/transfer/protocol/{TransferFrameCodec.kt,TransferProtocol.kt,SafeFileNameResolver.kt}`
- Create: `android/feature/transfer/src/main/java/com/liuxia/feature/transfer/engine/{WebRtcDataChannelEngine.kt,ZeroDiskRelayEngine.kt,OfflineLanHttpServer.kt,TransferCoordinator.kt,TransferForegroundService.kt}`
- Create: `android/feature/transfer/src/main/java/com/liuxia/feature/transfer/picker/{DeviceMediaRepository.kt,InstalledApkExtractor.kt,StoragePermissionPolicy.kt}`
- Create: `android/feature/transfer/src/main/java/com/liuxia/feature/transfer/ui/{TransferScreen.kt,MediaPickerSheet.kt,ConfirmSaveDialog.kt}`
- Test: `android/feature/transfer/src/test/java/com/liuxia/feature/transfer/{TransferProtocolTest.kt,SafeFileNameResolverTest.kt,StoragePermissionFallbackTest.kt}`

**Interfaces:**
- Consumes: `:core:common`, `:core:network`, `:core:ui`, `io.getstream:stream-webrtc-android:1.3.10`
- Produces:
  - `TransferCoordinator`（三层自动降级：WebRTC LAN P2P → ECDH+AES-GCM 零落盘流式转发 → 断网本地 HTTP 兜底；公开 `sendExternalFiles(uris: List<Uri>)` 供处理/扫描/音视频模块一键传给电脑）
  - `@Composable fun TransferScreen(coordinator, pendingShareUris, onOpenQrScanner)`

- [ ] **Step 1: 编写协议编解码、文件名去重与权限降级失败测试**

- `TransferProtocolTest`：断言 12 字节帧头与 Web 端 `frame.ts` 字节级一致、`TEXT_MESSAGE` 双向文本帧编解码正确、未收到 `FILE_ACCEPT` 前不推流、ICE 超时 5s 自动切换零落盘流式转发状态机。
- `SafeFileNameResolverTest`（对应 Review Focus #4）：断言非法路径字符剥离与重名自动递增序号。
- `StoragePermissionFallbackTest`（对应 Review Focus #5）：断言未授 `MANAGE_EXTERNAL_STORAGE` 时「文档与压缩包」分类返回 `FallbackToSafPicker` 模式而不抛出 `SecurityException`。

- [ ] **Step 2: 运行单测确认失败**

Run: `Set-Location C:\Users\NB\.gemini\antigravity\scratch\liuxia\android; .\gradlew.bat :feature:transfer:testDebugUnitTest`
Expected: FAIL

- [ ] **Step 3: 实现 `:feature:transfer` 传输三引擎、全量手机内容选择器与交互界面**

- `DeviceMediaRepository` + `InstalledApkExtractor`：支持相册（图片/视频）、音频、文档/压缩包（带权限降级）、已安装应用 APK（`QUERY_ALL_PACKAGES` 直接流式读取 `sourceDir`）、SAF 任意文件与剪贴板文本全量浏览发送。
- `ConfirmSaveDialog` + SAF `ACTION_OPEN_DOCUMENT_TREE` 持久化保存目录（默认 `Download/流匣`）+ 双档删除开关（自动清理临时缓存默认开；发送后删除原文件默认关且配二次风险确认与系统删除确认）+ `TransferForegroundService` 后台通知栏实时速率进度条。

- [ ] **Step 4: 运行 `:feature:transfer` 单测与编译确认通过**

Run: `Set-Location C:\Users\NB\.gemini\antigravity\scratch\liuxia\android; .\gradlew.bat :feature:transfer:testDebugUnitTest :feature:transfer:compileDebugKotlin`
Expected: 全部 PASS。

- [ ] **Step 5: 提交 Task 7**

```powershell
git add android/feature/transfer android/settings.gradle.kts
git commit -m "feat(android): implement WebRTC LAN, zero-disk relay, offline HTTP transfer, and full media/APK picker"
```

---

### Task 8: Android 深度文档扫描、专业图像处理、PDF 引擎与按需离线 OCR（`:feature:docscan`）

**Files:**
- Create: `android/feature/docscan/build.gradle.kts`
- Create: `android/feature/docscan/src/main/java/com/liuxia/feature/docscan/cv/{EdgeAndQuadDetector.kt,HomographyPerspectiveWarp.kt,DocumentEnhancer.kt,ImagePrivacyProcessor.kt}`
- Create: `android/feature/docscan/src/main/java/com/liuxia/feature/docscan/pdf/{PdfEngine.kt,SignatureCanvas.kt}`
- Create: `android/feature/docscan/src/main/java/com/liuxia/feature/docscan/ocr/{OcrPackManager.kt,OfflineOcrEngine.kt}`
- Create: `android/feature/docscan/src/main/java/com/liuxia/feature/docscan/ui/{DocScanHubScreen.kt,CameraScannerScreen.kt,QuadCropAndFilterScreen.kt,ImagePrivacyScreen.kt,PdfWorkbenchScreen.kt,OcrScreen.kt}`
- Test: `android/feature/docscan/src/test/java/com/liuxia/feature/docscan/{DocumentVisionEngineTest.kt,PdfEngineTest.kt}`

**Interfaces:**
- Consumes: `:core:common`, `:core:network`, `:core:ui`, `CameraX`, `com.tom-roush:pdfbox-android:2.0.27.0`, `Tesseract4Android:4.9.0`
- Produces:
  - `EdgeAndQuadDetector.detectQuad(gray, width, height): Quad`
  - `HomographyPerspectiveWarp.computeInverseMatrix(srcQuad, dstWidth, dstHeight): DoubleArray` & `warp(pixels, srcW, srcH, srcQuad, dstW, dstH): IntArray`
  - `DocumentEnhancer.enhance(pixels, w, h, mode: EnhanceMode): IntArray`（`ORIGINAL`, `SHADOW_REMOVE`, `CRISP_BW`, `SHARPEN`）
  - `ImagePrivacyProcessor`（打码脱敏、平铺防盗水印、EXIF 全剥离、目标体积二分搜索压缩、格式转换）
  - `PdfEngine`（多图转 PDF、合并、拆分、重排、压缩、叠加签名、AES-256 加密、写入 OCR 双层可搜索文本层）
  - `OcrPackManager`（从服务端按需下载 `.traineddata` 并校验 SHA-256，支持一键卸载）
  - `@Composable fun DocScanHubScreen(onSendToComputer: (List<Uri>) -> Unit)`

- [ ] **Step 1: 编写纯 Kotlin CV 算法、边界降级与 PDF 引擎失败测试**

- `DocumentVisionEngineTest`（对应 Review Focus #5）：
  - 构造合成斜拍矩形文档像素图，断言 `EdgeAndQuadDetector` 定位误差在容忍阈值内，`HomographyPerspectiveWarp` 将倾斜四边形准确映射回目标平面；
  - 构造带渐变阴影文档图，断言 `SHADOW_REMOVE` 显著降低背景亮度方差、`CRISP_BW` 输出干净二值前景；
  - 传入全白/全黑无边框图，断言优雅回退默认内缩 10% 四边形而不除零崩溃。
- `PdfEngineTest`：断言合并两份 PDF 页数之和准确、按页码拆分与重排正确、AES-256 加密后无口令不可打开、带正确口令可解密读取，双层 PDF 可提取出写入的 OCR 文本。

- [ ] **Step 2: 运行单测确认失败**

Run: `Set-Location C:\Users\NB\.gemini\antigravity\scratch\liuxia\android; .\gradlew.bat :feature:docscan:testDebugUnitTest`
Expected: FAIL

- [ ] **Step 3: 实现 `:feature:docscan` CV 算法、图像处理、PDF 引擎、按需 OCR 与 UI**

- 纯 Kotlin CV 算法严格分离纯 JVM 像素数组核心（方便快速 JVM 单测）与 Android `Bitmap`/CameraX 适配层。
- 所有导出结果页底部提供「直接传给电脑」与「保存到指定目录」操作。

- [ ] **Step 4: 运行 `:feature:docscan` 单测与编译确认通过**

Run: `Set-Location C:\Users\NB\.gemini\antigravity\scratch\liuxia\android; .\gradlew.bat :feature:docscan:testDebugUnitTest :feature:docscan:compileDebugKotlin`
Expected: 全部 PASS。

- [ ] **Step 5: 提交 Task 8**

```powershell
git add android/feature/docscan android/settings.gradle.kts
git commit -m "feat(android): add pure-Kotlin CV document scanner, image privacy tools, PDFBox engine, and on-demand OCR"
```

---

### Task 9: Android 硬件音视频引擎（`:feature:media`）与安全保险箱/工具箱（`:feature:vault`）

**Files:**
- Create: `android/feature/media/build.gradle.kts`
- Create: `android/feature/media/src/main/java/com/liuxia/feature/media/{TargetBitrateCalculator.kt,CloudFallbackPolicy.kt,MediaTransformerEngine.kt,GifEncoder.kt}`
- Create: `android/feature/media/src/main/java/com/liuxia/feature/media/ui/{MediaStudioScreen.kt,TimelineTrimBar.kt}`
- Create: `android/feature/vault/build.gradle.kts`
- Create: `android/feature/vault/src/main/java/com/liuxia/feature/vault/{LxVaultCrypto.kt,SafeZipManager.kt,HashVerifier.kt,QrToolEngine.kt}`
- Create: `android/feature/vault/src/main/java/com/liuxia/feature/vault/ui/{VaultAndToolsScreen.kt}`
- Test: `android/feature/media/src/test/java/com/liuxia/feature/media/TargetBitrateCalculatorTest.kt`
- Test: `android/feature/vault/src/test/java/com/liuxia/feature/vault/VaultCryptoAndZipTest.kt`

**Interfaces:**
- Consumes: `:core:common`, `:core:network`, `:core:ui`, `androidx.media3:media3-transformer`, `com.google.zxing:core`, `docs/test-vectors/lxvault-golden.json`
- Produces:
  - `TargetBitrateCalculator.compute(durationMs, targetBytes, audioBitrateBps, cloudFallback): BitratePlan`
  - `MediaTransformerEngine`（按目标体积压缩、帧级时间轴裁剪、缩放旋转、提取音频、移除原声、导出 GIF，接入 `TaskPipelineEngine` 与云控降级）
  - `LxVaultCrypto.encrypt(input, output, meta, password)` & `decrypt(input, output, password): VaultMeta`（与 Web `lxvault.ts` 字节级兼容）
  - `SafeZipManager.zip(sources, dest, password?)` & `unzipSafely(zipInput, targetDir, password?)`
  - `@Composable fun MediaStudioScreen(onSendToComputer)` & `@Composable fun VaultAndToolsScreen(onSendToComputer, onTransferQrScanned)`

- [ ] **Step 1: 编写目标码率反推、云控降级、`.lxvault` 黄金向量与 Zip Slip 防护失败测试**

- `TargetBitrateCalculatorTest`（对应 Review Focus #5）：断言标准 60s 视频压至 20MB 的码率计算精度、**0 时长或极小目标体积安全夹紧并返回可读错误而不除零**、命中云控机型降级规则时自动下调分辨率与帧率档位。
- `VaultCryptoAndZipTest`（对应 Review Focus #3）：
  - 直接加载 `docs/test-vectors/lxvault-golden.json` 验证 Kotlin `LxVaultCrypto` 与 Web TypeScript 100% 互通解密与加密；
  - 断言单字节密文篡改、截断末块、错误口令均抛出认证异常且不残留半成品输出；
  - 构造含 `../../evil.txt` 条目的恶意 ZIP 断言 `unzipSafely` 立即拦截拒绝。

- [ ] **Step 2: 运行单测确认失败**

Run: `Set-Location C:\Users\NB\.gemini\antigravity\scratch\liuxia\android; .\gradlew.bat :feature:media:testDebugUnitTest :feature:vault:testDebugUnitTest`
Expected: FAIL

- [ ] **Step 3: 实现 `:feature:media` 与 `:feature:vault`**

- `MediaTransformerEngine` 使用 `androidx.media3:media3-transformer` 配合 `MediaMetadataRetriever` 缩略图时间轴裁剪条与中位切分调色板 `GifEncoder`；
- `VaultAndToolsScreen` 整合 `.lxvault` 加解密、ZIP 加密打包/安全解压、流式 SHA-256/MD5 校验与 ZXing 离线二维码扫一扫/生成（识别到官网配对二维码自动跳回互传页连接）。

- [ ] **Step 4: 运行单测与编译确认通过**

Run: `Set-Location C:\Users\NB\.gemini\antigravity\scratch\liuxia\android; .\gradlew.bat :feature:media:testDebugUnitTest :feature:vault:testDebugUnitTest :feature:media:compileDebugKotlin :feature:vault:compileDebugKotlin`
Expected: 全部 PASS。

- [ ] **Step 5: 提交 Task 9**

```powershell
git add android/feature/media android/feature/vault android/settings.gradle.kts
git commit -m "feat(android): add Media3 video/audio studio with cloud fallback and cross-platform lxvault/ZIP/QR tools"
```

---

### Task 10: Android 主壳装配（`:app`）、分享本应用、存储治理、自更新与全链路终验

**Files:**
- Create: `android/app/build.gradle.kts`, `android/app/proguard-rules.pro`, `android/app/src/main/AndroidManifest.xml`, `android/app/src/main/res/xml/{network_security_config.xml,file_paths.xml}`
- Create: `android/app/src/main/java/com/liuxia/app/{LiuxiaApplication.kt,MainActivity.kt,LiuxiaAppShell.kt}`
- Create: `android/app/src/main/java/com/liuxia/app/profile/{ProfileScreen.kt,ShareAppSheet.kt,StorageGovernanceScreen.kt,AppUpdater.kt,SettingsAndPrivacyScreen.kt}`
- Create: `README.md`, `docs/architecture.md`, `docs/transfer-protocol.md`
- Test: `android/app/src/test/java/com/liuxia/app/{AppUpdaterAndShareTest.kt}`

**Interfaces:**
- Consumes: `:core:common`, `:core:ui`, `:core:network`, `:feature:transfer`, `:feature:docscan`, `:feature:media`, `:feature:vault`
- Produces: 可直接发布到官网与 GitHub Releases 的 `arm64-v8a` / `armeabi-v7a` / `universal` APK，以及完整的开源仓库与自部署交付物

- [ ] **Step 1: 编写应用内更新哈希校验与分享下载链接构造失败测试**

在 `AppUpdaterAndShareTest` 断言：
- `ShareAppLinkBuilder` 在有官方域名时拼出 `<origin>/dl/latest` 与纯中文分享文案，无公网时回退局域网地址；
- `AppUpdater` 仅当下载 APK 实测 SHA-256 与服务端返回一致才放行安装 Intent，哈希不匹配立即删除损坏 APK 并报错；
- `deviceHash` 重置后生成全新 UUID 且不依赖任何硬件 ID。

- [ ] **Step 2: 运行单测确认失败**

Run: `Set-Location C:\Users\NB\.gemini\antigravity\scratch\liuxia\android; .\gradlew.bat :app:testDebugUnitTest`
Expected: FAIL

- [ ] **Step 3: 实现 `:app` 主壳、分享本应用、存储治理、自更新、隐私设置与开源文档**

- `LiuxiaAppShell` 集成 `LiquidGlassBottomBar`（4 主入口：**互传** / **处理**（聚合文档扫描/图像隐私/PDF/OCR 与音视频工坊）/ **工具**（保险箱/ZIP/哈希/二维码）/ **我的**），处理页与工具页完成后点击「直接传给电脑」无缝切入互传页并预选待发文件。
- `ShareAppSheet` 提供：一键复制官方下载链接、纯中文二维码分享卡片、系统分享面板与直接分享本机 APK。
- `StorageGovernanceScreen` 分类展示临时缓存、传输缓存、OCR 模型包占用并支持一键清理、单项卸载与自动回收开关。
- `AndroidManifest.xml` 声明官网直装所需权限（`REQUEST_INSTALL_PACKAGES`, `QUERY_ALL_PACKAGES`, 可选 `MANAGE_EXTERNAL_STORAGE`, `CAMERA`, `FOREGROUND_SERVICE_DATA_SYNC`, `POST_NOTIFICATIONS`）与 `FileProvider`、`network_security_config.xml`。
- 完善根目录 `README.md`、`THIRD_PARTY_NOTICES.md`、`docs/architecture.md`、`docs/transfer-protocol.md`。

- [ ] **Step 4: 执行全栈全量自动化测试、APK 体积核查与真实端到端回归**

1. Go 全量测试与 Linux 静态交叉编译验证：
   `Set-Location C:\Users\NB\.gemini\antigravity\scratch\liuxia\server; go test -v ./...`
2. Web 全量测试与生产构建验证：
   `Set-Location C:\Users\NB\.gemini\antigravity\scratch\liuxia\web; npm test; npm run build`
3. Android 全模块单测与 Debug/Release 构建（核查 `arm64-v8a` APK 体积与 R8 压缩结果）：
   `Set-Location C:\Users\NB\.gemini\antigravity\scratch\liuxia\android; .\gradlew.bat testDebugUnitTest assembleDebug assembleRelease`
4. 启动真实 Go 服务端托管 `web/dist`，上传编译产出的 `arm64-v8a` APK 至后台发布，实测：
   - 电脑端（1440×900）与移动端（390×844）官网首页、更新日志、`/dl/latest` 下载与微信引导遮罩；
   - 管理后台 5 面板全操作；
   - 双浏览器端到端文件互传（确认保存弹窗 + 零落盘验证 + SHA-256 校验）与 `.lxvault` 离线加解密；
   - 核验视觉截图确认大厂纯中文高级质感、无 AI 味、无英文小字。

- [ ] **Step 5: 最终提交与工作区清理验证**

```powershell
git add android README.md THIRD_PARTY_NOTICES.md docs
git commit -m "feat(app): assemble LiuXia Android shell, share-app, storage governance, updater, and docs"
git status
```
Expected: 工作树干净，全栈测试全部通过。
