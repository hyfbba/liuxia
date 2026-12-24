package com.liuxia.feature.transfer.engine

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
    private val listener: DataTransportListener
) {
    private val client = OkHttpClient.Builder()
        .pingInterval(20, TimeUnit.SECONDS)
        .build()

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
                    listener.onTextFrame(text)
                }
                override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                    listener.onBinaryFrame(bytes.toByteArray())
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

    fun sendText(text: String): Boolean = socket?.send(text) == true

    fun sendBinary(bytes: ByteArray): Boolean {
        val ws = socket ?: return false
        while (ws.queueSize() > 1024 * 1024) {
            Thread.sleep(10)
        }
        return ws.send(bytes.toByteString(0, bytes.size))
    }

    fun close() {
        socket?.close(1000, "close")
        socket = null
    }
}
