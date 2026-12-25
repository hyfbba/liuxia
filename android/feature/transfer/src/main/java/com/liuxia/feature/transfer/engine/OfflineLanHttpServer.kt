package com.liuxia.feature.transfer.engine

import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.net.Inet4Address
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.URLDecoder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread

/**
 * Pure-Kotlin bidirectional LAN HTTP workbench (LocalSend-inspired):
 * - 100% direct local Wi-Fi transfer consuming 0 bytes of cloud server bandwidth.
 * - Supports BOTH downloading multiple shared phone files AND drag-and-drop uploading
 *   computer/other-phone files straight into the phone over LAN.
 * - Constant-time PIN check, per-IP brute-force throttle, safe header & HTML escaping.
 */
class OfflineLanHttpServer(
    private val uploadSinkFactory: ((fileName: String, contentLength: Long) -> Pair<OutputStream?, String>)? = null,
    private val onUploadCompleted: ((fileName: String, sizeBytes: Long, locationRef: String) -> Unit)? = null
) {
    private var serverSocket: ServerSocket? = null
    private val failedAttempts = ConcurrentHashMap<String, MutableList<Long>>()
    private val sharedFiles = CopyOnWriteArrayList<File>()

    @Volatile
    private var running = false
    @Volatile
    var pinCode: String = ""
        private set

    @Volatile
    var sharedFile: File? = null
        get() = sharedFiles.lastOrNull() ?: field

    fun listSharedFiles(): List<File> = sharedFiles.filter { it.exists() && it.isFile }

    fun addSharedFile(file: File) {
        sharedFiles.removeAll { it.absolutePath == file.absolutePath }
        sharedFiles.add(file)
        sharedFile = file
    }

    fun updateSharedFile(file: File?) {
        if (file == null) {
            sharedFiles.clear()
            sharedFile = null
        } else {
            addSharedFile(file)
        }
    }

    fun start(fileToShare: File? = null): String? {
        stop()
        sharedFiles.clear()
        if (fileToShare != null) {
            sharedFiles.add(fileToShare)
        }
        sharedFile = fileToShare
        failedAttempts.clear()
        pinCode = "%06d".format(SecureRandom().nextInt(1_000_000))
        val ss = ServerSocket(0)
        serverSocket = ss
        running = true
        val ip = resolveLanIpv4() ?: "127.0.0.1"
        val url = "http://$ip:${ss.localPort}/?pin=$pinCode"

        thread(name = "liuxia-offline-http", isDaemon = true) {
            while (running) {
                val sock = runCatching { ss.accept() }.getOrNull() ?: break
                thread(isDaemon = true) {
                    sock.use { client ->
                        runCatching {
                            val remoteIp = client.inetAddress?.hostAddress ?: "unknown"
                            val input = BufferedInputStream(client.getInputStream(), 64 * 1024)
                            val requestLine = readHttpLine(input) ?: return@runCatching
                            val headers = readHttpHeaders(input)
                            val out = client.getOutputStream()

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
                }
            }
        }
        return url
    }

    private fun handleDownload(path: String, out: OutputStream) {
        val activeList = listSharedFiles()
        val idParam = parseQueryParam(path, "id")?.toIntOrNull()
        val file = when {
            idParam != null && idParam in activeList.indices -> activeList[idParam]
            else -> activeList.lastOrNull()
        }
        if (file == null || !file.exists()) {
            writeSimpleResponse(out, "404 Not Found", "text/plain; charset=utf-8", "文件不存在或已被移除")
            return
        }
        val safeHeader = sanitizeHeaderFileName(file.name)
        val header = buildString {
            append("HTTP/1.1 200 OK\r\n")
            append("Content-Type: application/octet-stream\r\n")
            append("Content-Length: ${file.length()}\r\n")
            append("Content-Disposition: attachment; filename=\"$safeHeader\"\r\n")
            append("X-Content-Type-Options: nosniff\r\n")
            append("Connection: close\r\n\r\n")
        }
        out.write(header.toByteArray(Charsets.UTF_8))
        file.inputStream().buffered().use { it.copyTo(out, 64 * 1024) }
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
        val buf = ByteArray(64 * 1024)
        sink.use { os ->
            while (remaining > 0L) {
                val toRead = minOf(buf.size.toLong(), remaining).toInt()
                val n = input.read(buf, 0, toRead)
                if (n <= 0) break
                os.write(buf, 0, n)
                remaining -= n
                written += n
            }
            os.flush()
        }
        onUploadCompleted?.invoke(cleanName, written, ref)
        writeSimpleResponse(
            out,
            "200 OK",
            "application/json; charset=utf-8",
            """{"status":"ok","name":"${escapeHtml(cleanName)}","size":$written}"""
        )
    }

    private fun renderWorkbenchHtml(): String {
        val files = listSharedFiles()
        val filesHtml = if (files.isEmpty()) {
            """<p class="muted">手机端暂未添加待下载文件，你也可以直接在下方拖拽电脑文件发给手机。</p>"""
        } else {
            files.mapIndexed { idx, f ->
                val sizeStr = formatBytes(f.length())
                """<div class="row"><div><b>${escapeHtml(f.name)}</b><div class="muted">$sizeStr</div></div><a class="btn" href="/download?id=$idx&pin=$pinCode">保存下载</a></div>"""
            }.joinToString("")
        }
        return """<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>流匣 · 纯内网局域网满速互传</title>
<style>
body{margin:0;background:#fcfaf8;color:#111;font-family:-apple-system,"PingFang SC","Microsoft YaHei UI",sans-serif;line-height:1.6}
.wrap{max-width:680px;margin:28px auto;padding:0 18px;display:grid;gap:18px}
.hero{background:#141413;color:#faf8f5;border-radius:24px;padding:24px}
.pill{display:inline-block;padding:4px 12px;border-radius:999px;background:rgba(138,184,126,.18);color:#8ab87e;font-size:12px}
.card{background:#fff;border:1px solid #ece5dd;border-radius:22px;padding:20px;display:grid;gap:12px}
.row{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:12px 14px;border-radius:14px;background:#fcfaf8;border:1px solid #ece5dd}
.btn{display:inline-flex;align-items:center;justify-content:center;padding:9px 18px;border-radius:999px;background:#141413;color:#fff;text-decoration:none;font-size:13px;border:none;cursor:pointer;white-space:nowrap}
.drop{border:1.5px dashed #b9b1a7;border-radius:16px;padding:28px 16px;text-align:center;cursor:pointer;background:#fcfaf8}
.drop.over{border-color:#3d5e3e;background:rgba(61,94,62,.08)}
.muted{font-size:12.5px;color:#7a746c}
.bar{height:6px;background:#eae3db;border-radius:999px;overflow:hidden}.fill{height:100%;background:#3d5e3e;width:0;transition:width .15s}
</style></head><body><div class="wrap">
<div class="hero"><span class="pill">局域网直连 · 0 字节服务器流量</span><h2 style="margin:10px 0 4px">流匣纯内网双向互传</h2><div style="opacity:.72;font-size:13.5px">直接与手机点对点高速互传，无需外网、不限速、不经过任何云端服务器。</div></div>
<div class="card"><h3 style="margin:0">从电脑发送文件到手机</h3>
<div id="drop" class="drop"><input id="fi" type="file" multiple hidden><div style="font-weight:600">拖拽文件到这里，或点击选择电脑文件</div><div class="muted">支持多选原图、视频、文档、安装包，发完直存手机流匣目录</div></div>
<div class="bar"><div id="fill" class="fill"></div></div><div id="tip" class="muted">就绪</div></div>
<div class="card"><h3 style="margin:0">从手机下载文件到电脑（${files.size}）</h3>$filesHtml</div>
</div><script>
const pin="$pinCode",drop=document.getElementById("drop"),fi=document.getElementById("fi"),tip=document.getElementById("tip"),fill=document.getElementById("fill");
drop.onclick=()=>fi.click();
drop.ondragover=e=>{e.preventDefault();drop.classList.add("over")};
drop.ondragleave=()=>drop.classList.remove("over");
drop.ondrop=e=>{e.preventDefault();drop.classList.remove("over");uploadAll(e.dataTransfer.files)};
fi.onchange=()=>uploadAll(fi.files);
async function uploadAll(list){
  if(!list||!list.length)return;
  for(let i=0;i<list.length;i++){
    const f=list[i];tip.textContent="正在发送 "+(i+1)+"/"+list.length+"："+f.name;
    await new Promise((res,rej)=>{
      const xhr=new XMLHttpRequest();
      xhr.open("POST","/upload?pin="+encodeURIComponent(pin)+"&name="+encodeURIComponent(f.name));
      xhr.upload.onprogress=e=>{if(e.lengthComputable)fill.style.width=Math.round(e.loaded/e.total*100)+"%"};
      xhr.onload=()=>xhr.status===200?res():rej(new Error("上传失败"));
      xhr.onerror=()=>rej(new Error("网络中断"));
      xhr.send(f);
    });
  }
  fill.style.width="100%";tip.textContent="全部 "+list.length+" 个文件已极速送达手机！";fi.value="";
}
</script></body></html>"""
    }

    fun stop() {
        running = false
        runCatching { serverSocket?.close() }
        serverSocket = null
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
            NetworkInterface.getNetworkInterfaces()?.toList()?.flatMap { it.inetAddresses.toList() }
                ?.firstOrNull { addr -> !addr.isLoopbackAddress && addr is Inet4Address && addr.isSiteLocalAddress }
                ?.hostAddress
        }.getOrNull()
    }

    private fun formatBytes(size: Long): String = when {
        size >= 1024L * 1024L * 1024L -> "%.2f GB".format(size / (1024.0 * 1024.0 * 1024.0))
        size >= 1024L * 1024L -> "%.1f MB".format(size / (1024.0 * 1024.0))
        size >= 1024L -> "%.1f KB".format(size / 1024.0)
        else -> "$size B"
    }

    companion object {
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
    }
}
