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
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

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
    @Volatile
    private var primaryChannel: DataChannel? = null
    private val dataLanes = CopyOnWriteArrayList<DataChannel>()

    private val pendingRemoteIce = mutableListOf<IceCandidate>()
    private val iceLock = Any()
    private val bufferLock = ReentrantLock()
    private val bufferCondition = bufferLock.newCondition()
    private val closed = AtomicBoolean(false)
    private val activeSends = AtomicInteger(0)
    @Volatile
    private var remoteDescriptionSet = false
    @Volatile
    private var strictLanHostOnly = true

    fun start(initiator: Boolean, strictLanOnly: Boolean = true) {
        close()
        closed.set(false)
        strictLanHostOnly = strictLanOnly
        ensureFactoryInitialized(context.applicationContext)
        factory = PeerConnectionFactory.builder().createPeerConnectionFactory()

        // Always include domestic STUN for pure P2P discovery (0 B server relay traffic).
        // ICE RFC 8445 prioritizes LAN host candidates first, while STUN bridges Chrome mDNS (.local) & router hairpinning.
        val iceServers = listOf(
            PeerConnection.IceServer.builder("stun:stun.miwifi.com:3478").createIceServer(),
            PeerConnection.IceServer.builder("stun:stun.qq.com:3478").createIceServer(),
            PeerConnection.IceServer.builder("stun:stun.chat.bilibili.com:3478").createIceServer()
        )
        val rtcConfig = PeerConnection.RTCConfiguration(iceServers).apply {
            bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE
            tcpCandidatePolicy = PeerConnection.TcpCandidatePolicy.ENABLED
            continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY
        }

        peerConnection = factory?.createPeerConnection(
            rtcConfig,
            object : PeerConnection.Observer {
                override fun onSignalingChange(state: PeerConnection.SignalingState?) = Unit
                override fun onIceConnectionChange(state: PeerConnection.IceConnectionState?) {
                    if (closed.get()) return
                    when (state) {
                        PeerConnection.IceConnectionState.FAILED -> listener.onDisconnected("ICE_FAILED")
                        PeerConnection.IceConnectionState.CLOSED -> listener.onDisconnected("CLOSED")
                        else -> Unit
                    }
                }
                override fun onIceConnectionReceivingChange(receiving: Boolean) = Unit
                override fun onIceGatheringChange(state: PeerConnection.IceGatheringState?) = Unit
                override fun onIceCandidate(candidate: IceCandidate?) {
                    candidate ?: return
                    if (strictLanHostOnly && isVirtualProxyCandidate(candidate.sdp)) return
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
            val controlInit = DataChannel.Init().apply { ordered = true }
            peerConnection?.createDataChannel("liuxia-transfer", controlInit)?.let(::attachChannel)
            // 4 parallel reliable-unordered bulk SCTP lanes: 100% reliable (no maxRetransmits) with ZERO
            // Head-of-Line blocking; both ends reassemble by chunkIndex before hashing & saving.
            val bulkInit = DataChannel.Init().apply { ordered = false }
            for (i in 1..EXTRA_DATA_LANES) {
                peerConnection?.createDataChannel("liuxia-data-$i", bulkInit)?.let(::attachChannel)
            }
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
                            override fun onCreateSuccess(sdp: SessionDescription?) {
                                sdp ?: return
                                peerConnection?.setLocalDescription(SimpleSdpObserver(), sdp)
                                onSendSignal(
                                    "SDP_ANSWER",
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
        if (closed.get()) return
        val sdp = payload.optString("candidate", "")
        if (sdp.isBlank()) return
        if (strictLanHostOnly && isVirtualProxyCandidate(sdp)) return
        val candidate = IceCandidate(
            payload.optString("sdpMid", "0"),
            payload.optInt("sdpMLineIndex", 0),
            sdp
        )
        val pcToAdd: PeerConnection? = synchronized(iceLock) {
            if (!remoteDescriptionSet || peerConnection == null) {
                pendingRemoteIce.add(candidate)
                null
            } else {
                peerConnection
            }
        }
        if (pcToAdd != null && !closed.get()) {
            runCatching { pcToAdd.addIceCandidate(candidate) }
        }
    }

    private fun flushPendingIce() {
        val snapshot: List<IceCandidate>
        val pc: PeerConnection?
        synchronized(iceLock) {
            pc = peerConnection
            snapshot = pendingRemoteIce.toList()
            pendingRemoteIce.clear()
        }
        if (pc == null || closed.get()) return
        snapshot.forEach { c -> runCatching { pc.addIceCandidate(c) } }
    }

    fun sendText(text: String): Boolean {
        if (closed.get()) return false
        activeSends.incrementAndGet()
        return try {
            if (closed.get()) return false
            val dc = primaryChannel ?: return false
            if (dc.state() != DataChannel.State.OPEN) return false
            val buf = ByteBuffer.wrap(text.toByteArray(Charsets.UTF_8))
            dc.send(DataChannel.Buffer(buf, false))
        } catch (_: Throwable) {
            false
        } finally {
            activeSends.decrementAndGet()
        }
    }

    /**
     * Returns all currently OPEN dedicated bulk binary SCTP lanes (`liuxia-data-1..4`),
     * gracefully falling back to the primary control channel if communicating with an older peer.
     */
    fun getOpenBulkLanes(): List<DataChannel> {
        if (closed.get()) return emptyList()
        val bulks = dataLanes.filter {
            it !== primaryChannel && runCatching { it.state() == DataChannel.State.OPEN }.getOrDefault(false)
        }
        if (bulks.isNotEmpty()) return bulks
        val p = primaryChannel
        return if (p != null && runCatching { p.state() == DataChannel.State.OPEN }.getOrDefault(false)) listOf(p) else emptyList()
    }

    fun pickTransferLane(): DataChannel? = getOpenBulkLanes().firstOrNull()

    /**
     * Stripes a binary chunk onto the least-buffered open bulk SCTP lane while respecting both
     * per-lane (2 MB) and aggregate (8 MB) watermarks safely below Chromium's 16 MB SCTP cap.
     * Returns the lane written to so the caller can drain all used lanes before sending FILE_DONE.
     */
    fun sendBinaryStriped(bytes: ByteArray): DataChannel? {
        if (closed.get()) return null
        activeSends.incrementAndGet()
        return try {
            val deadlineNs = System.nanoTime() + TimeUnit.SECONDS.toNanos(SEND_STALL_TIMEOUT_SEC)
            var waited = false
            while (!closed.get()) {
                val lanes = getOpenBulkLanes()
                if (lanes.isEmpty()) return null

                var bestLane: DataChannel? = null
                var bestBuf = Long.MAX_VALUE
                var totalBuf = 0L
                for (lane in lanes) {
                    val b = runCatching { lane.bufferedAmount() }.getOrDefault(Long.MAX_VALUE)
                    if (b < Long.MAX_VALUE) {
                        totalBuf += b
                        if (b < bestBuf) {
                            bestBuf = b
                            bestLane = lane
                        }
                    }
                }

                val laneLimit = if (waited) LANE_LOW_WATER_BYTES else LANE_HIGH_WATER_BYTES
                val aggLimit = if (waited) AGGREGATE_LOW_WATER_BYTES else AGGREGATE_HIGH_WATER_BYTES
                if (bestLane != null && bestBuf <= laneLimit && totalBuf <= aggLimit) {
                    if (closed.get() || runCatching { bestLane.state() != DataChannel.State.OPEN }.getOrDefault(true)) {
                        return null
                    }
                    val ok = bestLane.send(DataChannel.Buffer(ByteBuffer.wrap(bytes), true))
                    return if (ok) bestLane else null
                }

                waited = true
                if (System.nanoTime() >= deadlineNs || Thread.currentThread().isInterrupted) return null
                bufferLock.withLock {
                    if (!closed.get()) {
                        bufferCondition.await(4, TimeUnit.MILLISECONDS)
                    }
                }
            }
            null
        } catch (_: Throwable) {
            null
        } finally {
            activeSends.decrementAndGet()
        }
    }

    fun sendBinaryOnLane(lane: DataChannel?, bytes: ByteArray): Boolean {
        if (lane == null) return sendBinaryStriped(bytes) != null
        if (closed.get()) return false
        activeSends.incrementAndGet()
        return try {
            if (closed.get() || runCatching { lane.state() != DataChannel.State.OPEN }.getOrDefault(true)) {
                return false
            }
            val highWater = runCatching { lane.bufferedAmount() > LANE_HIGH_WATER_BYTES }.getOrDefault(true)
            if (highWater) {
                val deadlineNs = System.nanoTime() + TimeUnit.SECONDS.toNanos(SEND_STALL_TIMEOUT_SEC)
                bufferLock.withLock {
                    while (!closed.get()) {
                        if (runCatching { lane.state() != DataChannel.State.OPEN }.getOrDefault(true)) {
                            return false
                        }
                        val curBuf = runCatching { lane.bufferedAmount() }.getOrDefault(Long.MAX_VALUE)
                        if (curBuf <= LANE_LOW_WATER_BYTES) break
                        if (System.nanoTime() >= deadlineNs || Thread.currentThread().isInterrupted) return false
                        bufferCondition.await(4, TimeUnit.MILLISECONDS)
                    }
                }
            }
            if (closed.get() || runCatching { lane.state() != DataChannel.State.OPEN }.getOrDefault(true)) {
                return false
            }
            lane.send(DataChannel.Buffer(ByteBuffer.wrap(bytes), true))
        } catch (_: Throwable) {
            false
        } finally {
            activeSends.decrementAndGet()
        }
    }

    fun sendBinary(bytes: ByteArray): Boolean = sendBinaryStriped(bytes) != null

    /**
     * Waits until ALL used SCTP lanes flush their buffered binary chunks to 0 before sending
     * FILE_DONE on the control channel, preventing premature EOF or undetected lane drops.
     */
    fun waitUntilAllLanesDrained(lanes: Collection<DataChannel>, timeoutMs: Long = 30_000L): Boolean {
        if (lanes.isEmpty()) return !closed.get()
        if (closed.get()) return false
        activeSends.incrementAndGet()
        return try {
            val deadlineNs = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs)
            bufferLock.withLock {
                while (!closed.get()) {
                    var allZero = true
                    for (lane in lanes) {
                        if (runCatching { lane.state() != DataChannel.State.OPEN }.getOrDefault(true)) {
                            return false
                        }
                        val curBuf = runCatching { lane.bufferedAmount() }.getOrDefault(Long.MAX_VALUE)
                        if (curBuf > 0L) {
                            allZero = false
                            break
                        }
                    }
                    if (allZero) return true
                    if (System.nanoTime() >= deadlineNs || Thread.currentThread().isInterrupted) {
                        return false
                    }
                    bufferCondition.await(8, TimeUnit.MILLISECONDS)
                }
            }
            false
        } catch (_: Throwable) {
            false
        } finally {
            activeSends.decrementAndGet()
        }
    }

    fun waitUntilBufferedDrained(lane: DataChannel?, timeoutMs: Long = 30_000L): Boolean {
        return waitUntilAllLanesDrained(if (lane != null) listOf(lane) else emptyList(), timeoutMs)
    }

    fun close() {
        closed.set(true)
        synchronized(iceLock) {
            remoteDescriptionSet = false
            pendingRemoteIce.clear()
        }
        val lanesSnapshot = dataLanes.toList()
        dataLanes.clear()
        primaryChannel = null
        bufferLock.withLock { bufferCondition.signalAll() }

        // Wait briefly for any in-flight sendBinary/sendText to exit before disposing native libwebrtc objects
        val waitUntil = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(400)
        while (activeSends.get() > 0 && System.nanoTime() < waitUntil) {
            runCatching { Thread.sleep(2) }
        }

        lanesSnapshot.forEach { lane ->
            runCatching { lane.unregisterObserver() }
            runCatching { lane.close() }
            runCatching { lane.dispose() }
        }
        val pc = peerConnection
        val f = factory
        peerConnection = null
        factory = null
        runCatching { pc?.close() }
        runCatching { pc?.dispose() }
        runCatching { f?.dispose() }
    }

    private fun attachChannel(channel: DataChannel) {
        val label = channel.label().orEmpty()
        val isPrimary = label == "liuxia-transfer" || (primaryChannel == null && !label.startsWith("liuxia-data-"))
        if (isPrimary) {
            primaryChannel = channel
        }
        if (!dataLanes.contains(channel)) {
            dataLanes.add(channel)
        }
        channel.registerObserver(
            object : DataChannel.Observer {
                override fun onBufferedAmountChange(previousAmount: Long) {
                    if (closed.get()) return
                    val cur = runCatching { channel.bufferedAmount() }.getOrDefault(0L)
                    if (cur <= LANE_LOW_WATER_BYTES || cur == 0L) {
                        bufferLock.withLock { bufferCondition.signalAll() }
                    }
                }
                override fun onStateChange() {
                    if (closed.get()) return
                    when (runCatching { channel.state() }.getOrNull()) {
                        DataChannel.State.OPEN -> {
                            if (isPrimary) runCatching { listener.onChannelOpen() }
                            bufferLock.withLock { bufferCondition.signalAll() }
                        }
                        DataChannel.State.CLOSED -> {
                            dataLanes.remove(channel)
                            bufferLock.withLock { bufferCondition.signalAll() }
                            if (isPrimary) runCatching { listener.onDisconnected("CLOSED") }
                        }
                        else -> Unit
                    }
                }
                override fun onMessage(buffer: DataChannel.Buffer) {
                    if (closed.get()) return
                    runCatching {
                        val data = ByteArray(buffer.data.remaining())
                        buffer.data.get(data)
                        if (buffer.binary) {
                            listener.onBinaryFrame(data)
                        } else {
                            listener.onTextFrame(String(data, Charsets.UTF_8))
                        }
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
        private val factoryInitialized = AtomicBoolean(false)
        private const val EXTRA_DATA_LANES = 4
        private const val LANE_HIGH_WATER_BYTES = 2L * 1024L * 1024L
        private const val LANE_LOW_WATER_BYTES = 1024L * 1024L
        private const val AGGREGATE_HIGH_WATER_BYTES = 8L * 1024L * 1024L
        private const val AGGREGATE_LOW_WATER_BYTES = 4L * 1024L * 1024L
        private const val SEND_STALL_TIMEOUT_SEC = 30L
        private val VIRTUAL_PROXY_CANDIDATE_REGEX = Regex("""\b198\.(18|19)\.\d{1,3}\.\d{1,3}\b""")

        private fun isVirtualProxyCandidate(sdp: String): Boolean =
            VIRTUAL_PROXY_CANDIDATE_REGEX.containsMatchIn(sdp)

        private fun ensureFactoryInitialized(appContext: Context) {
            if (factoryInitialized.compareAndSet(false, true)) {
                val opts = PeerConnectionFactory.InitializationOptions.builder(appContext)
                    .setEnableInternalTracer(false)
                    .createInitializationOptions()
                PeerConnectionFactory.initialize(opts)
            }
        }
    }
}
