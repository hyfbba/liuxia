package com.liuxia.feature.transfer.engine

import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.net.Inet4Address
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import java.net.URLEncoder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong
import kotlin.concurrent.thread

/**
 * Pure-Kotlin bidirectional LAN HTTP workbench (LocalSend-inspired):
 * - 100% direct local Wi-Fi transfer consuming 0 bytes of cloud server bandwidth.
 * - Supports BOTH downloading multiple shared phone files AND drag-and-drop uploading
 *   computer/other-phone files straight into the phone over LAN.
 * - Constant-time PIN check, per-IP brute-force throttle, RFC 5987 UTF-8 filenames,
 *   stable per-file tokens, Wi-Fi interface preference, and strict truncation rollback.
 */
class OfflineLanHttpServer(
    private val uploadSinkFactory: ((fileName: String, contentLength: Long) -> Pair<OutputStream?, String>)? = null,
    private val onUploadCompleted: ((fileName: String, sizeBytes: Long, locationRef: String) -> Unit)? = null,
    private val onUploadFailed: ((locationRef: String) -> Unit)? = null
) {
    private data class SharedEntry(val id: String, val file: File)

    private var serverSocket: ServerSocket? = null
    private var workerPool: ExecutorService? = null
    private val activeSockets = ConcurrentHashMap.newKeySet<Socket>()
    private val failedAttempts = ConcurrentHashMap<String, MutableList<Long>>()
    private val sharedEntries = CopyOnWriteArrayList<SharedEntry>()
    private val entrySeq = AtomicLong(0L)

    @Volatile
    private var running = false
    @Volatile
    var pinCode: String = ""
        private set

    @Volatile
    var sharedFile: File? = null
        get() = sharedEntries.lastOrNull()?.file ?: field

    fun listSharedFiles(): List<File> = sharedEntries.map { it.file }.filter { it.exists() && it.isFile }

    fun addSharedFile(file: File) {
        sharedEntries.removeAll { it.file.absolutePath == file.absolutePath }
        sharedEntries.add(SharedEntry("f${entrySeq.incrementAndGet()}", file))
        sharedFile = file
    }

    fun updateSharedFile(file: File?) {
        if (file == null) {
            sharedEntries.clear()
            sharedFile = null
        } else {
            addSharedFile(file)
        }
    }

    fun start(fileToShare: File? = null): String? {
        stop()
        sharedEntries.clear()
        if (fileToShare != null) {
            sharedEntries.add(SharedEntry("f${entrySeq.incrementAndGet()}", fileToShare))
        }
        sharedFile = fileToShare
        failedAttempts.clear()
        pinCode = "%06d".format(SecureRandom().nextInt(1_000_000))
        val ss = ServerSocket()
        runCatching { ss.receiveBufferSize = SOCKET_BUF_BYTES }
        ss.bind(null)
        serverSocket = ss
        val pool = Executors.newFixedThreadPool(MAX_WORKERS)
        workerPool = pool
        running = true
        val ip = resolveLanIpv4() ?: "127.0.0.1"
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
                client.soTimeout = CLIENT_TIMEOUT_MS
                client.tcpNoDelay = true
                client.sendBufferSize = SOCKET_BUF_BYTES
                client.receiveBufferSize = SOCKET_BUF_BYTES
            }
            val remoteIp = client.inetAddress?.hostAddress ?: "unknown"
            val input = BufferedInputStream(client.getInputStream(), STREAM_BUF_BYTES)
            val requestLine = readHttpLine(input) ?: return@runCatching
            val headers = readHttpHeaders(input)
            val out = BufferedOutputStream(client.getOutputStream(), STREAM_BUF_BYTES)

            val parts = requestLine.split(" ")
            val method = parts.getOrNull(0).orEmpty().uppercase()
            val path = parts.getOrNull(1).orEmpty()

            if (isRateLimited(remoteIp)) {
                writeSimpleResponse(out, "429 Too Many Requests", "text/plain; charset=utf-8", "尝试次数过多，请稍后再试")
                return@runCatching
            }

            if (!verifyPinQuery(path, pinCode)) {
                recordFailure(remoteIp)
                writeSimpleResponse(out, "403 Forbidden", "text/plain; charset=utf-8", "访问码无效")
                return@runCatching
            }

            val cleanPath = path.substringBefore('?')
            when {
                method == "GET" && cleanPath == "/download" -> {
                    handleDownload(path, out)
                }
                method == "POST" && cleanPath == "/upload" -> {
                    handleUpload(path, headers, input, out)
                }
                else -> {
                    writeSimpleResponse(out, "200 OK", "text/html; charset=utf-8", renderWorkbenchHtml())
                }
            }
        }
    }

    private fun handleDownload(path: String, out: OutputStream) {
        val active = sharedEntries.filter { it.file.exists() && it.file.isFile }
        val idParam = parseQueryParam(path, "id")
        val file = when {
            !idParam.isNullOrBlank() -> active.firstOrNull { it.id == idParam }?.file
                ?: idParam.toIntOrNull()?.let { idx -> active.getOrNull(idx)?.file }
            else -> active.lastOrNull()?.file
        }
        if (file == null || !file.exists()) {
            writeSimpleResponse(out, "404 Not Found", "text/plain; charset=utf-8", "文件不存在或已被移除")
            return
        }
        val safeAscii = sanitizeAsciiFallbackName(file.name)
        val utf8Encoded = URLEncoder.encode(sanitizeHeaderFileName(file.name), "UTF-8").replace("+", "%20")
        val header = buildString {
            append("HTTP/1.1 200 OK\r\n")
            append("Content-Type: application/octet-stream\r\n")
            append("Content-Length: ${file.length()}\r\n")
            append("Content-Disposition: attachment; filename=\"$safeAscii\"; filename*=UTF-8''$utf8Encoded\r\n")
            append("X-Content-Type-Options: nosniff\r\n")
            append("Connection: close\r\n\r\n")
        }
        out.write(header.toByteArray(Charsets.UTF_8))
        file.inputStream().buffered(STREAM_BUF_BYTES).use { it.copyTo(out, STREAM_BUF_BYTES) }
        out.flush()
    }

    private fun handleUpload(
        path: String,
        headers: Map<String, String>,
        input: InputStream,
        out: OutputStream
    ) {
        val contentLength = headers["content-length"]?.toLongOrNull() ?: -1L
        if (contentLength <= 0L) {
            writeSimpleResponse(out, "400 Bad Request", "application/json; charset=utf-8", """{"error":"文件为空或缺少长度信息"}""")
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
            val buf = ByteArray(STREAM_BUF_BYTES)
            BufferedOutputStream(sink, STREAM_BUF_BYTES).use { os ->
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
            writeSimpleResponse(
                out,
                "200 OK",
                "application/json; charset=utf-8",
                """{"status":"ok","name":"${escapeHtml(cleanName)}","size":$written}"""
            )
        } catch (t: Throwable) {
            if (!committed) {
                runCatching { onUploadFailed?.invoke(ref) }
            }
            throw t
        }
    }

    private fun renderWorkbenchHtml(): String {
        val entries = sharedEntries.filter { it.file.exists() && it.file.isFile }
        val filesHtml = if (entries.isEmpty()) {
            """<p class="muted">手机端暂未添加待下载文件，你也可以直接在下方拖拽电脑文件发给手机。</p>"""
        } else {
            entries.joinToString("") { entry ->
                val f = entry.file
                val sizeStr = formatBytes(f.length())
                """<div class="row"><div><b>${escapeHtml(f.name)}</b><div class="muted">$sizeStr</div></div><a class="btn" href="/download?id=${entry.id}&pin=$pinCode">保存下载</a></div>"""
            }
        }
        return """<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>流匣 · 千兆纯内网满速互传</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#fafafa;color:#0a0a0a;font-family:-apple-system,"PingFang SC","Microsoft YaHei UI",sans-serif;line-height:1.6}
.wrap{max-width:720px;margin:28px auto;padding:0 18px;display:grid;gap:16px}
.hero{background:#0b0b0d;color:#fafafa;border-radius:16px;padding:24px;border:1px solid #27272a}
.pill{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:6px;background:rgba(22,163,74,.16);color:#4ade80;border:1px solid rgba(74,222,128,.25);font-size:12px}
.card{background:#fff;border:1px solid #e4e4e7;border-radius:12px;padding:20px;display:grid;gap:12px}
.row{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:11px 14px;border-radius:8px;background:#fafafa;border:1px solid #e4e4e7}
.btn{display:inline-flex;align-items:center;justify-content:center;padding:8px 16px;border-radius:8px;background:#0a0a0a;color:#fff;text-decoration:none;font-size:13px;border:none;cursor:pointer;white-space:nowrap}
.drop{border:1.5px dashed #d4d4d8;border-radius:10px;padding:28px 16px;text-align:center;cursor:pointer;background:#fafafa}
.drop.over{border-color:#0a0a0a;background:#f4f4f5}
.muted{font-size:12.5px;color:#71717a;font-variant-numeric:tabular-nums}
.bar{height:6px;background:#f4f4f5;border-radius:999px;overflow:hidden}.fill{height:100%;background:#0a0a0a;width:0;transition:width .12s}
</style></head><body><div class="wrap">
<div class="hero"><span class="pill">千兆纯内网 TCP 直连 · 0 B 服务器流量</span><h2 style="margin:10px 0 4px">流匣纯内网满速互传</h2><div style="opacity:.68;font-size:13px">直接走路由器内网满速 TCP 通道，无外网中转、无加密封装损耗，可跑满千兆局域网带宽。</div></div>
<div class="card"><h3 style="margin:0;font-size:16px">从电脑发送文件到手机</h3>
<div id="drop" class="drop"><input id="fi" type="file" multiple hidden><div style="font-weight:600">拖拽文件到这里，或点击选择电脑文件</div><div class="muted">支持多选原图、大视频、文档、安装包，发完直存手机流匣目录</div></div>
<div class="bar"><div id="fill" class="fill"></div></div><div id="tip" class="muted">就绪</div></div>
<div class="card"><h3 style="margin:0;font-size:16px">从手机下载文件到电脑（${entries.size}）</h3>$filesHtml</div>
</div><script>
const pin="$pinCode",drop=document.getElementById("drop"),fi=document.getElementById("fi"),tip=document.getElementById("tip"),fill=document.getElementById("fill");
drop.onclick=()=>fi.click();
drop.ondragover=e=>{e.preventDefault();drop.classList.add("over")};
drop.ondragleave=()=>drop.classList.remove("over");
drop.ondrop=e=>{e.preventDefault();drop.classList.remove("over");uploadAll(e.dataTransfer.files)};
fi.onchange=()=>uploadAll(fi.files);
async function uploadAll(list){
  if(!list||!list.length)return;
  try{
    for(let i=0;i<list.length;i++){
      const f=list[i],t0=performance.now();tip.textContent="正在发送 "+(i+1)+"/"+list.length+"："+f.name;
      await new Promise((res,rej)=>{
        const xhr=new XMLHttpRequest();
        xhr.open("POST","/upload?pin="+encodeURIComponent(pin)+"&name="+encodeURIComponent(f.name));
        xhr.upload.onprogress=e=>{if(e.lengthComputable){const pct=Math.round(e.loaded/e.total*100);const mbps=(e.loaded/1048576/Math.max(0.05,(performance.now()-t0)/1000)).toFixed(1);fill.style.width=pct+"%";tip.textContent="正在发送 "+(i+1)+"/"+list.length+"："+f.name+"（"+pct+"% · "+mbps+" MB/s）";}};
        xhr.onload=()=>xhr.status===200?res():rej(new Error("上传失败（HTTP "+xhr.status+"）"));
        xhr.onerror=()=>rej(new Error("网络连接中断，请检查同局域网连接"));
        xhr.send(f);
      });
    }
    fill.style.width="100%";tip.textContent="全部 "+list.length+" 个文件已极速送达手机！";
  }catch(err){
    fill.style.width="0%";tip.textContent="传输失败："+(err&&err.message?err.message:"请重新尝试");
  }finally{
    fi.value="";
  }
}
</script></body></html>"""
    }

    fun stop() {
        running = false
        runCatching { serverSocket?.close() }
        serverSocket = null
        activeSockets.forEach { sock -> runCatching { sock.close() } }
        activeSockets.clear()
        runCatching { workerPool?.shutdownNow() }
        workerPool = null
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
        return runCatching {
            val candidates = mutableListOf<Pair<Int, String>>()
            val ifaces = NetworkInterface.getNetworkInterfaces()?.toList().orEmpty()
            for (iface in ifaces) {
                if (!runCatching { iface.isUp && !iface.isLoopback && !iface.isVirtual }.getOrDefault(false)) continue
                val n = iface.name.lowercase()
                val priority = when {
                    n.startsWith("wlan") || n.startsWith("swlan") || n.startsWith("ap") -> 0
                    n.startsWith("eth") || n.startsWith("en") -> 1
                    n.startsWith("rmnet") || n.startsWith("ccmni") || n.startsWith("tun") || n.startsWith("ppp") || n.startsWith("dummy") -> 9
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
        size >= 1024L * 1024L * 1024L -> "%.2f GB".format(size / (1024.0 * 1024.0 * 1024.0))
        size >= 1024L * 1024L -> "%.1f MB".format(size / (1024.0 * 1024.0))
        size >= 1024L -> "%.1f KB".format(size / 1024.0)
        else -> "$size B"
    }

    companion object {
        private const val SOCKET_BUF_BYTES = 2 * 1024 * 1024
        private const val STREAM_BUF_BYTES = 1024 * 1024
        private const val CLIENT_TIMEOUT_MS = 30_000
        private const val MAX_WORKERS = 8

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
