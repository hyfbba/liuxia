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

    fun start(initiator: Boolean) {
        close()
        PeerConnectionFactory.initialize(
            PeerConnectionFactory.InitializationOptions.builder(context.applicationContext)
                .createInitializationOptions()
        )
        factory = PeerConnectionFactory.builder().createPeerConnectionFactory()
        val iceServers = listOf(
            PeerConnection.IceServer.builder("stun:stun.l.google.com:19302").createIceServer()
        )
        val rtcConfig = PeerConnection.RTCConfiguration(iceServers).apply {
            bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE
        }

        peerConnection = factory?.createPeerConnection(
            rtcConfig,
            object : PeerConnection.Observer {
                override fun onSignalingChange(state: PeerConnection.SignalingState?) = Unit
                override fun onIceConnectionChange(state: PeerConnection.IceConnectionState?) {
                    if (state == PeerConnection.IceConnectionState.FAILED ||
                        state == PeerConnection.IceConnectionState.DISCONNECTED
                    ) {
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
        peerConnection?.setRemoteDescription(SimpleSdpObserver(), desc)
    }

    fun onRemoteIce(payload: JSONObject) {
        val cand = IceCandidate(
            payload.optString("sdpMid", ""),
            payload.optInt("sdpMLineIndex", 0),
            payload.getString("candidate")
        )
        peerConnection?.addIceCandidate(cand)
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
        while (dc.bufferedAmount() > 1024 * 1024) {
            Thread.sleep(10)
        }
        return dc.send(DataChannel.Buffer(ByteBuffer.wrap(bytes), true))
    }

    fun close() {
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
                override fun onBufferedAmountChange(previousAmount: Long) = Unit
                override fun onStateChange() {
                    when (channel.state()) {
                        DataChannel.State.OPEN -> listener.onChannelOpen()
                        DataChannel.State.CLOSED -> listener.onDisconnected("CLOSED")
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
}
