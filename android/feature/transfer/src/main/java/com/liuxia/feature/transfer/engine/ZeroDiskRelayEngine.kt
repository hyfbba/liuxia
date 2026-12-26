package com.liuxia.feature.transfer.engine

import com.liuxia.core.network.LanSafeCleartextInterceptor
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import java.net.URLEncoder
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

class ZeroDiskRelayEngine(
    private val crypto: RelayE2eeCrypto,
    private val listener: DataTransportListener
) {
    private val client = sharedRelayClient
    private val closed = AtomicBoolean(false)

    @Volatile
    private var socket: WebSocket? = null

    fun connect(origin: String, sessionId: String, token: String) {
        close()
        closed.set(false)
        val wsOrigin = origin.replaceFirst(Regex("^http", RegexOption.IGNORE_CASE), "ws").trimEnd('/')
        val url = "$wsOrigin/api/v1/ws/relay/${URLEncoder.encode(sessionId, "UTF-8")}?token=${URLEncoder.encode(token, "UTF-8")}"
        socket = client.newWebSocket(
            Request.Builder().url(url).build(),
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    if (webSocket !== socket || closed.get()) return
                    runCatching { listener.onChannelOpen() }
                }
                override fun onMessage(webSocket: WebSocket, text: String) {
                    if (webSocket !== socket || closed.get()) return
                    val plain = runCatching { crypto.decryptText(text) }.getOrElse { err ->
                        webSocket.close(1008, "decrypt_failed")
                        runCatching { listener.onDisconnected(err.message ?: "转发控制帧加密校验失败") }
                        return
                    }
                    runCatching { listener.onTextFrame(plain) }
                }
                override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                    if (webSocket !== socket || closed.get()) return
                    val plain = runCatching { crypto.decryptBinary(bytes.toByteArray()) }.getOrElse { err ->
                        webSocket.close(1008, "decrypt_failed")
                        runCatching { listener.onDisconnected(err.message ?: "转发数据帧加密校验失败") }
                        return
                    }
                    runCatching { listener.onBinaryFrame(plain) }
                }
                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    if (webSocket !== socket) return
                    webSocket.close(code, reason)
                }
                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    if (webSocket !== socket) return
                    socket = null
                    runCatching { listener.onDisconnected(reason) }
                }
                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    if (webSocket !== socket) return
                    socket = null
                    val codePrefix = response?.code?.let { "HTTP $it: " }.orEmpty()
                    runCatching { listener.onDisconnected("$codePrefix${t.message ?: "流式转发连接中断"}") }
                }
            }
        )
    }

    fun sendText(text: String): Boolean {
        if (closed.get()) return false
        val ws = socket ?: return false
        val enc = runCatching { crypto.encryptText(text) }.getOrNull() ?: return false
        return ws.send(enc)
    }

    fun sendBinary(bytes: ByteArray): Boolean {
        if (closed.get()) return false
        val ws = socket ?: return false
        val deadlineNs = System.nanoTime() + TimeUnit.SECONDS.toNanos(15)
        while (ws.queueSize() > 1024 * 1024) {
            if (closed.get() || socket !== ws || Thread.currentThread().isInterrupted || System.nanoTime() >= deadlineNs) {
                return false
            }
            try {
                Thread.sleep(10)
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
                return false
            }
        }
        if (closed.get() || socket !== ws) return false
        val enc = runCatching { crypto.encryptBinary(bytes) }.getOrNull() ?: return false
        return ws.send(enc.toByteString(0, enc.size))
    }

    fun close() {
        closed.set(true)
        val old = socket
        socket = null
        old?.close(1000, "close")
    }

    companion object {
        private val sharedRelayClient: OkHttpClient by lazy {
            OkHttpClient.Builder()
                .addNetworkInterceptor(LanSafeCleartextInterceptor())
                .pingInterval(20, TimeUnit.SECONDS)
                .build()
        }
    }
}
