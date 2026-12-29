package com.liuxia.feature.transfer.lan2

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.Closeable
import java.io.InputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.X509Certificate
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLServerSocket
import javax.net.ssl.SSLSocket
import kotlin.concurrent.thread

data class LanV2PeerSessionInfo(
    val deviceId: String,
    val name: String,
    val platform: String,
    val certSha256: String,
    val certFp16: String,
    val sas6: String,
    val trusted: Boolean
)

data class LanV2SendItem(
    val fileId: Int,
    val relPath: String,
    val sizeBytes: Long,
    val mtimeMs: Long,
    val openInputStream: () -> InputStream?
)

data class LanV2SasPrompt(
    val deviceId: String,
    val peerName: String,
    val sas6: String,
    val isInbound: Boolean
)

interface LanV2SessionListener {
    fun onPeerConnected(info: LanV2PeerSessionInfo)
    fun onPeerDisconnected(reason: String)
    fun onSasConfirmRequired(prompt: LanV2SasPrompt)
    fun onIncomingOffer(offer: LanV2FrameCodec.TransferOfferPayload)
    fun onClipboardReceived(senderName: String, text: String, tsMs: Long)
    fun onTransferProgress(
        transferId: String,
        label: String,
        bytesDone: Long,
        totalBytes: Long,
        speedBps: Long,
        isSend: Boolean
    )
    fun onFileReceived(
        transferId: String,
        fileId: Int,
        fileName: String,
        sizeBytes: Long,
        verified: Boolean,
        locationRef: String
    )
    fun onTransferCompleted(transferId: String, isSend: Boolean, summary: String)
    fun onTransferFailed(transferId: String, isSend: Boolean, reason: String)
}

/**
 * Full bidirectional LAN v2 mutual-TLS 1.3 transport node for Android:
 * - Connects outbound to Desktop v1.0.0 via QR (`liuxia://lan2?...`), discovered peer, or manual IP
 * - Listens inbound on TCP 45881 (or ephemeral fallback) so Desktop can also click Android in Nearby Peers
 * - Streams multi-GB files at native Gigabit TCP speed with 64 MiB BLOCK_HASH + Merkle + SHA-256 verification
 * - Supports bidirectional CLIPBOARD_SYNC, PING/PONG, and Desktop SPEEDTEST_REQ
 */
class LanV2NodeEngine(
    private val identityStore: LanV2IdentityStore,
    private val deviceNameProvider: () -> String,
    private val openReceiveSink: (fileName: String, sizeBytes: Long) -> Pair<OutputStream?, String>,
    private val finalizeReceiveSink: (locationRef: String, commit: Boolean) -> Unit,
    private val listener: LanV2SessionListener
) {
    companion object {
        private const val CONNECT_TIMEOUT_MS = 2_500
        private const val HANDSHAKE_TIMEOUT_MS = 6_000
        private const val OFFER_WAIT_TIMEOUT_MS = 90_000L
        private const val FILE_ACK_TIMEOUT_MS = 90_000L
        private const val SOCKET_BUF_BYTES = 2 * 1024 * 1024
        private const val PROGRESS_INTERVAL_MS = 80L
    }

    private data class ActiveReceiveFile(
        val fileId: Int,
        val relPath: String,
        val expectedSize: Long,
        val locationRef: String,
        val out: BufferedOutputStream,
        val wholeDigest: MessageDigest = MessageDigest.getInstance("SHA-256"),
        var blockDigest: MessageDigest = MessageDigest.getInstance("SHA-256"),
        var blockBytes: Long = 0L,
        var bytesWritten: Long = 0L,
        val blockHashes: MutableList<ByteArray> = mutableListOf()
    )

    private data class ActiveReceiveTransfer(
        val transferId: String,
        val rootName: String,
        val totalBytes: Long,
        val blockSize: Long,
        val startedAtMs: Long,
        val pendingEntries: MutableMap<Int, LanV2FrameCodec.TransferEntry>,
        var currentFile: ActiveReceiveFile? = null,
        var bytesDone: Long = 0L,
        var lastProgressMs: Long = 0L
    )

    private inner class ActiveConnection(
        val socket: SSLSocket,
        val input: BufferedInputStream,
        val output: BufferedOutputStream,
        @Volatile var info: LanV2PeerSessionInfo
    ) : Closeable {
        val writeLock = Any()
        val closed = AtomicBoolean(false)
        val pairAckWaiters = ConcurrentHashMap<String, CompletableDeferred<LanV2FrameCodec.PairAckPayload>>()
        val offerRespWaiters = ConcurrentHashMap<String, CompletableDeferred<Result<LanV2FrameCodec.TransferAcceptPayload>>>()
        val fileAckWaiters = ConcurrentHashMap<Int, CompletableDeferred<LanV2FrameCodec.FileAckPayload>>()
        @Volatile var pendingInboundOffer: LanV2FrameCodec.TransferOfferPayload? = null
        @Volatile var activeReceive: ActiveReceiveTransfer? = null
        @Volatile var pendingInboundSas: Boolean = false
        val sendCancelled = AtomicBoolean(false)
        @Volatile var activeSendTransferId: String = ""

        fun sendFrame(frame: LanV2FrameCodec.Frame) {
            if (closed.get()) throw IllegalStateException("LAN v2 连接已关闭")
            synchronized(writeLock) {
                LanV2FrameCodec.writeFrame(output, frame)
            }
        }

        fun sendFileDataSlice(fileId: Int, offset: Long, buf: ByteArray, len: Int) {
            if (closed.get()) throw IllegalStateException("LAN v2 连接已关闭")
            synchronized(writeLock) {
                LanV2FrameCodec.writeFileDataSlice(output, fileId, offset, buf, len)
            }
        }

        fun failAllWaiters(reason: String) {
            val pairList = pairAckWaiters.values.toList()
            pairAckWaiters.clear()
            pairList.forEach {
                it.complete(LanV2FrameCodec.PairAckPayload(paired = false, error = reason))
            }
            val offerList = offerRespWaiters.values.toList()
            offerRespWaiters.clear()
            offerList.forEach { it.complete(Result.failure(IllegalStateException(reason))) }
            val ackList = fileAckWaiters.values.toList()
            fileAckWaiters.clear()
            ackList.forEach {
                it.complete(LanV2FrameCodec.FileAckPayload(0, false, "", reason))
            }
        }

        fun abortReceive(reason: String?) {
            val rx = activeReceive ?: return
            activeReceive = null
            rx.currentFile?.let { cur ->
                runCatching { cur.out.close() }
                finalizeReceiveSink(cur.locationRef, false)
            }
            if (reason != null) {
                listener.onTransferFailed(rx.transferId, isSend = false, reason = reason)
            }
        }

        override fun close() {
            if (!closed.compareAndSet(false, true)) return
            failAllWaiters("连接已断开")
            abortReceive(null)
            runCatching { socket.close() }
        }
    }

    private val listenerRunning = AtomicBoolean(false)
    @Volatile private var serverSocket: SSLServerSocket? = null
    @Volatile private var acceptThread: Thread? = null
    @Volatile private var activeConn: ActiveConnection? = null
    @Volatile private var cachedSslContext: SSLContext? = null
    private val localPortVal = AtomicLong(0L)

    fun localPort(): Int = localPortVal.get().toInt()

    fun currentPeer(): LanV2PeerSessionInfo? = activeConn?.takeIf { !it.closed.get() }?.info

    fun isConnected(): Boolean = currentPeer() != null

    private fun getSslContext(): SSLContext {
        cachedSslContext?.let { return it }
        synchronized(this) {
            cachedSslContext?.let { return it }
            val ctx = LanV2CryptoUtil.buildMutualTlsContext(identityStore.getOrCreateIdentity())
            cachedSslContext = ctx
            return ctx
        }
    }

    fun startListener() {
        if (!listenerRunning.compareAndSet(false, true)) return
        thread(name = "liuxia-lan2-accept", isDaemon = true) {
            try {
                val sslCtx = getSslContext()
                val ss = runCatching {
                    (sslCtx.serverSocketFactory.createServerSocket(LanV2FrameCodec.DEFAULT_TCP_PORT) as SSLServerSocket)
                }.getOrElse {
                    (sslCtx.serverSocketFactory.createServerSocket(0) as SSLServerSocket)
                }.apply {
                    reuseAddress = true
                    if (supportedProtocols.contains("TLSv1.3")) {
                        enabledProtocols = arrayOf("TLSv1.3")
                    }
                    needClientAuth = true
                }
                serverSocket = ss
                localPortVal.set(ss.localPort.toLong())

                while (listenerRunning.get()) {
                    val client = try {
                        ss.accept() as SSLSocket
                    } catch (_: Throwable) {
                        if (!listenerRunning.get()) break
                        continue
                    }
                    thread(name = "liuxia-lan2-inbound", isDaemon = true) {
                        handleInboundSocket(client)
                    }
                }
            } catch (_: Throwable) {
                localPortVal.set(0L)
            }
        }
    }

    fun stopListener() {
        if (!listenerRunning.compareAndSet(true, false)) return
        localPortVal.set(0L)
        runCatching { serverSocket?.close() }
        serverSocket = null
        acceptThread?.interrupt()
        acceptThread = null
    }

    /**
     * Connects to a Desktop LAN v2 node from a scanned `liuxia://lan2?...` QR payload,
     * verifies leaf fingerprint + mTLS 1.3 + PIN, and persists TOFU trust.
     */
    suspend fun connectQr(rawQr: String): Result<LanV2PeerSessionInfo> = withContext(Dispatchers.IO) {
        val target = LanV2FrameCodec.parseQrPayload(rawQr).getOrElse { return@withContext Result.failure(it) }
        connectOutbound(
            ips = target.ips,
            port = target.port,
            expectedFp16 = target.certFp16,
            pin = target.pin
        )
    }

    /**
     * Connects to a discovered LAN v2 Desktop peer (instant reconnect if already trusted,
     * otherwise triggers 6-digit SAS pairing confirmation on Desktop).
     */
    suspend fun connectDiscoveredPeer(peer: LanV2DiscoveredPeer): Result<LanV2PeerSessionInfo> =
        withContext(Dispatchers.IO) {
            connectOutbound(
                ips = peer.lanIps,
                port = peer.tcpPort,
                expectedFp16 = peer.certFp16,
                pin = null
            )
        }

    suspend fun connectOutbound(
        ips: List<String>,
        port: Int,
        expectedFp16: String? = null,
        pin: String? = null
    ): Result<LanV2PeerSessionInfo> = withContext(Dispatchers.IO) {
        runCatching {
            require(ips.isNotEmpty()) { "目标电脑局域网地址为空" }
            require(port in 1..65535) { "目标端口无效" }
            val identity = identityStore.getOrCreateIdentity()
            val sslCtx = getSslContext()

            val tcp = connectFastestTcp(ips, port)
            tuneSocket(tcp)
            val ssl = (sslCtx.socketFactory.createSocket(tcp, "liuxia.local", port, true) as SSLSocket).apply {
                useClientMode = true
                if (!supportedProtocols.contains("TLSv1.3")) {
                    close()
                    error("当前系统不支持 TLS 1.3，请改用「纯内网双向传」兼容模式")
                }
                enabledProtocols = arrayOf("TLSv1.3")
                soTimeout = HANDSHAKE_TIMEOUT_MS
            }

            try {
                ssl.startHandshake()
                val peerCertSha = extractPeerCertSha256(ssl)
                if (!expectedFp16.isNullOrBlank()) {
                    val expectedClean = expectedFp16.trim().lowercase(Locale.ROOT)
                    if (!LanV2CryptoUtil.isFp16Hex(expectedClean) ||
                        !LanV2CryptoUtil.constantTimeEquals(
                            peerCertSha.substring(0, 16).toByteArray(),
                            expectedClean.toByteArray()
                        )
                    ) {
                        error("对端证书指纹与二维码不匹配，已拒绝连接")
                    }
                }

                val input = BufferedInputStream(ssl.inputStream, 256 * 1024)
                val output = BufferedOutputStream(ssl.outputStream, 256 * 1024)

                val localNonce = ByteArray(32).also { SecureRandom().nextBytes(it) }
                val localHello = buildHello(identity, localNonce)
                LanV2FrameCodec.writeFrame(output, LanV2FrameCodec.Frame.Hello(localHello))

                val peerHelloFrame = LanV2FrameCodec.readFrameOrNull(input)
                    ?: error("对端在握手阶段关闭了连接")
                val peerHello = (peerHelloFrame as? LanV2FrameCodec.Frame.Hello)?.payload
                    ?: error("首帧协议错误（需为 HELLO）")
                val peerNonce = validateHello(peerHello)

                val trusted = identityStore.checkTrustOrReject(peerHello.deviceId, peerCertSha).getOrThrow()

                // Post-HELLO liveness & trust-acceptance probe (matches Desktop `connect()`)
                val probe = System.currentTimeMillis() xor java.nio.ByteBuffer.wrap(localNonce, 0, 8).long
                LanV2FrameCodec.writeFrame(output, LanV2FrameCodec.Frame.Ping(probe))
                when (val probeResp = LanV2FrameCodec.readFrameOrNull(input)) {
                    is LanV2FrameCodec.Frame.Pong -> {
                        if (probeResp.ts != probe) error("握手确认码不匹配")
                    }
                    is LanV2FrameCodec.Frame.PairAck -> {
                        if (!probeResp.payload.paired) {
                            error(probeResp.payload.error ?: "对端拒绝建立连接")
                        }
                    }
                    else -> error("对端握手响应异常")
                }

                val sas6 = LanV2CryptoUtil.deriveSas6(identity.certSha256, peerCertSha, localNonce, peerNonce)
                val peerInfo = LanV2PeerSessionInfo(
                    deviceId = peerHello.deviceId,
                    name = peerHello.name,
                    platform = peerHello.platform,
                    certSha256 = peerCertSha,
                    certFp16 = peerCertSha.substring(0, 16),
                    sas6 = sas6,
                    trusted = trusted
                )

                ssl.soTimeout = 0
                val conn = ActiveConnection(ssl, input, output, peerInfo)
                replaceActiveConnection(conn)
                startReaderThread(conn)

                // Complete pairing when not yet trusted (or when explicit QR PIN was supplied)
                if (!pin.isNullOrBlank()) {
                    val waiter = CompletableDeferred<LanV2FrameCodec.PairAckPayload>()
                    conn.pairAckWaiters["pin"] = waiter
                    conn.sendFrame(LanV2FrameCodec.Frame.PairReq(LanV2FrameCodec.PairReqPayload(pin = pin)))
                    val ack = withTimeout(8_000L) { waiter.await() }
                    if (!ack.paired) {
                        disconnect("配对失败：${ack.error ?: "配对码不正确"}")
                        error(ack.error ?: "配对码不正确，请刷新电脑端二维码后重试")
                    }
                    identityStore.upsertTrustedPeer(
                        LanV2TrustedPeer(
                            deviceId = peerInfo.deviceId,
                            displayName = peerInfo.name,
                            platform = peerInfo.platform,
                            certSha256 = peerInfo.certSha256
                        )
                    ).getOrThrow()
                    conn.info = peerInfo.copy(trusted = true)
                    listener.onPeerConnected(conn.info)
                    conn.info
                } else if (!trusted) {
                    // SAS pairing flow: show 6-digit SAS on phone & ask Desktop user to confirm
                    listener.onSasConfirmRequired(
                        LanV2SasPrompt(
                            deviceId = peerInfo.deviceId,
                            peerName = peerInfo.name,
                            sas6 = sas6,
                            isInbound = false
                        )
                    )
                    val waiter = CompletableDeferred<LanV2FrameCodec.PairAckPayload>()
                    conn.pairAckWaiters["sas"] = waiter
                    conn.sendFrame(LanV2FrameCodec.Frame.PairReq(LanV2FrameCodec.PairReqPayload(sasConfirmed = true)))
                    val ack = withTimeout(35_000L) { waiter.await() }
                    if (!ack.paired) {
                        disconnect("电脑端未确认安全核验码")
                        error(ack.error ?: "电脑端拒绝或超时未确认 6 位安全核验码")
                    }
                    identityStore.upsertTrustedPeer(
                        LanV2TrustedPeer(
                            deviceId = peerInfo.deviceId,
                            displayName = peerInfo.name,
                            platform = peerInfo.platform,
                            certSha256 = peerInfo.certSha256
                        )
                    ).getOrThrow()
                    conn.info = peerInfo.copy(trusted = true)
                    listener.onPeerConnected(conn.info)
                    conn.info
                } else {
                    listener.onPeerConnected(conn.info)
                    conn.info
                }
            } catch (t: Throwable) {
                runCatching { ssl.close() }
                throw t
            }
        }
    }

    fun respondInboundSas(approved: Boolean) {
        val conn = activeConn ?: return
        if (!conn.pendingInboundSas) return
        conn.pendingInboundSas = false
        thread(name = "liuxia-lan2-sas-reply", isDaemon = true) {
            runCatching {
                var paired = approved
                var errMsg = if (approved) null else "手机端已拒绝安全核验码配对"
                if (paired) {
                    identityStore.upsertTrustedPeer(
                        LanV2TrustedPeer(
                            deviceId = conn.info.deviceId,
                            displayName = conn.info.name,
                            platform = conn.info.platform,
                            certSha256 = conn.info.certSha256
                        )
                    ).onFailure {
                        paired = false
                        errMsg = it.message ?: "写入信任列表失败"
                    }
                }
                conn.sendFrame(
                    LanV2FrameCodec.Frame.PairAck(
                        LanV2FrameCodec.PairAckPayload(
                            paired = paired,
                            sas = conn.info.sas6,
                            error = errMsg
                        )
                    )
                )
                if (paired) {
                    conn.info = conn.info.copy(trusted = true)
                    listener.onPeerConnected(conn.info)
                } else {
                    disconnect(errMsg ?: "已拒绝连接")
                }
            }
        }
    }

    fun respondIncomingOffer(transferId: String, accept: Boolean) {
        val conn = activeConn ?: return
        val offer = conn.pendingInboundOffer?.takeIf { it.transferId == transferId } ?: return
        conn.pendingInboundOffer = null
        thread(name = "liuxia-lan2-offer-reply", isDaemon = true) {
            runCatching {
                if (!accept) {
                    conn.sendFrame(
                        LanV2FrameCodec.Frame.TransferReject(
                            LanV2FrameCodec.TransferErrorPayload(
                                transferId = transferId,
                                reasonCode = "REJECTED",
                                message = "手机端已拒绝接收"
                            )
                        )
                    )
                    return@runCatching
                }

                val fileEntries = offer.entries.filter { !it.isDir }
                val accepted = fileEntries.map { LanV2FrameCodec.AcceptedEntry(it.fileId, 0L) }
                val pendingMap = LinkedHashMap<Int, LanV2FrameCodec.TransferEntry>()
                fileEntries.forEach { pendingMap[it.fileId] = it }

                conn.abortReceive(null)
                conn.activeReceive = ActiveReceiveTransfer(
                    transferId = offer.transferId,
                    rootName = offer.rootName,
                    totalBytes = offer.totalBytes,
                    blockSize = offer.blockSize.coerceAtLeast(1L),
                    startedAtMs = System.currentTimeMillis(),
                    pendingEntries = pendingMap
                )

                conn.sendFrame(
                    LanV2FrameCodec.Frame.TransferAccept(
                        LanV2FrameCodec.TransferAcceptPayload(
                            transferId = offer.transferId,
                            accepted = accepted
                        )
                    )
                )

                if (pendingMap.isEmpty()) {
                    conn.activeReceive = null
                    listener.onTransferCompleted(offer.transferId, isSend = false, summary = offer.rootName)
                }
            }.onFailure { err ->
                listener.onTransferFailed(transferId, isSend = false, reason = err.message ?: "确认接收失败")
            }
        }
    }

    suspend fun sendFiles(
        items: List<LanV2SendItem>,
        onFileAck: (transferId: String, fileId: Int, verified: Boolean, savedRelPath: String) -> Unit
    ): Result<String> = withContext(Dispatchers.IO) {
        val conn = activeConn?.takeIf { !it.closed.get() }
            ?: return@withContext Result.failure(IllegalStateException("尚未连接电脑桌面端"))
        if (items.isEmpty()) return@withContext Result.failure(IllegalArgumentException("待发送文件列表为空"))

        val transferId = UUID.randomUUID().toString()
        val rootName = if (items.size == 1) items.first().relPath else "${items.size} 个文件"
        val totalBytes = items.sumOf { it.sizeBytes.coerceAtLeast(0L) }
        val blockSize = LanV2FrameCodec.DEFAULT_BLOCK_SIZE

        conn.sendCancelled.set(false)
        conn.activeSendTransferId = transferId

        runCatching {
            val offerResp = CompletableDeferred<Result<LanV2FrameCodec.TransferAcceptPayload>>()
            conn.offerRespWaiters[transferId] = offerResp

            conn.sendFrame(
                LanV2FrameCodec.Frame.TransferOffer(
                    LanV2FrameCodec.TransferOfferPayload(
                        transferId = transferId,
                        rootName = rootName,
                        totalBytes = totalBytes,
                        blockSize = blockSize,
                        entries = items.map {
                            LanV2FrameCodec.TransferEntry(
                                fileId = it.fileId,
                                relPath = it.relPath,
                                size = it.sizeBytes,
                                mtimeMs = it.mtimeMs,
                                isDir = false
                            )
                        }
                    )
                )
            )

            val accept = withTimeout(OFFER_WAIT_TIMEOUT_MS) { offerResp.await() }.getOrThrow()
            val resumeMap = accept.accepted.associate { it.fileId to it.resumeOffset }

            val startedAt = System.currentTimeMillis()
            var lastProgressMs = 0L
            var totalSentBytes = items.sumOf { (resumeMap[it.fileId] ?: 0L).coerceAtMost(it.sizeBytes) }
            val readBuf = ByteArray(LanV2FrameCodec.MAX_DATA_CHUNK_BYTES)

            for (item in items) {
                if (conn.sendCancelled.get() || conn.closed.get()) {
                    error("已取消当前文件传输")
                }
                val resumeOffset = resumeMap[item.fileId] ?: continue
                val input = item.openInputStream() ?: error("无法读取待发送文件：${item.relPath}")

                val ackWaiter = CompletableDeferred<LanV2FrameCodec.FileAckPayload>()
                conn.fileAckWaiters[item.fileId] = ackWaiter

                try {
                    val blockHashes = ArrayList<ByteArray>()
                    val wholeDigest = if (resumeOffset == 0L) MessageDigest.getInstance("SHA-256") else null
                    var blockDigest = MessageDigest.getInstance("SHA-256")
                    var blockBytes = 0L
                    var offset = 0L

                    input.use { stream ->
                        // If resuming from a 64 MiB boundary, compute prefix block hashes cleanly
                        while (offset < resumeOffset) {
                            val blockRem = blockSize - blockBytes
                            val skipRem = resumeOffset - offset
                            val toRead = minOf(readBuf.size.toLong(), blockRem, skipRem).toInt()
                            val n = stream.read(readBuf, 0, toRead)
                            if (n <= 0) error("源文件提前结束（续传定位失败）")
                            blockDigest.update(readBuf, 0, n)
                            blockBytes += n
                            offset += n
                            if (blockBytes == blockSize) {
                                blockHashes.add(blockDigest.digest())
                                blockDigest = MessageDigest.getInstance("SHA-256")
                                blockBytes = 0L
                            }
                        }

                        while (offset < item.sizeBytes) {
                            if (conn.sendCancelled.get() || conn.closed.get()) {
                                error("已取消当前文件传输")
                            }
                            val blockRem = blockSize - blockBytes
                            val fileRem = item.sizeBytes - offset
                            val toRead = minOf(readBuf.size.toLong(), blockRem, fileRem).toInt()
                            val n = stream.read(readBuf, 0, toRead)
                            if (n <= 0) error("读取源文件提前结束：${item.relPath}")

                            blockDigest.update(readBuf, 0, n)
                            wholeDigest?.update(readBuf, 0, n)

                            conn.sendFileDataSlice(item.fileId, offset, readBuf, n)
                            offset += n
                            blockBytes += n
                            totalSentBytes += n

                            if (blockBytes == blockSize) {
                                val blockIdx = blockHashes.size
                                val digest = blockDigest.digest()
                                blockHashes.add(digest)
                                blockDigest = MessageDigest.getInstance("SHA-256")
                                blockBytes = 0L
                                conn.sendFrame(LanV2FrameCodec.Frame.BlockHash(item.fileId, blockIdx, digest))
                            }

                            val now = System.currentTimeMillis()
                            if (now - lastProgressMs >= PROGRESS_INTERVAL_MS || offset >= item.sizeBytes) {
                                lastProgressMs = now
                                val elapsed = maxOf(50L, now - startedAt)
                                val bps = (totalSentBytes * 1000L) / elapsed
                                listener.onTransferProgress(
                                    transferId = transferId,
                                    label = "正在千兆发送 ${item.relPath}",
                                    bytesDone = totalSentBytes,
                                    totalBytes = totalBytes,
                                    speedBps = bps,
                                    isSend = true
                                )
                            }
                        }
                    }

                    // Match Desktop `lan_v2.rs:3607`: fold trailing partial block (or empty 0-byte block) into Merkle root
                    if (blockBytes > 0L || blockHashes.isEmpty()) {
                        blockHashes.add(blockDigest.digest())
                    }
                    val merkleRoot = LanV2FrameCodec.computeMerkleRoot(blockHashes)
                    val wholeSha = wholeDigest?.let { LanV2CryptoUtil.bytesToHex(it.digest()) }

                    conn.sendFrame(
                        LanV2FrameCodec.Frame.FileEnd(
                            LanV2FrameCodec.FileEndPayload(
                                fileId = item.fileId,
                                merkleRootSha256 = merkleRoot,
                                wholeSha256 = wholeSha
                            )
                        )
                    )

                    val ack = withTimeout(FILE_ACK_TIMEOUT_MS) { ackWaiter.await() }
                    onFileAck(transferId, item.fileId, ack.verified, ack.savedRelPath)
                    if (!ack.verified) {
                        error(ack.error ?: "电脑端校验文件失败：${item.relPath}")
                    }
                } finally {
                    conn.fileAckWaiters.remove(item.fileId)
                }
            }

            listener.onTransferCompleted(transferId, isSend = true, summary = rootName)
            transferId
        }.onFailure { err ->
            conn.offerRespWaiters.remove(transferId)
            listener.onTransferFailed(transferId, isSend = true, reason = err.message ?: "发送失败")
        }.also {
            if (conn.activeSendTransferId == transferId) {
                conn.activeSendTransferId = ""
            }
        }
    }

    fun sendClipboard(text: String): Boolean {
        val conn = activeConn?.takeIf { !it.closed.get() } ?: return false
        val clean = text.trim()
        if (clean.isEmpty()) return false
        return runCatching {
            conn.sendFrame(
                LanV2FrameCodec.Frame.ClipboardSync(
                    LanV2FrameCodec.ClipboardPayload(
                        msgId = UUID.randomUUID().toString(),
                        text = clean,
                        tsMs = System.currentTimeMillis()
                    )
                )
            )
            true
        }.getOrDefault(false)
    }

    fun cancelActiveTransfer() {
        val conn = activeConn ?: return
        conn.sendCancelled.set(true)
        val sendTid = conn.activeSendTransferId
        val recvTid = conn.activeReceive?.transferId.orEmpty()
        thread(name = "liuxia-lan2-cancel", isDaemon = true) {
            if (sendTid.isNotEmpty()) {
                runCatching {
                    conn.sendFrame(
                        LanV2FrameCodec.Frame.TransferCancel(
                            LanV2FrameCodec.TransferErrorPayload(sendTid, "CANCELLED", "手机端已取消传输")
                        )
                    )
                }
            }
            if (recvTid.isNotEmpty()) {
                conn.abortReceive("手机端已取消接收")
                runCatching {
                    conn.sendFrame(
                        LanV2FrameCodec.Frame.TransferCancel(
                            LanV2FrameCodec.TransferErrorPayload(recvTid, "CANCELLED", "手机端已取消接收")
                        )
                    )
                }
            }
        }
    }

    fun disconnect(reason: String = "已断开电脑桌面端连接") {
        val prev = activeConn
        activeConn = null
        if (prev != null) {
            prev.close()
            listener.onPeerDisconnected(reason)
        }
    }

    fun shutdown() {
        stopListener()
        disconnect("已关闭 LAN v2 引擎")
    }

    // -------------------------------------------------------------------------
    // Inbound handshake & persistent session read loop
    // -------------------------------------------------------------------------

    private fun handleInboundSocket(ssl: SSLSocket) {
        try {
            tuneSocket(ssl)
            ssl.soTimeout = HANDSHAKE_TIMEOUT_MS
            ssl.startHandshake()
            val identity = identityStore.getOrCreateIdentity()
            val peerCertSha = extractPeerCertSha256(ssl)
            val input = BufferedInputStream(ssl.inputStream, 256 * 1024)
            val output = BufferedOutputStream(ssl.outputStream, 256 * 1024)

            val localNonce = ByteArray(32).also { SecureRandom().nextBytes(it) }
            LanV2FrameCodec.writeFrame(output, LanV2FrameCodec.Frame.Hello(buildHello(identity, localNonce)))

            val peerHelloFrame = LanV2FrameCodec.readFrameOrNull(input) ?: return
            val peerHello = (peerHelloFrame as? LanV2FrameCodec.Frame.Hello)?.payload ?: return
            val peerNonce = validateHello(peerHello)

            val trustCheck = identityStore.checkTrustOrReject(peerHello.deviceId, peerCertSha)
            if (trustCheck.isFailure) {
                runCatching {
                    ssl.soTimeout = 150
                    LanV2FrameCodec.readFrameOrNull(input)
                }
                runCatching {
                    LanV2FrameCodec.writeFrame(
                        output,
                        LanV2FrameCodec.Frame.PairAck(
                            LanV2FrameCodec.PairAckPayload(
                                paired = false,
                                error = trustCheck.exceptionOrNull()?.message ?: "设备证书指纹不匹配"
                            )
                        )
                    )
                }
                ssl.close()
                return
            }

            val trusted = trustCheck.getOrDefault(false)
            val sas6 = LanV2CryptoUtil.deriveSas6(identity.certSha256, peerCertSha, localNonce, peerNonce)
            val peerInfo = LanV2PeerSessionInfo(
                deviceId = peerHello.deviceId,
                name = peerHello.name,
                platform = peerHello.platform,
                certSha256 = peerCertSha,
                certFp16 = peerCertSha.substring(0, 16),
                sas6 = sas6,
                trusted = trusted
            )

            ssl.soTimeout = 0
            val conn = ActiveConnection(ssl, input, output, peerInfo)
            replaceActiveConnection(conn)
            if (trusted) {
                listener.onPeerConnected(peerInfo)
            }
            startReaderThread(conn)
        } catch (_: Throwable) {
            runCatching { ssl.close() }
        }
    }

    private fun replaceActiveConnection(next: ActiveConnection) {
        val old = activeConn
        activeConn = next
        if (old != null && old !== next) {
            old.close()
        }
    }

    private fun startReaderThread(conn: ActiveConnection) {
        thread(name = "liuxia-lan2-reader", isDaemon = true) {
            try {
                while (!conn.closed.get()) {
                    val frame = LanV2FrameCodec.readFrameOrNull(conn.input) ?: break
                    handleIncomingFrame(conn, frame)
                }
            } catch (_: Throwable) {
                // Handled in finally
            } finally {
                val wasCurrent = (activeConn === conn)
                conn.close()
                if (wasCurrent) {
                    activeConn = null
                    listener.onPeerDisconnected("电脑桌面端连接已断开")
                }
            }
        }
    }

    private fun handleIncomingFrame(conn: ActiveConnection, frame: LanV2FrameCodec.Frame) {
        when (frame) {
            is LanV2FrameCodec.Frame.Ping -> {
                conn.sendFrame(LanV2FrameCodec.Frame.Pong(frame.ts))
            }
            is LanV2FrameCodec.Frame.Pong -> Unit
            is LanV2FrameCodec.Frame.PairReq -> {
                val req = frame.payload
                if (req.sasConfirmed == true) {
                    conn.pendingInboundSas = true
                    listener.onSasConfirmRequired(
                        LanV2SasPrompt(
                            deviceId = conn.info.deviceId,
                            peerName = conn.info.name,
                            sas6 = conn.info.sas6,
                            isInbound = true
                        )
                    )
                } else {
                    conn.sendFrame(
                        LanV2FrameCodec.Frame.PairAck(
                            LanV2FrameCodec.PairAckPayload(
                                paired = false,
                                sas = conn.info.sas6,
                                error = "请在电脑端发起核验码配对或使用手机扫码连接电脑"
                            )
                        )
                    )
                }
            }
            is LanV2FrameCodec.Frame.PairAck -> {
                val keys = conn.pairAckWaiters.keys.toList()
                for (k in keys) {
                    conn.pairAckWaiters.remove(k)?.complete(frame.payload)
                }
            }
            is LanV2FrameCodec.Frame.ClipboardSync -> {
                if (conn.info.trusted) {
                    listener.onClipboardReceived(conn.info.name, frame.payload.text, frame.payload.tsMs)
                }
            }
            is LanV2FrameCodec.Frame.SpeedtestReq -> {
                if (!conn.info.trusted) return
                val targetMb = frame.mb.coerceIn(4, 128)
                thread(name = "liuxia-lan2-speedtest", isDaemon = true) {
                    val totalBytes = targetMb.toLong() * 1024L * 1024L
                    val chunk = ByteArray(LanV2FrameCodec.MAX_DATA_CHUNK_BYTES) { 0x5A }
                    var sent = 0L
                    while (sent < totalBytes && !conn.closed.get()) {
                        val take = minOf(chunk.size.toLong(), totalBytes - sent).toInt()
                        val slice = if (take == chunk.size) chunk else chunk.copyOf(take)
                        try {
                            conn.sendFrame(LanV2FrameCodec.Frame.SpeedtestData(slice))
                            sent += take
                        } catch (_: Throwable) {
                            break
                        }
                    }
                }
            }
            is LanV2FrameCodec.Frame.SpeedtestData -> Unit
            is LanV2FrameCodec.Frame.TransferOffer -> {
                if (!conn.info.trusted) {
                    conn.sendFrame(
                        LanV2FrameCodec.Frame.TransferReject(
                            LanV2FrameCodec.TransferErrorPayload(
                                frame.payload.transferId,
                                "UNTRUSTED",
                                "设备尚未完成信任配对"
                            )
                        )
                    )
                    return
                }
                conn.pendingInboundOffer = frame.payload
                listener.onIncomingOffer(frame.payload)
            }
            is LanV2FrameCodec.Frame.TransferAccept -> {
                conn.offerRespWaiters.remove(frame.payload.transferId)?.complete(Result.success(frame.payload))
            }
            is LanV2FrameCodec.Frame.TransferReject -> {
                val msg = frame.payload.message.ifBlank { "电脑端拒绝接收" }
                conn.offerRespWaiters.remove(frame.payload.transferId)
                    ?.complete(Result.failure(IllegalStateException(msg)))
            }
            is LanV2FrameCodec.Frame.TransferCancel -> {
                val tid = frame.payload.transferId
                if (tid.isBlank() || tid == conn.activeSendTransferId) {
                    conn.sendCancelled.set(true)
                }
                conn.offerRespWaiters.remove(tid)
                    ?.complete(Result.failure(IllegalStateException(frame.payload.message.ifBlank { "对方已取消传输" })))
                if (conn.activeReceive?.transferId == tid || tid.isBlank()) {
                    conn.abortReceive(frame.payload.message.ifBlank { "对方已取消发送" })
                }
            }
            is LanV2FrameCodec.Frame.FileData -> handleIncomingFileData(conn, frame)
            is LanV2FrameCodec.Frame.BlockHash -> handleIncomingBlockHash(conn, frame)
            is LanV2FrameCodec.Frame.FileEnd -> handleIncomingFileEnd(conn, frame.payload)
            is LanV2FrameCodec.Frame.FileAck -> {
                conn.fileAckWaiters.remove(frame.payload.fileId)?.complete(frame.payload)
            }
            is LanV2FrameCodec.Frame.Hello -> Unit
        }
    }

    private fun ensureReceiveFileOpen(conn: ActiveConnection, rx: ActiveReceiveTransfer, fileId: Int): ActiveReceiveFile? {
        rx.currentFile?.let { cur ->
            if (cur.fileId == fileId) return cur
            failIncomingFile(conn, rx, fileId, cur.relPath, "收到乱序文件帧")
            return null
        }
        val entry = rx.pendingEntries.remove(fileId)
        if (entry == null) {
            failIncomingFile(conn, rx, fileId, "", "收到未授权或重复的文件 ID：$fileId")
            return null
        }
        val baseName = entry.relPath.substringAfterLast('/').ifBlank { "file_$fileId" }
        val (rawOut, locationRef) = openReceiveSink(baseName, entry.size)
        if (rawOut == null) {
            failIncomingFile(conn, rx, fileId, entry.relPath, "无法在目标保存目录创建文件：$baseName")
            return null
        }
        val opened = ActiveReceiveFile(
            fileId = fileId,
            relPath = baseName,
            expectedSize = entry.size,
            locationRef = locationRef,
            out = BufferedOutputStream(rawOut, 256 * 1024)
        )
        rx.currentFile = opened
        return opened
    }

    private fun handleIncomingFileData(conn: ActiveConnection, frame: LanV2FrameCodec.Frame.FileData) {
        val rx = conn.activeReceive ?: return
        val cur = ensureReceiveFileOpen(conn, rx, frame.fileId) ?: return
        if (frame.offset != cur.bytesWritten) {
            failIncomingFile(conn, rx, frame.fileId, cur.relPath, "分片偏移不连续（期望 ${cur.bytesWritten}，实际 ${frame.offset}）")
            return
        }
        if (cur.bytesWritten + frame.data.size > cur.expectedSize) {
            failIncomingFile(conn, rx, frame.fileId, cur.relPath, "接收字节超出声明文件大小")
            return
        }
        runCatching {
            cur.out.write(frame.data)
            cur.blockDigest.update(frame.data)
            cur.wholeDigest.update(frame.data)
            cur.bytesWritten += frame.data.size
            cur.blockBytes += frame.data.size
            rx.bytesDone += frame.data.size

            val now = System.currentTimeMillis()
            if (now - rx.lastProgressMs >= PROGRESS_INTERVAL_MS || rx.bytesDone >= rx.totalBytes) {
                rx.lastProgressMs = now
                val elapsed = maxOf(50L, now - rx.startedAtMs)
                val bps = (rx.bytesDone * 1000L) / elapsed
                listener.onTransferProgress(
                    transferId = rx.transferId,
                    label = "正在千兆接收 ${cur.relPath}",
                    bytesDone = rx.bytesDone,
                    totalBytes = rx.totalBytes,
                    speedBps = bps,
                    isSend = false
                )
            }
        }.onFailure { err ->
            failIncomingFile(conn, rx, frame.fileId, cur.relPath, err.message ?: "写入本地文件失败")
        }
    }

    private fun handleIncomingBlockHash(conn: ActiveConnection, frame: LanV2FrameCodec.Frame.BlockHash) {
        val rx = conn.activeReceive ?: return
        val cur = ensureReceiveFileOpen(conn, rx, frame.fileId) ?: return
        val expectedIndex = cur.blockHashes.size
        if (frame.blockIndex != expectedIndex || cur.blockBytes != rx.blockSize) {
            failIncomingFile(conn, rx, frame.fileId, cur.relPath, "校验块序号或长度不匹配")
            return
        }
        val actual = cur.blockDigest.digest()
        if (!LanV2CryptoUtil.constantTimeEquals(actual, frame.sha256)) {
            failIncomingFile(conn, rx, frame.fileId, cur.relPath, "64 MB 校验块哈希不匹配，已终止保存")
            return
        }
        cur.blockHashes.add(actual)
        cur.blockDigest = MessageDigest.getInstance("SHA-256")
        cur.blockBytes = 0L
    }

    private fun handleIncomingFileEnd(conn: ActiveConnection, end: LanV2FrameCodec.FileEndPayload) {
        val rx = conn.activeReceive ?: return
        val cur = ensureReceiveFileOpen(conn, rx, end.fileId) ?: return
        rx.currentFile = null

        if (cur.bytesWritten != cur.expectedSize) {
            runCatching { cur.out.close() }
            finalizeReceiveSink(cur.locationRef, false)
            failIncomingFile(conn, rx, end.fileId, cur.relPath, "文件大小不完整（收到 ${cur.bytesWritten}/${cur.expectedSize}）")
            return
        }

        if (cur.blockBytes > 0L || cur.blockHashes.isEmpty()) {
            cur.blockHashes.add(cur.blockDigest.digest())
        }
        val actualMerkle = LanV2FrameCodec.computeMerkleRoot(cur.blockHashes)
        val actualWhole = LanV2CryptoUtil.bytesToHex(cur.wholeDigest.digest())

        val merkleOk = actualMerkle.equals(end.merkleRootSha256.trim(), ignoreCase = true)
        val wholeOk = end.wholeSha256.isNullOrBlank() || actualWhole.equals(end.wholeSha256.trim(), ignoreCase = true)
        if (!merkleOk || !wholeOk) {
            runCatching { cur.out.close() }
            finalizeReceiveSink(cur.locationRef, false)
            failIncomingFile(conn, rx, end.fileId, cur.relPath, "文件完整性 SHA-256 校验未通过，已自动丢弃")
            return
        }

        runCatching {
            cur.out.flush()
            cur.out.close()
            finalizeReceiveSink(cur.locationRef, true)
        }.onFailure { err ->
            finalizeReceiveSink(cur.locationRef, false)
            failIncomingFile(conn, rx, end.fileId, cur.relPath, err.message ?: "落盘提交失败")
            return
        }

        runCatching {
            conn.sendFrame(
                LanV2FrameCodec.Frame.FileAck(
                    LanV2FrameCodec.FileAckPayload(
                        fileId = end.fileId,
                        verified = true,
                        savedRelPath = cur.relPath,
                        error = null
                    )
                )
            )
        }
        listener.onFileReceived(
            transferId = rx.transferId,
            fileId = end.fileId,
            fileName = cur.relPath,
            sizeBytes = cur.bytesWritten,
            verified = true,
            locationRef = cur.locationRef
        )

        if (rx.pendingEntries.isEmpty()) {
            conn.activeReceive = null
            listener.onTransferCompleted(rx.transferId, isSend = false, summary = rx.rootName)
        }
    }

    private fun failIncomingFile(
        conn: ActiveConnection,
        rx: ActiveReceiveTransfer,
        fileId: Int,
        relPath: String,
        reason: String
    ) {
        runCatching {
            conn.sendFrame(
                LanV2FrameCodec.Frame.FileAck(
                    LanV2FrameCodec.FileAckPayload(
                        fileId = fileId,
                        verified = false,
                        savedRelPath = relPath,
                        error = reason
                    )
                )
            )
            conn.sendFrame(
                LanV2FrameCodec.Frame.TransferCancel(
                    LanV2FrameCodec.TransferErrorPayload(rx.transferId, "HASH_MISMATCH", reason)
                )
            )
        }
        conn.abortReceive(reason)
    }

    private fun connectFastestTcp(ips: List<String>, port: Int): Socket {
        var lastError: Throwable? = null
        val uniqueIps = ips.distinct()
        if (uniqueIps.size == 1) {
            val s = Socket()
            s.connect(InetSocketAddress(uniqueIps[0], port), CONNECT_TIMEOUT_MS)
            return s
        }
        // Race candidate LAN IPs in parallel (Happy Eyeballs) so dual-NIC PCs connect on first working IP
        val winner = java.util.concurrent.atomic.AtomicReference<Socket?>(null)
        val doneLatch = java.util.concurrent.CountDownLatch(1)
        val remaining = java.util.concurrent.atomic.AtomicInteger(uniqueIps.size)
        for (ip in uniqueIps) {
            thread(name = "liuxia-lan2-dial", isDaemon = true) {
                val s = Socket()
                try {
                    s.connect(InetSocketAddress(ip, port), CONNECT_TIMEOUT_MS)
                    if (winner.compareAndSet(null, s)) {
                        doneLatch.countDown()
                    } else {
                        runCatching { s.close() }
                    }
                } catch (t: Throwable) {
                    lastError = t
                    runCatching { s.close() }
                } finally {
                    if (remaining.decrementAndGet() == 0) {
                        doneLatch.countDown()
                    }
                }
            }
        }
        doneLatch.await(CONNECT_TIMEOUT_MS + 300L, java.util.concurrent.TimeUnit.MILLISECONDS)
        winner.get()?.let { return it }
        throw IllegalStateException("无法连接电脑局域网地址（${uniqueIps.joinToString("/")} :$port），请确认同网并放行电脑防火墙：${lastError?.message ?: "连接超时"}")
    }

    private fun tuneSocket(socket: Socket) {
        runCatching { socket.tcpNoDelay = true }
        runCatching { socket.sendBufferSize = SOCKET_BUF_BYTES }
        runCatching { socket.receiveBufferSize = SOCKET_BUF_BYTES }
    }

    private fun extractPeerCertSha256(ssl: SSLSocket): String {
        val certs = ssl.session.peerCertificates
        val leaf = certs.firstOrNull() as? X509Certificate
            ?: error("对端未提供 X.509 mTLS 设备证书")
        return LanV2CryptoUtil.sha256Hex(leaf.encoded)
    }

    private fun buildHello(identity: LanV2Identity, nonce: ByteArray): LanV2FrameCodec.HelloPayload =
        LanV2FrameCodec.HelloPayload(
            v = LanV2FrameCodec.PROTOCOL_VERSION,
            deviceId = identity.deviceId,
            name = deviceNameProvider().ifBlank { "安卓设备" },
            platform = "android",
            helloNonceHex = LanV2CryptoUtil.bytesToHex(nonce),
            caps = listOf("folder", "resume64m", "clipboard", "tls13")
        )

    private fun validateHello(hello: LanV2FrameCodec.HelloPayload): ByteArray {
        require(hello.v == LanV2FrameCodec.PROTOCOL_VERSION) { "不支持的 LAN v2 协议版本：${hello.v}" }
        require(hello.deviceId.isNotBlank()) { "对端 deviceId 为空" }
        val nonce = LanV2CryptoUtil.hexToBytes(hello.helloNonceHex)
        require(nonce.size == 32) { "对端握手随机数长度非法" }
        return nonce
    }
}
