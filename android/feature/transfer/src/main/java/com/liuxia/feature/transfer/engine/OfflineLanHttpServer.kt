package com.liuxia.feature.transfer.engine

import java.io.BufferedReader
import java.io.File
import java.io.InputStreamReader
import java.net.Inet4Address
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.URLDecoder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import kotlin.concurrent.thread

/**
 * Pure-Kotlin lightweight LAN HTTP fallback when both devices are completely offline (no public internet).
 * Enforces constant-time exact query PIN matching, per-IP failure throttling, HTML escaping, and safe headers.
 */
class OfflineLanHttpServer {
    private var serverSocket: ServerSocket? = null
    private val failedAttempts = ConcurrentHashMap<String, MutableList<Long>>()

    @Volatile
    private var running = false
    @Volatile
    var pinCode: String = ""
        private set
    @Volatile
    var sharedFile: File? = null

    fun start(fileToShare: File? = null): String? {
        stop()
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
                            val reader = BufferedReader(InputStreamReader(client.getInputStream()))
                            val requestLine = reader.readLine() ?: return@runCatching
                            val out = client.getOutputStream()
                            val path = requestLine.split(" ").getOrNull(1).orEmpty()

                            if (isRateLimited(remoteIp)) {
                                val limited = "HTTP/1.1 429 Too Many Requests\r\nContent-Type: text/plain; charset=utf-8\r\nConnection: close\r\n\r\n尝试次数过多，请稍后再试"
                                out.write(limited.toByteArray())
                                out.flush()
                                return@runCatching
                            }

                            if (!verifyPinQuery(path, pinCode)) {
                                recordFailure(remoteIp)
                                val denied = "HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain; charset=utf-8\r\nConnection: close\r\n\r\n访问码无效"
                                out.write(denied.toByteArray())
                                out.flush()
                                return@runCatching
                            }

                            val file = sharedFile
                            val cleanPath = path.substringBefore('?')
                            if (cleanPath == "/download" && file != null && file.exists()) {
                                val safeHeader = sanitizeHeaderFileName(file.name)
                                val header = buildString {
                                    append("HTTP/1.1 200 OK\r\n")
                                    append("Content-Type: application/octet-stream\r\n")
                                    append("Content-Length: ${file.length()}\r\n")
                                    append("Content-Disposition: attachment; filename=\"$safeHeader\"\r\n")
                                    append("X-Content-Type-Options: nosniff\r\n")
                                    append("Connection: close\r\n\r\n")
                                }
                                out.write(header.toByteArray())
                                file.inputStream().use { it.copyTo(out, 64 * 1024) }
                                out.flush()
                            } else {
                                val html = buildString {
                                    append("<!doctype html><html lang=\"zh-CN\"><meta charset=\"utf-8\">")
                                    append("<body style=\"font-family:sans-serif;padding:32px;max-width:560px;margin:auto\">")
                                    append("<h2>流匣 · 纯内网离线直连</h2>")
                                    if (file != null && file.exists()) {
                                        append("<p>待下载文件：<b>${escapeHtml(file.name)}</b>（${file.length()} 字节）</p>")
                                        append("<a href=\"/download?pin=$pinCode\" style=\"display:inline-block;padding:10px 20px;background:#0071e3;color:#fff;border-radius:999px;text-decoration:none\">确认保存下载</a>")
                                    } else {
                                        append("<p>当前已就绪，请在手机端选择要分享的文件后刷新本页。</p>")
                                    }
                                    append("</body></html>")
                                }
                                val body = html.toByteArray(Charsets.UTF_8)
                                val header = "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: ${body.size}\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n"
                                out.write(header.toByteArray())
                                out.write(body)
                                out.flush()
                            }
                        }
                    }
                }
            }
        }
        return url
    }

    fun updateSharedFile(file: File?) {
        sharedFile = file
    }

    fun stop() {
        running = false
        runCatching { serverSocket?.close() }
        serverSocket = null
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

    companion object {
        fun verifyPinQuery(requestTarget: String, expectedPin: String): Boolean {
            if (expectedPin.isBlank()) return false
            val query = requestTarget.substringAfter('?', missingDelimiterValue = "")
            if (query.isEmpty()) return false
            val provided = query.split('&').firstNotNullOfOrNull { pair ->
                val idx = pair.indexOf('=')
                if (idx <= 0) null
                else {
                    val key = pair.substring(0, idx)
                    if (key == "pin") runCatching { URLDecoder.decode(pair.substring(idx + 1), "UTF-8") }.getOrNull() else null
                }
            } ?: return false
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
