package com.liuxia.feature.transfer.engine

import android.content.Context
import org.json.JSONObject
import org.webrtc.DataChannel
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpReceiver
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import java.nio.ByteBuffer
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean

interface DataTransportListener {
    fun onChannelOpen()
    fun onTextFrame(text: String)
    fun onBinaryFrame(bytes: ByteArray)
    fun onDisconnected(reason: String)
}

class WebRtcDataChannelEngine(
    private val context: Context,
    private val onSendSignal: (type: String, payload: JSONObject) -> Unit,
    private val listener: DataTransportListener
) {
    private var factory: PeerConnectionFactory? = null
    private var peerConnection: PeerConnection? = null
    private var dataChannel: DataChannel? = null

    private val pendingRemoteIce = CopyOnWriteArrayList<IceCandidate>()
    private val bufferLock = Object()
    @Volatile
    private var remoteDescriptionSet = false

    fun start(initiator: Boolean) {
        close()
        ensureFactoryInitialized(context.applicationContext)
        factory = PeerConnectionFactory.builder().createPeerConnectionFactory()

        // Pure LAN host candidates work immediately; domestic STUN servers help NAT/dual-stack without GFW timeout
        val iceServers = listOf(
            PeerConnection.IceServer.builder("stun:stun.miwifi.com:3478").createIceServer(),
            PeerConnection.IceServer.builder("stun:stun.qq.com:3478").createIceServer(),
            PeerConnection.IceServer.builder("stun:stun.chat.bilibili.com:3478").createIceServer()
        )
        val rtcConfig = PeerConnection.RTCConfiguration(iceServers).apply {
            bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE
        }

        peerConnection = factory?.createPeerConnection(
            rtcConfig,
            object : PeerConnection.Observer {
                override fun onSignalingChange(state: PeerConnection.SignalingState?) = Unit
                override fun onIceConnectionChange(state: PeerConnection.IceConnectionState?) {
                    if (state == PeerConnection.IceConnectionState.FAILED) {
                        listener.onDisconnected("ICE_FAILED")
                    }
                }
                override fun onIceConnectionReceivingChange(receiving: Boolean) = Unit
                override fun onIceGatheringChange(state: PeerConnection.IceGatheringState?) = Unit
                override fun onIceCandidate(candidate: IceCandidate?) {
                    candidate ?: return
                    val obj = JSONObject().apply {
                        put("candidate", candidate.sdp)
                        put("sdpMid", candidate.sdpMid)
                        put("sdpMLineIndex", candidate.sdpMLineIndex)
                    }
                    onSendSignal("ICE_CANDIDATE", obj)
                }
                override fun onIceCandidatesRemoved(candidates: Array<out IceCandidate>?) = Unit
                override fun onAddStream(stream: org.webrtc.MediaStream?) = Unit
                override fun onRemoveStream(stream: org.webrtc.MediaStream?) = Unit
                override fun onDataChannel(dc: DataChannel?) {
                    dc?.let(::attachChannel)
                }
                override fun onRenegotiationNeeded() = Unit
                override fun onAddTrack(receiver: RtpReceiver?, streams: Array<out org.webrtc.MediaStream>?) = Unit
            }
        )

        if (initiator) {
            val init = DataChannel.Init().apply { ordered = true }
            peerConnection?.createDataChannel("liuxia-transfer", init)?.let(::attachChannel)
            peerConnection?.createOffer(
                object : SimpleSdpObserver() {
                    override fun onCreateSuccess(sdp: SessionDescription?) {
                        sdp ?: return
                        peerConnection?.setLocalDescription(SimpleSdpObserver(), sdp)
                        onSendSignal(
                            "SDP_OFFER",
                            JSONObject().apply {
                                put("type", sdp.type.canonicalForm())
                                put("sdp", sdp.description)
                            }
                        )
                    }
                },
                MediaConstraints()
            )
        }
    }

    fun onRemoteOffer(payload: JSONObject) {
        val desc = SessionDescription(SessionDescription.Type.OFFER, payload.getString("sdp"))
        peerConnection?.setRemoteDescription(
            object : SimpleSdpObserver() {
                override fun onSetSuccess() {
                    remoteDescriptionSet = true
                    flushPendingIce()
                    peerConnection?.createAnswer(
                        object : SimpleSdpObserver() {
                            override fun onCreateSuccess(answer: SessionDescription?) {
                                answer ?: return
                                peerConnection?.setLocalDescription(SimpleSdpObserver(), answer)
                                onSendSignal(
                                    "SDP_ANSWER",
                                    JSONObject().apply {
                                        put("type", answer.type.canonicalForm())
                                        put("sdp", answer.description)
                                    }
                                )
                            }
                        },
                        MediaConstraints()
                    )
                }
            },
            desc
        )
    }

    fun onRemoteAnswer(payload: JSONObject) {
        val desc = SessionDescription(SessionDescription.Type.ANSWER, payload.getString("sdp"))
        peerConnection?.setRemoteDescription(
            object : SimpleSdpObserver() {
                override fun onSetSuccess() {
                    remoteDescriptionSet = true
                    flushPendingIce()
                }
            },
            desc
        )
    }

    fun onRemoteIce(payload: JSONObject) {
        val cand = IceCandidate(
            payload.optString("sdpMid", ""),
            payload.optInt("sdpMLineIndex", 0),
            payload.getString("candidate")
        )
        if (!remoteDescriptionSet || peerConnection == null) {
            pendingRemoteIce.add(cand)
        } else {
            runCatching { peerConnection?.addIceCandidate(cand) }
        }
    }

    private fun flushPendingIce() {
        val pc = peerConnection ?: return
        val snapshot = pendingRemoteIce.toList()
        pendingRemoteIce.clear()
        snapshot.forEach { c -> runCatching { pc.addIceCandidate(c) } }
    }

    fun sendText(text: String): Boolean {
        val dc = dataChannel ?: return false
        if (dc.state() != DataChannel.State.OPEN) return false
        val buf = ByteBuffer.wrap(text.toByteArray(Charsets.UTF_8))
        return dc.send(DataChannel.Buffer(buf, false))
    }

    fun sendBinary(bytes: ByteArray): Boolean {
        val dc = dataChannel ?: return false
        if (dc.state() != DataChannel.State.OPEN) return false
        // Event-driven 8 MB high-water backpressure saturates Gigabit Wi-Fi without Thread.sleep stalls
        if (dc.bufferedAmount() > HIGH_WATER_BYTES) {
            synchronized(bufferLock) {
                while (dc.state() == DataChannel.State.OPEN && dc.bufferedAmount() > LOW_WATER_BYTES) {
                    bufferLock.wait(8)
                }
            }
        }
        if (dc.state() != DataChannel.State.OPEN) return false
        return dc.send(DataChannel.Buffer(ByteBuffer.wrap(bytes), true))
    }

    fun close() {
        remoteDescriptionSet = false
        pendingRemoteIce.clear()
        synchronized(bufferLock) { bufferLock.notifyAll() }
        runCatching { dataChannel?.close() }
        runCatching { dataChannel?.dispose() }
        runCatching { peerConnection?.close() }
        runCatching { peerConnection?.dispose() }
        runCatching { factory?.dispose() }
        dataChannel = null
        peerConnection = null
        factory = null
    }

    private fun attachChannel(channel: DataChannel) {
        dataChannel = channel
        channel.registerObserver(
            object : DataChannel.Observer {
                override fun onBufferedAmountChange(previousAmount: Long) {
                    if (channel.bufferedAmount() <= LOW_WATER_BYTES) {
                        synchronized(bufferLock) { bufferLock.notifyAll() }
                    }
                }
                override fun onStateChange() {
                    when (channel.state()) {
                        DataChannel.State.OPEN -> listener.onChannelOpen()
                        DataChannel.State.CLOSED -> {
                            synchronized(bufferLock) { bufferLock.notifyAll() }
                            listener.onDisconnected("CLOSED")
                        }
                        else -> Unit
                    }
                }
                override fun onMessage(buffer: DataChannel.Buffer) {
                    val data = ByteArray(buffer.data.remaining())
                    buffer.data.get(data)
                    if (buffer.binary) {
                        listener.onBinaryFrame(data)
                    } else {
                        listener.onTextFrame(String(data, Charsets.UTF_8))
                    }
                }
            }
        )
    }

    private open class SimpleSdpObserver : SdpObserver {
        override fun onCreateSuccess(sdp: SessionDescription?) = Unit
        override fun onSetSuccess() = Unit
        override fun onCreateFailure(error: String?) = Unit
        override fun onSetFailure(error: String?) = Unit
    }

    companion object {
        private const val HIGH_WATER_BYTES = 8L * 1024L * 1024L
        private const val LOW_WATER_BYTES = 2L * 1024L * 1024L
        private val factoryInitialized = AtomicBoolean(false)

        private fun ensureFactoryInitialized(appContext: Context) {
            if (factoryInitialized.compareAndSet(false, true)) {
                PeerConnectionFactory.initialize(
                    PeerConnectionFactory.InitializationOptions.builder(appContext)
                        .createInitializationOptions()
                )
            }
        }
    }
}
