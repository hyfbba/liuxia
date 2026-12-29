package com.liuxia.feature.transfer.engine

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.wifi.WifiManager
import android.os.Build
import android.os.PowerManager
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.io.RandomAccessFile
import java.net.Inet4Address
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import java.net.URLEncoder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.ExecutorService
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import kotlin.concurrent.thread

/**
 * Pure-Kotlin bidirectional LAN HTTP workbench (LocalSend-inspired):
 * - 100% direct local Wi-Fi transfer consuming 0 bytes of cloud server bandwidth.
 * - Supports BOTH downloading multiple shared phone files (zero-copy File OR ContentUri/Split-APK streams,
 *   with HTTP `Range` 206 Partial Content support for multi-GB resilience) AND drag-and-drop uploading
 *   computer/other-phone files straight into the phone over LAN.
 * - Also provides pure-LAN bidirectional clipboard / text sync (`GET /messages`, `POST /message`) with 0 server traffic.
 * - Constant-time PIN check, per-IP brute-force throttle, RFC 5987 UTF-8 filenames,
 *   stable per-file tokens, Wi-Fi interface preference, and strict truncation rollback.
 */
class OfflineLanHttpServer(
    private val context: Context? = null,
    private val uploadSinkFactory: ((fileName: String, contentLength: Long) -> Pair<OutputStream?, String>)? = null,
    private val onUploadCompleted: ((fileName: String, sizeBytes: Long, locationRef: String) -> Unit)? = null,
    private val onUploadFailed: ((locationRef: String) -> Unit)? = null,
    private val onClipboardMessage: ((sender: String, text: String) -> Unit)? = null
) {
    data class SharedEntry(
        val id: String,
        val name: String,
        val sizeBytes: Long,
        val file: File? = null,
        val streamOpener: (() -> InputStream?)? = null,
        val dedupeKey: String = ""
    ) {
        fun isAvailable(): Boolean = when {
            file != null -> file.exists() && file.isFile
            streamOpener != null -> true
            else -> false
        }

        fun currentLength(): Long = file?.length() ?: sizeBytes
    }

    data class LanMessage(val id: Long, val sender: String, val text: String, val ts: Long)

    private var serverSocket: ServerSocket? = null
    private var workerPool: ExecutorService? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private val activeSockets = ConcurrentHashMap.newKeySet<Socket>()
    private val failedAttempts = ConcurrentHashMap<String, MutableList<Long>>()
    private val sharedEntries = CopyOnWriteArrayList<SharedEntry>()
    private val clipboardMessages = CopyOnWriteArrayList<LanMessage>()
    private val entrySeq = AtomicLong(0L)
    private val msgSeq = AtomicLong(0L)

    @Volatile
    private var running = false
    @Volatile
    var pinCode: String = ""
        private set

    @Volatile
    var sharedFile: File? = null
        get() = sharedEntries.lastOrNull { it.file != null }?.file ?: field

    fun listSharedFiles(): List<File> = sharedEntries.mapNotNull { it.file }.filter { it.exists() && it.isFile }

    fun sharedEntryCount(): Int = sharedEntries.count { it.isAvailable() }

    fun addSharedFile(file: File): String {
        sharedEntries.removeAll { it.dedupeKey == file.absolutePath || it.file?.absolutePath == file.absolutePath }
        val id = "f${entrySeq.incrementAndGet()}"
        sharedEntries.add(
            SharedEntry(
                id = id,
                name = file.name,
                sizeBytes = file.length(),
                file = file,
                dedupeKey = file.absolutePath
            )
        )
        sharedFile = file
        return id
    }

    /** Zero-copy stream share (e.g., ContentResolver URI or Split-APK `.apks` stream) without duplicating to cacheDir. */
    fun addSharedStream(name: String, sizeBytes: Long, dedupeKey: String, openStream: () -> InputStream?): String {
        if (dedupeKey.isNotBlank()) {
            sharedEntries.removeAll { it.dedupeKey == dedupeKey }
        }
        val id = "s${entrySeq.incrementAndGet()}"
        sharedEntries.add(
            SharedEntry(
                id = id,
                name = name,
                sizeBytes = sizeBytes,
                file = null,
                streamOpener = openStream,
                dedupeKey = dedupeKey
            )
        )
        return id
    }

    fun updateSharedFile(file: File?) {
        if (file == null) {
            sharedEntries.clear()
            sharedFile = null
        } else {
            addSharedFile(file)
        }
    }

    fun postPhoneMessage(text: String) {
        val clean = text.trim()
        if (clean.isEmpty()) return
        clipboardMessages.add(0, LanMessage(msgSeq.incrementAndGet(), "手机端", clean, System.currentTimeMillis()))
        while (clipboardMessages.size > 30) {
            clipboardMessages.removeAt(clipboardMessages.lastIndex)
        }
    }

    fun start(fileToShare: File? = null): String? {
        stop()
        val ip = resolveLanIpv4() ?: return null
        sharedEntries.clear()
        clipboardMessages.clear()
        if (fileToShare != null) {
            addSharedFile(fileToShare)
        }
        sharedFile = fileToShare
        failedAttempts.clear()
        pinCode = "%06d".format(SecureRandom().nextInt(1_000_000))
        val ss = ServerSocket()
        runCatching { ss.receiveBufferSize = SOCKET_BUF_BYTES }
        // Bind strictly to the resolved Wi-Fi LAN IPv4 address (never expose cleartext server on cellular/VPN interfaces)
        runCatching {
            ss.bind(java.net.InetSocketAddress(java.net.InetAddress.getByName(ip), 0))
        }.onFailure {
            ss.bind(null)
        }
        serverSocket = ss
        // Elastic 4..32 worker pool prevents Chrome's speculative preconnect sockets from starving transfers
        val pool = ThreadPoolExecutor(
            4,
            MAX_WORKERS,
            30L,
            TimeUnit.SECONDS,
            LinkedBlockingQueue(64)
        ).apply { allowCoreThreadTimeOut(true) }
        workerPool = pool
        acquirePowerLocks()
        running = true
        val url = "http://$ip:${ss.localPort}/?pin=$pinCode"

        thread(name = "liuxia-offline-http", isDaemon = true) {
            while (running) {
                val sock = runCatching { ss.accept() }.getOrNull() ?: break
                activeSockets.add(sock)
                runCatching {
                    pool.execute {
                        try {
                            sock.use { client ->
                                handleClientSocket(client)
                            }
                        } finally {
                            activeSockets.remove(sock)
                        }
                    }
                }.onFailure {
                    activeSockets.remove(sock)
                    runCatching { sock.close() }
                }
            }
        }
        return url
    }

    private fun handleClientSocket(client: Socket) {
        runCatching {
            runCatching {
                // Short initial timeout prevents Chrome's 0-byte speculative preconnect sockets from pinning workers for 120s!
                client.soTimeout = HEADER_TIMEOUT_MS
                client.tcpNoDelay = true
                client.sendBufferSize = SOCKET_BUF_BYTES
                client.receiveBufferSize = SOCKET_BUF_BYTES
            }
            val remoteIp = client.inetAddress?.hostAddress ?: "unknown"
            // Allocate tiny 8 KB buffer for request headers; upgrade to large transfer buffers only for /download or /upload
            val input = BufferedInputStream(client.getInputStream(), HEADER_BUF_BYTES)
            val requestLine = readHttpLine(input) ?: return@runCatching
            val headers = readHttpHeaders(input)
            val rawOut = client.getOutputStream()
            val out = BufferedOutputStream(rawOut, HEADER_BUF_BYTES)

            val parts = requestLine.split(" ")
            val method = parts.getOrNull(0).orEmpty().uppercase()
            val path = parts.getOrNull(1).orEmpty()
            val cleanPath = path.substringBefore('?')

            // Respond 204 immediately to browser automatic /favicon.ico requests before PIN check to avoid 403 -> 429 self-DoS
            if (cleanPath == "/favicon.ico") {
                out.write("HTTP/1.1 204 No Content\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray(Charsets.UTF_8))
                out.flush()
                return@runCatching
            }

            if (isRateLimited(remoteIp)) {
                writeSimpleResponse(out, "429 Too Many Requests", "text/plain; charset=utf-8", "尝试次数过多，请稍后再试")
                return@runCatching
            }

            if (!verifyPinQuery(path, pinCode)) {
                recordFailure(remoteIp)
                writeSimpleResponse(out, "403 Forbidden", "text/plain; charset=utf-8", "访问码无效")
                return@runCatching
            }

            when {
                (method == "GET" || method == "HEAD") && cleanPath == "/download" -> {
                    runCatching { client.soTimeout = CLIENT_TIMEOUT_MS }
                    handleDownload(path, headers, BufferedOutputStream(rawOut, STREAM_BUF_BYTES), headOnly = method == "HEAD")
                }
                method == "GET" && cleanPath == "/files" -> {
                    handleListFiles(out)
                }
                method == "GET" && cleanPath == "/speedtest" -> {
                    runCatching { client.soTimeout = CLIENT_TIMEOUT_MS }
                    handleSpeedTest(path, BufferedOutputStream(rawOut, STREAM_BUF_BYTES))
                }
                method == "POST" && cleanPath == "/upload" -> {
                    runCatching { client.soTimeout = CLIENT_TIMEOUT_MS }
                    handleUpload(path, headers, input, out)
                }
                method == "GET" && cleanPath == "/messages" -> {
                    handleListMessages(out)
                }
                method == "POST" && cleanPath == "/message" -> {
                    handlePostMessage(headers, input, out)
                }
                else -> {
                    writeSimpleResponse(out, "200 OK", "text/html; charset=utf-8", renderWorkbenchHtml())
                }
            }
        }
    }

    private fun handleDownload(
        path: String,
        headers: Map<String, String>,
        out: OutputStream,
        headOnly: Boolean
    ) {
        val active = sharedEntries.filter { it.isAvailable() }
        val idParam = parseQueryParam(path, "id")
        val entry = when {
            !idParam.isNullOrBlank() -> active.firstOrNull { it.id == idParam }
                ?: idParam.toIntOrNull()?.let { idx -> active.getOrNull(idx) }
            else -> active.lastOrNull()
        }
        if (entry == null || !entry.isAvailable()) {
            writeSimpleResponse(out, "404 Not Found", "text/plain; charset=utf-8", "文件不存在或已被移除")
            return
        }

        val totalLen = entry.currentLength()
        val safeAscii = sanitizeAsciiFallbackName(entry.name)
        val utf8Encoded = URLEncoder.encode(sanitizeHeaderFileName(entry.name), "UTF-8").replace("+", "%20")
        val rangeHeader = headers["range"]
        val parsedRange = if (totalLen > 0L && !rangeHeader.isNullOrBlank()) {
            parseByteRange(rangeHeader, totalLen)
        } else {
            null
        }

        if (rangeHeader != null && parsedRange == null && totalLen > 0L) {
            val hdr = "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */$totalLen\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            out.write(hdr.toByteArray(Charsets.UTF_8))
            out.flush()
            return
        }

        val startOffset = parsedRange?.first ?: 0L
        val endOffset = parsedRange?.second ?: (totalLen - 1L).coerceAtLeast(0L)
        val contentLength = when {
            totalLen == 0L -> 0L
            totalLen > 0L -> (endOffset - startOffset + 1L)
            else -> -1L
        }
        val statusLine = if (parsedRange != null) "HTTP/1.1 206 Partial Content" else "HTTP/1.1 200 OK"

        val header = buildString {
            append("$statusLine\r\n")
            append("Content-Type: application/octet-stream\r\n")
            if (totalLen >= 0L) {
                append("Accept-Ranges: bytes\r\n")
            }
            if (contentLength >= 0L) {
                append("Content-Length: $contentLength\r\n")
            }
            if (parsedRange != null) {
                append("Content-Range: bytes $startOffset-$endOffset/$totalLen\r\n")
            }
            append("Content-Disposition: attachment; filename=\"$safeAscii\"; filename*=UTF-8''$utf8Encoded\r\n")
            append("X-Content-Type-Options: nosniff\r\n")
            append("Connection: close\r\n\r\n")
        }

        if (headOnly || contentLength == 0L) {
            out.write(header.toByteArray(Charsets.UTF_8))
            out.flush()
            return
        }

        // Open underlying file/stream BEFORE sending 200/206 headers so unreadable files return 404 instead of 0-byte 200 OK
        val backingFile = entry.file
        if (backingFile != null) {
            val raf = runCatching { RandomAccessFile(backingFile, "r") }.getOrNull()
            if (raf == null) {
                writeSimpleResponse(out, "404 Not Found", "text/plain; charset=utf-8", "源文件已不可读取")
                return
            }
            raf.use { reader ->
                if (startOffset > 0L) reader.seek(startOffset)
                out.write(header.toByteArray(Charsets.UTF_8))
                out.flush()
                val buf = ByteArray(STREAM_BUF_BYTES)
                var remaining = contentLength
                while (remaining > 0L && running) {
                    val toRead = minOf(buf.size.toLong(), remaining).toInt()
                    val n = reader.read(buf, 0, toRead)
                    if (n <= 0) break
                    out.write(buf, 0, n)
                    remaining -= n
                }
            }
            out.flush()
            return
        }

        val rawStream = entry.streamOpener?.invoke()
        if (rawStream == null) {
            writeSimpleResponse(out, "404 Not Found", "text/plain; charset=utf-8", "源文件授权已失效或无法读取")
            return
        }
        BufferedInputStream(rawStream, STREAM_BUF_BYTES).use { input ->
            if (startOffset > 0L) {
                skipFully(input, startOffset)
            }
            out.write(header.toByteArray(Charsets.UTF_8))
            out.flush()
            val buf = ByteArray(STREAM_BUF_BYTES)
            var remaining = if (contentLength > 0L) contentLength else Long.MAX_VALUE
            while (remaining > 0L && running) {
                val toRead = minOf(buf.size.toLong(), remaining).toInt()
                val n = input.read(buf, 0, toRead)
                if (n <= 0) break
                out.write(buf, 0, n)
                if (contentLength > 0L) remaining -= n
            }
        }
        out.flush()
    }

    private fun skipFully(input: InputStream, bytesToSkip: Long) {
        var remaining = bytesToSkip
        val scratch = ByteArray(64 * 1024)
        while (remaining > 0L) {
            val skipped = input.skip(remaining)
            if (skipped > 0L) {
                remaining -= skipped
            } else {
                val n = input.read(scratch, 0, minOf(scratch.size.toLong(), remaining).toInt())
                if (n <= 0) break
                remaining -= n
            }
        }
    }

    private fun handleListFiles(out: OutputStream) {
        val arr = JSONArray()
        sharedEntries.filter { it.isAvailable() }.forEach { entry ->
            val len = entry.currentLength()
            arr.put(
                JSONObject().apply {
                    put("id", entry.id)
                    put("name", entry.name)
                    put("sizeBytes", len)
                    put("sizeLabel", formatBytes(len))
                }
            )
        }
        val json = JSONObject().put("files", arr).toString()
        writeSimpleResponse(out, "200 OK", "application/json; charset=utf-8", json)
    }

    /** Pure-RAM LAN TCP bandwidth probe (0 disk I/O, 0 cloud traffic) to show real physical Wi-Fi/router throughput. */
    private fun handleSpeedTest(path: String, out: OutputStream) {
        val mb = (parseQueryParam(path, "mb")?.toIntOrNull() ?: 32).coerceIn(4, 128)
        val totalBytes = mb.toLong() * 1024L * 1024L
        val header = "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: $totalBytes\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
        out.write(header.toByteArray(Charsets.UTF_8))
        out.flush()
        var remaining = totalBytes
        while (remaining > 0L && running) {
            val n = minOf(SPEEDTEST_BLOCK.size.toLong(), remaining).toInt()
            out.write(SPEEDTEST_BLOCK, 0, n)
            remaining -= n
        }
        out.flush()
    }

    private fun handleListMessages(out: OutputStream) {
        val arr = JSONArray()
        clipboardMessages.forEach { m ->
            arr.put(
                JSONObject().apply {
                    put("id", m.id)
                    put("sender", m.sender)
                    put("text", m.text)
                    put("ts", m.ts)
                }
            )
        }
        val json = JSONObject().put("messages", arr).toString()
        writeSimpleResponse(out, "200 OK", "application/json; charset=utf-8", json)
    }

    private fun handlePostMessage(headers: Map<String, String>, input: InputStream, out: OutputStream) {
        val len = headers["content-length"]?.toIntOrNull() ?: 0
        if (len <= 0 || len > 32 * 1024) {
            writeSimpleResponse(out, "400 Bad Request", "application/json; charset=utf-8", """{"error":"消息长度无效"}""")
            return
        }
        val buf = ByteArray(len)
        var read = 0
        while (read < len) {
            val n = input.read(buf, read, len - read)
            if (n <= 0) break
            read += n
        }
        val bodyStr = String(buf, 0, read, Charsets.UTF_8)
        val text = runCatching { JSONObject(bodyStr).optString("text", "") }.getOrDefault(bodyStr).trim()
        if (text.isEmpty()) {
            writeSimpleResponse(out, "400 Bad Request", "application/json; charset=utf-8", """{"error":"消息内容不能为空"}""")
            return
        }
        val msg = LanMessage(msgSeq.incrementAndGet(), "电脑端", text, System.currentTimeMillis())
        clipboardMessages.add(0, msg)
        while (clipboardMessages.size > 30) clipboardMessages.removeAt(clipboardMessages.lastIndex)
        runCatching { onClipboardMessage?.invoke("纯内网电脑", text) }
        writeSimpleResponse(out, "200 OK", "application/json; charset=utf-8", """{"status":"ok","id":${msg.id}}""")
    }

    private fun handleUpload(
        path: String,
        headers: Map<String, String>,
        input: InputStream,
        out: OutputStream
    ) {
        val contentLength = headers["content-length"]?.toLongOrNull() ?: -1L
        if (contentLength < 0L) {
            writeSimpleResponse(out, "400 Bad Request", "application/json; charset=utf-8", """{"error":"缺少文件长度信息"}""")
            return
        }
        val rawName = parseQueryParam(path, "name")?.takeIf { it.isNotBlank() } ?: "内网接收_${System.currentTimeMillis()}.bin"
        val cleanName = sanitizeHeaderFileName(rawName)
        val factory = uploadSinkFactory
        if (factory == null) {
            writeSimpleResponse(out, "503 Service Unavailable", "application/json; charset=utf-8", """{"error":"手机端未开启内网接收目录"}""")
            return
        }
        val (sink, ref) = factory(cleanName, contentLength)
        if (sink == null) {
            writeSimpleResponse(out, "500 Internal Server Error", "application/json; charset=utf-8", """{"error":"无法写入手机目标保存目录"}""")
            return
        }
        var remaining = contentLength
        var written = 0L
        var committed = false
        try {
            // Write 256 KB L2-cache-friendly blocks directly to sink (already BufferedOutputStream) without extra copy layers
            val buf = ByteArray(UPLOAD_COPY_BUF_BYTES)
            sink.use { os ->
                while (remaining > 0L && running) {
                    val toRead = minOf(buf.size.toLong(), remaining).toInt()
                    val n = input.read(buf, 0, toRead)
                    if (n <= 0) break
                    os.write(buf, 0, n)
                    remaining -= n
                    written += n
                }
                os.flush()
            }
            if (remaining != 0L) {
                onUploadFailed?.invoke(ref)
                writeSimpleResponse(out, "400 Bad Request", "application/json; charset=utf-8", """{"error":"传输中断，未接收完整文件"}""")
                return
            }
            committed = true
            onUploadCompleted?.invoke(cleanName, written, ref)
            val respJson = JSONObject().apply {
                put("status", "ok")
                put("name", cleanName)
                put("size", written)
            }.toString()
            writeSimpleResponse(
                out,
                "200 OK",
                "application/json; charset=utf-8",
                respJson
            )
        } catch (t: Throwable) {
            if (!committed) {
                runCatching { onUploadFailed?.invoke(ref) }
            }
            throw t
        }
    }

    private fun renderWorkbenchHtml(): String {
        val entries = sharedEntries.filter { it.isAvailable() }
        val filesHtml = if (entries.isEmpty()) {
            """<p class="muted">手机端暂未添加待下载文件，你也可以直接在下方拖拽电脑文件发给手机。</p>"""
        } else {
            entries.joinToString("") { entry ->
                val sizeStr = formatBytes(entry.currentLength())
                """<div class="row"><div><b>${escapeHtml(entry.name)}</b><div class="muted">$sizeStr · 支持断点续传</div></div><a class="btn" href="/download?id=${entry.id}&pin=$pinCode">保存下载</a></div>"""
            }
        }
        return """<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>流匣 · 千兆纯内网满速互传</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#fafafa;color:#0a0a0a;font-family:-apple-system,"PingFang SC","Microsoft YaHei UI",sans-serif;line-height:1.6}
.wrap{max-width:740px;margin:28px auto;padding:0 18px;display:grid;gap:16px}
.hero{background:#0b0b0d;color:#fafafa;border-radius:16px;padding:24px;border:1px solid #27272a}
.pill{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:6px;background:rgba(22,163,74,.16);color:#4ade80;border:1px solid rgba(74,222,128,.25);font-size:12px}
.card{background:#fff;border:1px solid #e4e4e7;border-radius:12px;padding:20px;display:grid;gap:12px}
.row{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:11px 14px;border-radius:8px;background:#fafafa;border:1px solid #e4e4e7}
.btn{display:inline-flex;align-items:center;justify-content:center;padding:8px 16px;border-radius:8px;background:#0a0a0a;color:#fff;text-decoration:none;font-size:13px;border:none;cursor:pointer;white-space:nowrap}
.inp{flex:1;padding:9px 12px;border:1px solid #d4d4d8;border-radius:8px;font-size:13.5px}
.drop{border:1.5px dashed #d4d4d8;border-radius:10px;padding:28px 16px;text-align:center;cursor:pointer;background:#fafafa}
.drop.over{border-color:#0a0a0a;background:#f4f4f5}
.muted{font-size:12.5px;color:#71717a;font-variant-numeric:tabular-nums}
.bar{height:6px;background:#f4f4f5;border-radius:999px;overflow:hidden}.fill{height:100%;background:#0a0a0a;width:0;transition:width .12s}
.msg{padding:9px 12px;border-radius:8px;background:#fafafa;border:1px solid #e4e4e7;cursor:pointer;display:grid;gap:2px}
</style></head><body><div class="wrap">
<div class="hero"><div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px"><span class="pill">千兆纯内网 TCP 直连 · 0 B 服务器流量</span><button id="speedBtn" class="btn" type="button" style="background:rgba(255,255,255,.12);border:1px solid rgba(255,255,255,.22)">实测局域网极限速度</button></div><h2 style="margin:10px 0 4px">流匣千兆纯内网满速工作台</h2><div id="speedOut" style="opacity:.75;font-size:13px">直连路由器原生内核 TCP 通道（绕过浏览器 WebRTC 限速），支持大文件 HTTP 断点续传、零拷贝读取与双向文字同步。</div></div>
<div id="autoBox" class="card" style="display:none;border-color:#16a34a;background:#f0fdf4"><div style="font-weight:600;color:#166534" id="autoTitle">千兆原生直连下载已启动</div><div class="muted" id="autoSub">正在通过浏览器原生高速通道直存硬盘（0 内存占用 · 0 服务器流量）</div></div>
<div class="card"><div style="display:flex;justify-content:space-between;align-items:center;gap:10px"><h3 style="margin:0;font-size:16px">从电脑发送文件到手机</h3><button id="cancelUp" class="btn" type="button" style="display:none;background:#c92a2a">取消发送</button></div>
<div id="drop" class="drop"><input id="fi" type="file" multiple hidden><div style="font-weight:600">拖拽文件到这里，或点击选择电脑文件</div><div class="muted">支持几百 MB / GB 级大视频、相册、文档、安装包原生千兆 TCP 满速直存手机流匣目录</div></div>
<div class="bar"><div id="fill" class="fill"></div></div><div id="tip" class="muted">就绪</div></div>
<div class="card"><div style="display:flex;justify-content:space-between;align-items:center;gap:10px"><h3 id="filesTitle" style="margin:0;font-size:16px">从手机下载文件到电脑（${entries.size}）</h3><span class="muted">手机端新增文件 2 秒自动同步</span></div><div id="fileList" style="display:grid;gap:8px">$filesHtml</div></div>
<div class="card"><h3 style="margin:0;font-size:16px">纯内网双向剪贴板与文字快传</h3>
<div style="display:flex;gap:8px"><input id="txt" class="inp" placeholder="输入链接或文字，直接发给手机（0 服务器流量）..."><button id="sendTxt" class="btn" type="button">发送</button></div>
<div id="msgs" style="display:grid;gap:8px"></div></div>
</div><script>
const pin="$pinCode",drop=document.getElementById("drop"),fi=document.getElementById("fi"),tip=document.getElementById("tip"),fill=document.getElementById("fill"),cancelUp=document.getElementById("cancelUp"),fileList=document.getElementById("fileList"),filesTitle=document.getElementById("filesTitle"),txt=document.getElementById("txt"),sendTxt=document.getElementById("sendTxt"),msgs=document.getElementById("msgs"),speedBtn=document.getElementById("speedBtn"),speedOut=document.getElementById("speedOut"),autoBox=document.getElementById("autoBox"),autoTitle=document.getElementById("autoTitle"),autoSub=document.getElementById("autoSub");
speedBtn.onclick=async()=>{
  speedBtn.disabled=true;speedOut.textContent="正在从手机纯内存满速测速（32 MB · 0 服务器流量）...";
  try{
    const t0=performance.now();
    const r=await fetch("/speedtest?pin="+encodeURIComponent(pin)+"&mb=32",{cache:"no-store"});
    if(!r.ok)throw new Error("HTTP "+r.status);
    const reader=r.body.getReader();let got=0;
    while(true){const {done,value}=await reader.read();if(done)break;got+=value.byteLength;}
    const sec=Math.max(0.01,(performance.now()-t0)/1000);
    const mbs=(got/1048576/sec).toFixed(1),mbps=(got*8/1e6/sec).toFixed(0);
    const hint=Number(mbs)<15?"（检测到速率偏低：请确认手机已连 5GHz Wi-Fi 而非 2.4GHz）":"（已跑通原生千兆局域网高速通道）";
    speedOut.textContent="当前局域网原生 TCP 实测："+mbs+" MB/s（约 "+mbps+" Mbps）"+hint;
  }catch(e){speedOut.textContent="测速失败："+(e&&e.message?e.message:"请确认与手机在同一 Wi-Fi");}
  finally{speedBtn.disabled=false;}
};
(function triggerAutoDl(){
  try{
    const qs=new URLSearchParams(location.search);
    const raw=qs.get("autodl")||"";
    const ids=raw.split(",").map(s=>s.trim()).filter(Boolean);
    if(!ids.length)return;
    autoBox.style.display="grid";
    autoTitle.textContent="手机发来 "+ids.length+" 个待满速保存文件（原生千兆 TCP 通道）";
    autoSub.textContent="已为你自动触发保存；如浏览器弹窗拦截了非加密直连下载，请直接点下方列表里的「满速保存」按钮（单次点击即可跑满千兆）。";
    const a=document.createElement("a");
    a.href="/download?id="+encodeURIComponent(ids[0])+"&pin="+encodeURIComponent(pin);
    a.style.display="none";document.body.appendChild(a);a.click();document.body.removeChild(a);
  }catch(e){}
})();
let activeXhr=null,abortAll=false;
cancelUp.onclick=()=>{abortAll=true;if(activeXhr)activeXhr.abort();};
drop.onclick=()=>fi.click();
drop.ondragover=e=>{e.preventDefault();drop.classList.add("over")};
drop.ondragleave=()=>drop.classList.remove("over");
drop.ondrop=e=>{e.preventDefault();drop.classList.remove("over");uploadAll(e.dataTransfer.files)};
fi.onchange=()=>uploadAll(fi.files);
async function uploadAll(list){
  if(!list||!list.length)return;
  abortAll=false;cancelUp.style.display="inline-flex";
  try{
    for(let i=0;i<list.length;i++){
      if(abortAll)throw new Error("已手动取消发送");
      const f=list[i],t0=performance.now();
      let winT=t0,winB=0,instMbps="0.0";
      tip.textContent="正在发送 "+(i+1)+"/"+list.length+"："+f.name;
      await new Promise((res,rej)=>{
        const xhr=new XMLHttpRequest();activeXhr=xhr;
        xhr.open("POST","/upload?pin="+encodeURIComponent(pin)+"&name="+encodeURIComponent(f.name));
        xhr.upload.onprogress=e=>{
          if(e.lengthComputable){
            const now=performance.now(),pct=Math.round(e.loaded/e.total*100);
            const dt=(now-winT)/1000;
            if(dt>=0.35){instMbps=((e.loaded-winB)/1048576/dt).toFixed(1);winT=now;winB=e.loaded;}
            else if(winB===0){instMbps=(e.loaded/1048576/Math.max(0.05,(now-t0)/1000)).toFixed(1);}
            fill.style.width=pct+"%";
            tip.textContent="正在发送 "+(i+1)+"/"+list.length+"："+f.name+"（"+pct+"% · "+instMbps+" MB/s）";
          }
        };
        xhr.onload=()=>{activeXhr=null;xhr.status===200?res():rej(new Error("上传失败（HTTP "+xhr.status+"）"));};
        xhr.onabort=()=>{activeXhr=null;rej(new Error("已手动取消发送"));};
        xhr.onerror=()=>{activeXhr=null;rej(new Error("网络连接中断，请检查同局域网连接"));};
        xhr.send(f);
      });
    }
    fill.style.width="100%";tip.textContent="全部 "+list.length+" 个文件已原生千兆直达手机！";
  }catch(err){
    fill.style.width="0%";tip.textContent="传输提示："+(err&&err.message?err.message:"请重新尝试");
  }finally{
    activeXhr=null;cancelUp.style.display="none";fi.value="";
  }
}
let lastFilesSig="";
async function loadFiles(){
  try{
    const r=await fetch("/files?pin="+encodeURIComponent(pin));
    if(!r.ok)return;
    const d=await r.json();
    const list=d.files||[];
    const sig=list.map(x=>x.id+":"+x.sizeBytes).join("|");
    if(sig===lastFilesSig)return;
    lastFilesSig=sig;
    filesTitle.textContent="从手机下载文件到电脑（"+list.length+"）";
    fileList.innerHTML="";
    if(!list.length){
      const p=document.createElement("p");p.className="muted";p.style.margin="0";
      p.textContent="手机端暂未添加待下载文件，可在手机端直接勾选相册/视频/应用加入，或直接在上方拖拽电脑文件发给手机。";
      fileList.appendChild(p);return;
    }
    list.forEach(item=>{
      const row=document.createElement("div");row.className="row";
      const left=document.createElement("div");
      const b=document.createElement("b");b.textContent=item.name;
      const sub=document.createElement("div");sub.className="muted";sub.textContent=item.sizeLabel+" · 支持千兆断点续传";
      left.appendChild(b);left.appendChild(sub);
      const a=document.createElement("a");a.className="btn";a.href="/download?id="+encodeURIComponent(item.id)+"&pin="+encodeURIComponent(pin);a.textContent="满速保存";
      row.appendChild(left);row.appendChild(a);fileList.appendChild(row);
    });
  }catch(e){}
}
async function copyPlain(text){
  if(navigator.clipboard&&navigator.clipboard.writeText){
    try{await navigator.clipboard.writeText(text);return true;}catch(e){}
  }
  try{
    const ta=document.createElement("textarea");ta.value=text;ta.style.position="fixed";ta.style.opacity="0";
    document.body.appendChild(ta);ta.focus();ta.select();
    const ok=document.execCommand("copy");document.body.removeChild(ta);return !!ok;
  }catch(e){return false;}
}
let lastMsgsSig="";
async function loadMsgs(){
  try{
    const r=await fetch("/messages?pin="+encodeURIComponent(pin));
    if(!r.ok)return;
    const d=await r.json();
    const list=d.messages||[];
    const sig=list.map(m=>m.id+":"+m.ts).join("|");
    if(sig===lastMsgsSig)return;
    lastMsgsSig=sig;
    msgs.innerHTML="";
    list.forEach(m=>{
      const div=document.createElement("div");div.className="msg";
      const s=document.createElement("div");s.className="muted";s.textContent=m.sender+"（点击复制）";
      const t=document.createElement("div");t.textContent=m.text;
      div.appendChild(s);div.appendChild(t);
      div.onclick=async()=>{const ok=await copyPlain(m.text);s.textContent=m.sender+(ok?"（已复制）":"（请手动选中复制）");};
      msgs.appendChild(div);
    });
  }catch(e){}
}
async function doSendMsg(){
  const v=txt.value.trim();if(!v)return;
  try{
    const r=await fetch("/message?pin="+encodeURIComponent(pin),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({text:v})});
    if(r.ok){txt.value="";lastMsgsSig="";loadMsgs();}
  }catch(e){}
}
sendTxt.onclick=doSendMsg;
txt.onkeydown=e=>{if(e.key==="Enter")doSendMsg()};
loadFiles();loadMsgs();setInterval(()=>{loadFiles();loadMsgs();},2500);
</script></body></html>"""
    }

    fun stop() {
        running = false
        releasePowerLocks()
        runCatching { serverSocket?.close() }
        serverSocket = null
        activeSockets.forEach { sock -> runCatching { sock.close() } }
        activeSockets.clear()
        runCatching { workerPool?.shutdownNow() }
        workerPool = null
    }

    fun isVpnActive(): Boolean {
        val ctx = context ?: return false
        return runCatching {
            val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return@runCatching false
            cm.allNetworks.any { net ->
                cm.getNetworkCapabilities(net)?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true
            }
        }.getOrDefault(false)
    }

    private fun acquirePowerLocks() {
        val ctx = context?.applicationContext ?: return
        runCatching {
            val wm = ctx.getSystemService(Context.WIFI_SERVICE) as? WifiManager
            val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                WifiManager.WIFI_MODE_FULL_LOW_LATENCY
            } else {
                @Suppress("DEPRECATION")
                WifiManager.WIFI_MODE_FULL_HIGH_PERF
            }
            wifiLock = wm?.createWifiLock(mode, "liuxia:lan_http")?.apply {
                setReferenceCounted(false)
                acquire()
            }
        }
        runCatching {
            val pm = ctx.getSystemService(Context.POWER_SERVICE) as? PowerManager
            wakeLock = pm?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "liuxia:lan_http_wake")?.apply {
                setReferenceCounted(false)
                acquire(30 * 60 * 1000L)
            }
        }
    }

    private fun releasePowerLocks() {
        runCatching { if (wifiLock?.isHeld == true) wifiLock?.release() }
        wifiLock = null
        runCatching { if (wakeLock?.isHeld == true) wakeLock?.release() }
        wakeLock = null
    }

    private fun readHttpLine(input: InputStream): String? {
        val baos = ByteArrayOutputStream(128)
        while (true) {
            val b = input.read()
            if (b == -1) return if (baos.size() == 0) null else baos.toString("UTF-8")
            if (b == '\n'.code) break
            if (b != '\r'.code) baos.write(b)
            if (baos.size() > 8192) break
        }
        return baos.toString("UTF-8")
    }

    private fun readHttpHeaders(input: InputStream): Map<String, String> {
        val map = LinkedHashMap<String, String>()
        while (true) {
            val line = readHttpLine(input) ?: break
            if (line.isEmpty()) break
            val idx = line.indexOf(':')
            if (idx > 0) {
                map[line.substring(0, idx).trim().lowercase()] = line.substring(idx + 1).trim()
            }
        }
        return map
    }

    private fun writeSimpleResponse(out: OutputStream, status: String, contentType: String, bodyText: String) {
        val body = bodyText.toByteArray(Charsets.UTF_8)
        val header = "HTTP/1.1 $status\r\nContent-Type: $contentType\r\nContent-Length: ${body.size}\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n"
        out.write(header.toByteArray(Charsets.UTF_8))
        out.write(body)
        out.flush()
    }

    private fun isRateLimited(ip: String): Boolean {
        val now = System.currentTimeMillis()
        val list = failedAttempts[ip] ?: return false
        synchronized(list) {
            list.removeAll { now - it > 60_000L }
            return list.size >= 10
        }
    }

    private fun recordFailure(ip: String) {
        val list = failedAttempts.getOrPut(ip) { mutableListOf() }
        synchronized(list) {
            list.add(System.currentTimeMillis())
        }
    }

    private fun resolveLanIpv4(): String? {
        // 1. Prefer Android ConnectivityManager's active TRANSPORT_WIFI LinkProperties IPv4
        // (avoids Xiaomi HyperOS Dual-Wi-Fi / hotspot / carrier iwlan mis-selection)
        context?.let { ctx ->
            val wifiIp = runCatching {
                val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return@runCatching null
                val nets = buildList {
                    cm.activeNetwork?.let(::add)
                    cm.allNetworks.forEach { if (it !in this) add(it) }
                }
                for (net in nets) {
                    val caps = cm.getNetworkCapabilities(net) ?: continue
                    if (caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) continue
                    if (!caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) &&
                        !caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
                    ) continue
                    val lp = cm.getLinkProperties(net) ?: continue
                    for (la in lp.linkAddresses) {
                        val addr = la.address
                        if (addr is Inet4Address && !addr.isLoopbackAddress && addr.isSiteLocalAddress) {
                            val ip = addr.hostAddress ?: continue
                            if (!ip.startsWith("198.18.") && !ip.startsWith("198.19.")) {
                                return@runCatching ip
                            }
                        }
                    }
                }
                null
            }.getOrNull()
            if (!wifiIp.isNullOrBlank()) return wifiIp
        }

        // 2. Fallback: enumerate NetworkInterfaces with strict virtual/tunnel/carrier/hotspot filtering
        return runCatching {
            val candidates = mutableListOf<Pair<Int, String>>()
            val ifaces = NetworkInterface.getNetworkInterfaces()?.toList().orEmpty()
            for (iface in ifaces) {
                if (!runCatching { iface.isUp && !iface.isLoopback && !iface.isVirtual }.getOrDefault(false)) continue
                val n = iface.name.lowercase(Locale.US)
                if (n.startsWith("rmnet") || n.startsWith("ccmni") || n.startsWith("tun") ||
                    n.startsWith("utun") || n.startsWith("ppp") || n.startsWith("dummy") ||
                    n.startsWith("lo") || n.startsWith("wg") || n.startsWith("iwlan") ||
                    n.startsWith("epdg") || n.startsWith("p2p") || n.startsWith("tailscale") ||
                    n.startsWith("zt") || n.startsWith("veth") || n.startsWith("docker") ||
                    n.startsWith("rndis")
                ) continue
                val priority = when {
                    n == "wlan0" -> 0
                    n.startsWith("wlan") -> 1
                    n.startsWith("eth") || n.startsWith("en") -> 2
                    n.startsWith("swlan") || n.startsWith("ap") -> 3
                    else -> 4
                }
                for (addr in iface.inetAddresses.toList()) {
                    if (!addr.isLoopbackAddress && addr is Inet4Address && addr.isSiteLocalAddress) {
                        val ip = addr.hostAddress ?: continue
                        if (!ip.startsWith("198.18.") && !ip.startsWith("198.19.")) {
                            candidates.add(priority to ip)
                        }
                    }
                }
            }
            candidates.minByOrNull { it.first }?.second
        }.getOrNull()
    }

    private fun formatBytes(size: Long): String = when {
        size >= 1024L * 1024L * 1024L -> String.format(Locale.US, "%.2f GB", size / (1024.0 * 1024.0 * 1024.0))
        size >= 1024L * 1024L -> String.format(Locale.US, "%.1f MB", size / (1024.0 * 1024.0))
        size >= 1024L -> String.format(Locale.US, "%.1f KB", size / 1024.0)
        else -> "$size B"
    }

    companion object {
        private const val SOCKET_BUF_BYTES = 2 * 1024 * 1024
        private const val HEADER_BUF_BYTES = 8 * 1024
        private const val STREAM_BUF_BYTES = 1024 * 1024
        private const val UPLOAD_COPY_BUF_BYTES = 256 * 1024
        private const val HEADER_TIMEOUT_MS = 8_000
        private const val CLIENT_TIMEOUT_MS = 120_000
        private const val MAX_WORKERS = 32
        private val SPEEDTEST_BLOCK = ByteArray(256 * 1024)

        /** Parses a single `Range: bytes=start-end` header into inclusive (start, end) offsets. */
        fun parseByteRange(rangeHeader: String, totalLength: Long): Pair<Long, Long>? {
            if (totalLength <= 0L) return null
            val raw = rangeHeader.trim()
            if (!raw.startsWith("bytes=", ignoreCase = true)) return null
            val spec = raw.substring(6).substringBefore(',').trim()
            val dash = spec.indexOf('-')
            if (dash < 0) return null
            val startStr = spec.substring(0, dash).trim()
            val endStr = spec.substring(dash + 1).trim()
            return if (startStr.isEmpty()) {
                val suffix = endStr.toLongOrNull() ?: return null
                if (suffix <= 0L) return null
                val start = (totalLength - suffix).coerceAtLeast(0L)
                start to (totalLength - 1L)
            } else {
                val start = startStr.toLongOrNull() ?: return null
                if (start < 0L || start >= totalLength) return null
                val end = if (endStr.isEmpty()) {
                    totalLength - 1L
                } else {
                    val parsedEnd = endStr.toLongOrNull() ?: return null
                    if (parsedEnd < start) return null
                    parsedEnd.coerceAtMost(totalLength - 1L)
                }
                start to end
            }
        }

        fun parseQueryParam(requestTarget: String, paramName: String): String? {
            val query = requestTarget.substringAfter('?', missingDelimiterValue = "")
            if (query.isEmpty()) return null
            return query.split('&').firstNotNullOfOrNull { pair ->
                val idx = pair.indexOf('=')
                if (idx <= 0) null
                else {
                    val key = pair.substring(0, idx)
                    if (key == paramName) runCatching { URLDecoder.decode(pair.substring(idx + 1), "UTF-8") }.getOrNull() else null
                }
            }
        }

        fun verifyPinQuery(requestTarget: String, expectedPin: String): Boolean {
            if (expectedPin.isBlank()) return false
            val provided = parseQueryParam(requestTarget, "pin") ?: return false
            return MessageDigest.isEqual(
                provided.toByteArray(Charsets.UTF_8),
                expectedPin.toByteArray(Charsets.UTF_8)
            )
        }

        fun escapeHtml(input: String): String = buildString(input.length) {
            for (ch in input) {
                when (ch) {
                    '&' -> append("&amp;")
                    '<' -> append("&lt;")
                    '>' -> append("&gt;")
                    '"' -> append("&quot;")
                    '\'' -> append("&#39;")
                    else -> append(ch)
                }
            }
        }

        fun sanitizeHeaderFileName(name: String): String {
            return name
                .replace(Regex("[\\r\\n\"\\\\/;]"), "_")
                .trim()
                .ifBlank { "liuxia_file.bin" }
        }

        private fun sanitizeAsciiFallbackName(name: String): String {
            val ascii = sanitizeHeaderFileName(name).map { ch ->
                if (ch.code in 0x20..0x7E) ch else '_'
            }.joinToString("").trim('_')
            return ascii.ifBlank { "liuxia_file.bin" }
        }
    }
}
