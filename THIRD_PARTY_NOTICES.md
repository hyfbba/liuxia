# 第三方开源组件与协议声明（Third-Party Notices）

本项目「流匣（LiuXia）」基于 Apache License 2.0 开源，构建过程中依赖以下优秀开源组件（均采用商业与开源友好的 Apache-2.0 / MIT / BSD 协议）：

## 服务端（Go）
- **modernc.org/sqlite** — BSD-3-Clause（纯 Go 嵌入式 SQLite 引擎）
- **github.com/gorilla/websocket** — BSD-2-Clause（WebSocket 协议实现）
- **golang.org/x/crypto** — BSD-3-Clause（bcrypt 密码哈希）

## 网页官网与后台（TypeScript / React）
- **React & React DOM** — MIT
- **Vite & Vitest** — MIT
- **qrcode** — MIT（网页端配对二维码矢量生成）

## 安卓原生客户端（Kotlin / Jetpack Compose）
- **Kyant0/AndroidLiquidGlass (`io.github.kyant0:backdrop`)** — Apache-2.0（酷安社区同源 AGSL 液态玻璃折射与毛玻璃组件）
- **Jetpack Compose & AndroidX Core / CameraX / DocumentFile / ExifInterface** — Apache-2.0
- **AndroidX Media3 Transformer (`androidx.media3:media3-transformer`)** — Apache-2.0（硬件编解码音视频处理管线）
- **GetStream WebRTC Android (`io.getstream:stream-webrtc-android`)** — Apache-2.0 / BSD-3-Clause（端到端加密 WebRTC DataChannel）
- **PDFBox-Android (`com.tom-roush:pdfbox-android`)** — Apache-2.0（离线 PDF 处理与双层文本生成）
- **Tesseract4Android** — Apache-2.0（离线 OCR 推理引擎；语言数据文件按需由服务端下发）
- **ZXing Core (`com.google.zxing:core`)** — Apache-2.0（离线二维码与条码解析/生成）
- **OkHttp & Kotlinx Serialization / Coroutines** — Apache-2.0
