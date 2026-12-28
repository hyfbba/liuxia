package com.liuxia.core.network

import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.net.URLEncoder
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

interface SignalListener {
    fun onMessage(json: JSONObject)
    fun onClosed(reason: String)
    fun onFailure(message: String)
}

class SignalWsClient {
    private val client = sharedSignalClient
    private val generation = AtomicLong(0L)

    @Volatile
    private var socket: WebSocket? = null

    fun connect(
        origin: String,
        deviceName: String,
        clientId: String = "",
        visitorId: String = "",
        appVersion: String = "",
        model: String = "",
        sdk: Int = 0,
        listener: SignalListener
    ) {
        disconnect()
        val myGen = generation.incrementAndGet()
        val req = runCatching {
            val wsOrigin = origin.replaceFirst(Regex("^http", RegexOption.IGNORE_CASE), "ws").trimEnd('/')
            val cidPart = if (clientId.isNotBlank()) "&clientId=${URLEncoder.encode(clientId, "UTF-8")}" else ""
            val vidPart = if (visitorId.isNotBlank()) "&visitorId=${URLEncoder.encode(visitorId, "UTF-8")}" else ""
            val verPart = if (appVersion.isNotBlank()) "&appVersion=${URLEncoder.encode(appVersion, "UTF-8")}" else ""
            val modPart = if (model.isNotBlank()) "&model=${URLEncoder.encode(model, "UTF-8")}" else ""
            val sdkPart = if (sdk > 0) "&sdk=$sdk" else ""
            val url = "$wsOrigin/api/v1/ws/signal?name=${URLEncoder.encode(deviceName, "UTF-8")}&deviceType=android$cidPart$vidPart$verPart$modPart$sdkPart"
            Request.Builder().url(url).build()
        }.getOrElse { err ->
            runCatching { listener.onFailure(err.message ?: "信令地址格式无效") }
            return
        }

        val ws = client.newWebSocket(
            req,
            object : WebSocketListener() {
                private fun isCurrent(): Boolean = generation.get() == myGen

                override fun onMessage(webSocket: WebSocket, text: String) {
                    if (!isCurrent()) return
                    runCatching {
                        val json = JSONObject(text)
                        listener.onMessage(json)
                    }
                }

                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    if (!isCurrent()) return
                    webSocket.close(code, reason)
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    if (!isCurrent()) return
                    socket = null
                    runCatching { listener.onClosed(reason) }
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    if (!isCurrent()) return
                    socket = null
                    runCatching { listener.onFailure(t.message ?: "信令连接失败") }
                }
            }
        )
        if (generation.get() == myGen) {
            socket = ws
        } else {
            ws.close(1000, "superseded")
        }
    }

    fun send(json: JSONObject): Boolean = socket?.send(json.toString()) == true

    fun isConnected(): Boolean = socket != null

    fun disconnect() {
        generation.incrementAndGet()
        val old = socket
        socket = null
        old?.close(1000, "client_close")
    }

    companion object {
        private val sharedSignalClient: OkHttpClient by lazy {
            OkHttpClient.Builder()
                .addNetworkInterceptor(LanSafeCleartextInterceptor())
                .pingInterval(8, TimeUnit.SECONDS)
                .build()
        }
    }
}
