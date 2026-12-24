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

class ZeroDiskRelayEngine(
    private val crypto: RelayE2eeCrypto,
    private val listener: DataTransportListener
) {
    private val client = OkHttpClient.Builder()
        .addInterceptor(LanSafeCleartextInterceptor())
        .pingInterval(20, TimeUnit.SECONDS)
        .build()

    @Volatile
    private var socket: WebSocket? = null

    fun connect(origin: String, sessionId: String, token: String) {
        close()
        val wsOrigin = origin.replaceFirst(Regex("^http", RegexOption.IGNORE_CASE), "ws").trimEnd('/')
        val url = "$wsOrigin/api/v1/ws/relay/${URLEncoder.encode(sessionId, "UTF-8")}?token=${URLEncoder.encode(token, "UTF-8")}"
        socket = client.newWebSocket(
            Request.Builder().url(url).build(),
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    listener.onChannelOpen()
                }
                override fun onMessage(webSocket: WebSocket, text: String) {
                    runCatching { crypto.decryptText(text) }
                        .onSuccess { listener.onTextFrame(it) }
                        .onFailure { err ->
                            webSocket.close(1008, "decrypt_failed")
                            listener.onDisconnected(err.message ?: "转发控制帧加密校验失败")
                        }
                }
                override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                    runCatching { crypto.decryptBinary(bytes.toByteArray()) }
                        .onSuccess { listener.onBinaryFrame(it) }
                        .onFailure { err ->
                            webSocket.close(1008, "decrypt_failed")
                            listener.onDisconnected(err.message ?: "转发数据帧加密校验失败")
                        }
                }
                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    listener.onDisconnected(reason)
                }
                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    listener.onDisconnected(t.message ?: "流式转发连接中断")
                }
            }
        )
    }

    fun sendText(text: String): Boolean {
        val ws = socket ?: return false
        val enc = runCatching { crypto.encryptText(text) }.getOrNull() ?: return false
        return ws.send(enc)
    }

    fun sendBinary(bytes: ByteArray): Boolean {
        val ws = socket ?: return false
        while (ws.queueSize() > 1024 * 1024) {
            Thread.sleep(10)
        }
        val enc = runCatching { crypto.encryptBinary(bytes) }.getOrNull() ?: return false
        return ws.send(enc.toByteString(0, enc.size))
    }

    fun close() {
        socket?.close(1000, "close")
        socket = null
    }
}
