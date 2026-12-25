package com.liuxia.core.network

import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.net.URLEncoder
import java.util.concurrent.TimeUnit

interface SignalListener {
    fun onMessage(json: JSONObject)
    fun onClosed(reason: String)
    fun onFailure(message: String)
}

class SignalWsClient {
    private val client = sharedSignalClient

    @Volatile
    private var socket: WebSocket? = null

    fun connect(origin: String, deviceName: String, clientId: String = "", listener: SignalListener) {
        disconnect()
        val wsOrigin = origin.replaceFirst(Regex("^http", RegexOption.IGNORE_CASE), "ws").trimEnd('/')
        val cidPart = if (clientId.isNotBlank()) "&clientId=${URLEncoder.encode(clientId, "UTF-8")}" else ""
        val url = "$wsOrigin/api/v1/ws/signal?name=${URLEncoder.encode(deviceName, "UTF-8")}&deviceType=android$cidPart"
        val req = Request.Builder().url(url).build()
        socket = client.newWebSocket(
            req,
            object : WebSocketListener() {
                override fun onMessage(webSocket: WebSocket, text: String) {
                    if (webSocket !== socket) return
                    runCatching {
                        val json = JSONObject(text)
                        listener.onMessage(json)
                    }
                }

                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    if (webSocket !== socket) return
                    webSocket.close(code, reason)
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    if (webSocket !== socket) return
                    socket = null
                    runCatching { listener.onClosed(reason) }
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    if (webSocket !== socket) return
                    socket = null
                    runCatching { listener.onFailure(t.message ?: "信令连接失败") }
                }
            }
        )
    }

    fun send(json: JSONObject): Boolean = socket?.send(json.toString()) == true

    fun disconnect() {
        val old = socket
        socket = null
        old?.close(1000, "client_close")
    }

    companion object {
        private val sharedSignalClient: OkHttpClient by lazy {
            OkHttpClient.Builder()
                .addNetworkInterceptor(LanSafeCleartextInterceptor())
                .pingInterval(20, TimeUnit.SECONDS)
                .build()
        }
    }
}
