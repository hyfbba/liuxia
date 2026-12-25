package com.liuxia.feature.transfer.engine

import android.app.PendingIntent
import android.app.RecoverableSecurityException
import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.provider.OpenableColumns
import androidx.documentfile.provider.DocumentFile
import com.liuxia.core.common.CacheGovernance
import com.liuxia.core.common.CrashLogStore
import com.liuxia.core.common.LocalMediaSaver
import com.liuxia.core.common.SafeFileNames
import com.liuxia.core.network.EndpointStore
import com.liuxia.core.network.SignalListener
import com.liuxia.core.network.SignalWsClient
import com.liuxia.feature.transfer.picker.PickerCategory
import com.liuxia.feature.transfer.picker.SelectableDeviceItem
import com.liuxia.feature.transfer.protocol.OfferFileItem
import com.liuxia.feature.transfer.protocol.SafeFileNameResolver
import com.liuxia.feature.transfer.protocol.TransferChannelState
import com.liuxia.feature.transfer.protocol.TransferFrameCodec
import com.liuxia.feature.transfer.protocol.TransferProtocol
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

enum class AndroidChannelMode(val label: String) {
    IDLE("等待设备配对连接"),
    CONNECTING("正在协商局域网点对点直连..."),
    LAN_WEBRTC("局域网加密直连 · 0 字节服务器流量"),
    LAN_FAILED("未打通局域网直连 · 已拦截服务器流量"),
    RELAY_ZERO_DISK("已手动开启跨网加密转发（0 落盘）")
}

data class PeerItem(val peerId: String, val name: String, val deviceType: String)
data class PairRequestBanner(val fromPeerId: String, val fromName: String)
data class TransferRecord(
    val id: String,
    val name: String,
    val sizeBytes: Long,
    val direction: String,
    val verified: Boolean,
    val savedLocation: String,
    val localFilePath: String? = null,
    val documentUri: String? = null
)

data class TransferUiState(
    val myPairCode: String = "",
    val peers: List<PeerItem> = emptyList(),
    val incomingPairRequest: PairRequestBanner? = null,
    val channelMode: AndroidChannelMode = AndroidChannelMode.IDLE,
    val remotePeerName: String = "",
    val pendingIncomingOffer: TransferProtocol.Control.FileOffer? = null,
    val activeProgress: Float = 0f,
    val activeLabel: String = "",
    val activeSpeedBps: Long = 0L,
    val serverRelayBytes: Long = 0L,
    val strictLanOnly: Boolean = true,
    val receivedTextMessages: List<Pair<String, String>> = emptyList(),
    val records: List<TransferRecord> = emptyList(),
    val offlineLanUrl: String? = null,
    val offlineSharedCount: Int = 0,
    val offlineSharedName: String? = null,
    val pendingMediaDeleteIntent: PendingIntent? = null,
    val statusMessage: String? = null,
    val saveLocationLabel: String = "下载目录 / 流匣",
    val autoCleanTemp: Boolean = true,
    val deleteSourceAfterSend: Boolean = false
)

class TransferCoordinator(
    private val context: Context,
    private val endpointStore: EndpointStore,
    private val cacheGovernance: CacheGovernance
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val signalClient = SignalWsClient()
    private val channelState = TransferChannelState()
    private val recordSeq = AtomicLong(0L)
    private val signalingStarted = AtomicBoolean(false)
    private val offlineServer: OfflineLanHttpServer = OfflineLanHttpServer(
        uploadSinkFactory = { fileName, _ ->
            val safe = SafeFileNameResolver.resolveUnique(fileName, existingTargetNames())
            openTargetOutputStream(safe, LocalMediaSaver.inferMimeType(safe))
        },
        onUploadCompleted = { fileName, sizeBytes, ref ->
            finalizePendingMediaStoreUri(ref, commit = true)
            _uiState.update { s ->
                s.copy(
                    statusMessage = "纯内网直连已接收：$fileName（${SafeFileNames.formatBytes(sizeBytes)} · 0 服务器流量）",
                    records = listOf(
                        TransferRecord(
                            id = "lan_${recordSeq.incrementAndGet()}",
                            name = fileName,
                            sizeBytes = sizeBytes,
                            direction = "纯内网接收",
                            verified = true,
                            savedLocation = s.saveLocationLabel,
                            localFilePath = ref.takeIf { it.startsWith("/") },
                            documentUri = ref.takeIf { it.startsWith("content://") }
                        )
                    ) + s.records
                )
            }
        },
        onUploadFailed = { ref ->
            if (ref.startsWith("content://")) {
                if (!finalizePendingMediaStoreUri(ref, commit = false)) {
                    deleteContentUri(ref)
                }
            } else if (ref.startsWith("/")) {
                runCatching { File(ref).delete() }
            }
        }
    )

    private var webRtcEngine: WebRtcDataChannelEngine? = null
    private var relayEngine: ZeroDiskRelayEngine? = null
    private var relayCrypto: RelayE2eeCrypto? = null
    @Volatile
    private var relayWsOpen: Boolean = false
    private var pendingRemoteJwk: Pair<String, JSONObject>? = null
    private var pendingRemoteOffer: Pair<String, JSONObject>? = null
    private val pendingRemoteIce = mutableListOf<Pair<String, JSONObject>>()
    private val pendingIceLock = Any()
    private var iceTimeoutJob: Job? = null
    private var activeSendJob: Job? = null
    @Volatile
    private var rxFrameChannel: Channel<ByteArray>? = null
    private var rxWriterJob: Job? = null
    @Volatile
    private var welcomeSignal: CompletableDeferred<Unit> = CompletableDeferred()

    private var activeOrigin: String = runCatching { endpointStore.trustBoundary.resolveTransferOrigin() }.getOrDefault("")
    private var currentSessionId: String = ""
    private var currentRelayToken: String = ""
    private var remotePeerId: String = ""
    private val pendingSendItems = ConcurrentHashMap<String, List<SelectableDeviceItem>>()
    private val pendingDeleteAfterAck = ConcurrentHashMap<String, Uri>()
    private val pendingDeleteIntents = ArrayDeque<PendingIntent>()
    private val deleteQueueLock = Any()

    private var rxTransferId: String = ""
    private var rxTransferHash: Int = 0
    private val rxStreams = ConcurrentHashMap<Int, OutputStream>()
    private val rxDigests = ConcurrentHashMap<Int, MessageDigest>()
    private val rxMeta = ConcurrentHashMap<Int, Pair<String, String>>()
    private val rxBytes = ConcurrentHashMap<Int, Long>()
    private val rxExpectedBytes = ConcurrentHashMap<Int, Long>()
    private val rxStartMs = ConcurrentHashMap<Int, Long>()
    private val rxPendingChunks = ConcurrentHashMap<Int, MutableMap<Int, ByteArray>>()
    private val rxNextChunkIndex = ConcurrentHashMap<Int, Int>()
    private val rxDeferredDone = ConcurrentHashMap<Int, Pair<String, Int>>()
    private val rxWriteLock = Any()
    private val pendingMediaStoreUris = ConcurrentHashMap.newKeySet<String>()
    @Volatile
    private var lastRxUiUpdateMs: Long = 0L

    private val _uiState = MutableStateFlow(
        TransferUiState(
            saveLocationLabel = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) "系统下载 / 流匣（公共目录）" else "下载目录 / 流匣（应用默认）",
            autoCleanTemp = endpointStore.isAutoCleanTempEnabled(),
            deleteSourceAfterSend = endpointStore.isDeleteSourceAfterSendEnabled(),
            strictLanOnly = endpointStore.isStrictLanOnlyEnabled()
        )
    )
    val uiState: StateFlow<TransferUiState> = _uiState.asStateFlow()

    init {
        scope.launch {
            val label = resolveSaveLocationLabel()
            _uiState.update { it.copy(saveLocationLabel = label) }
        }
    }

    fun resolveDeviceName(): String {
        val custom = endpointStore.getCustomDeviceName()
        if (custom.isNotBlank()) return custom
        return "${Build.BRAND} ${Build.MODEL}".trim().ifBlank { "安卓设备" }
    }

    fun connectSignalingIfNeeded() {
        if (signalingStarted.compareAndSet(false, true)) {
            connectSignaling()
        }
    }

    fun connectSignaling(sessionOriginOverride: String? = null) {
        signalingStarted.set(true)
        val freshWelcome = CompletableDeferred<Unit>()
        welcomeSignal = freshWelcome
        activeOrigin = runCatching {
            endpointStore.trustBoundary.resolveTransferOrigin(sessionOriginOverride)
        }.getOrElse {
            freshWelcome.completeExceptionally(it)
            _uiState.update { s -> s.copy(statusMessage = it.message ?: "服务器地址无效") }
            return
        }
        val devName = resolveDeviceName()
        signalClient.connect(
            origin = activeOrigin,
            deviceName = devName,
            clientId = endpointStore.getDeviceHash(),
            listener = object : SignalListener {
                override fun onMessage(json: JSONObject) = handleSignalMessage(json)
                override fun onClosed(reason: String) {
                    freshWelcome.completeExceptionally(IllegalStateException("信令已关闭"))
                    _uiState.update {
                        it.copy(
                            myPairCode = "",
                            peers = emptyList(),
                            incomingPairRequest = null,
                            statusMessage = "信令连接已断开，可点击刷新重连或使用纯内网直连"
                        )
                    }
                }
                override fun onFailure(message: String) {
                    freshWelcome.completeExceptionally(IllegalStateException(message))
                    CrashLogStore.logEvent(context, "transfer", "WARN", "信令连接失败：$message")
                    _uiState.update {
                        it.copy(
                            myPairCode = "",
                            peers = emptyList(),
                            incomingPairRequest = null,
                            statusMessage = "信令未连接：$message（推荐直接用下方「纯内网双向直连」）"
                        )
                    }
                }
            }
        )
    }

    fun setStrictLanOnly(enabled: Boolean) {
        endpointStore.setStrictLanOnlyEnabled(enabled)
        _uiState.update { it.copy(strictLanOnly = enabled) }
    }

    fun enableCrossNetworkRelayForSession() {
        if (currentSessionId.isEmpty() || currentRelayToken.isEmpty()) {
            _uiState.update { it.copy(statusMessage = "当前没有待恢复的配对会话，请先重新配对") }
            return
        }
        scope.launch { activateRelayFallback(notifyPeer = true) }
    }

    fun handleScannedQr(rawPayload: String) {
        val parsed = endpointStore.trustBoundary.parseTransferQr(rawPayload)
        parsed.onFailure { err ->
            _uiState.update { it.copy(statusMessage = err.message ?: "无效的配对二维码") }
        }.onSuccess { target ->
            connectSignaling(sessionOriginOverride = target.origin)
            val signal = welcomeSignal
            scope.launch {
                val ready = runCatching { withTimeoutOrNull(5_000L) { signal.await() } }.getOrNull()
                if (ready != null) {
                    requestPairByCode(target.pairCode)
                } else {
                    _uiState.update { it.copy(statusMessage = "连接信令失败或超时，请检查网络或使用纯内网直连") }
                }
            }
        }
    }

    fun requestPairByCode(code: String) {
        val clean = code.filter { it.isDigit() }.take(6)
        if (clean.length != 6) {
            _uiState.update { it.copy(statusMessage = "请输入完整的 6 位配对码") }
            return
        }
        val sent = signalClient.send(JSONObject().apply {
            put("type", "PAIR_REQUEST")
            put("pairCode", clean)
        })
        if (!sent) {
            _uiState.update { it.copy(statusMessage = "信令未连接，请先点击刷新重连") }
        }
    }

    fun requestPairByPeer(peerId: String) {
        val sent = signalClient.send(JSONObject().apply {
            put("type", "PAIR_REQUEST")
            put("targetPeer", peerId)
        })
        if (!sent) {
            _uiState.update { it.copy(statusMessage = "信令未连接，请先点击刷新重连") }
        }
    }

    fun acceptPairRequest() {
        val req = _uiState.value.incomingPairRequest ?: return
        val sent = signalClient.send(JSONObject().apply {
            put("type", "PAIR_ACCEPT")
            put("targetPeer", req.fromPeerId)
        })
        _uiState.update {
            it.copy(
                incomingPairRequest = null,
                statusMessage = if (sent) it.statusMessage else "信令已断开，无法确认配对"
            )
        }
    }

    fun rejectPairRequest() {
        val req = _uiState.value.incomingPairRequest ?: return
        signalClient.send(JSONObject().apply {
            put("type", "PAIR_REJECT")
            put("targetPeer", req.fromPeerId)
        })
        _uiState.update { it.copy(incomingPairRequest = null) }
    }

    fun updateSaveTreeUri(uri: Uri?) {
        endpointStore.setSaveTreeUri(uri?.toString())
        scope.launch {
            val label = resolveSaveLocationLabel()
            _uiState.update { it.copy(saveLocationLabel = label) }
        }
    }

    fun setAutoCleanTemp(enabled: Boolean) {
        endpointStore.setAutoCleanTempEnabled(enabled)
        _uiState.update { it.copy(autoCleanTemp = enabled) }
    }

    fun setDeleteSourceAfterSend(enabled: Boolean) {
        endpointStore.setDeleteSourceAfterSendEnabled(enabled)
        _uiState.update { it.copy(deleteSourceAfterSend = enabled) }
    }

    fun sendExternalUris(uris: List<Uri>) {
        if (uris.isEmpty()) return
        scope.launch {
            val items = uris.mapIndexed { idx, uri ->
                val (name, size) = queryDisplayNameAndSize(uri)
                SelectableDeviceItem(
                    id = "EXT_${recordSeq.incrementAndGet()}_$idx",
                    name = name,
                    sizeBytes = size,
                    mimeType = runCatching { context.contentResolver.getType(uri) }.getOrNull() ?: "application/octet-stream",
                    category = PickerCategory.DOCUMENTS,
                    uri = uri
                )
            }
            sendSelectableItems(items)
        }
    }

    fun sendSelectableItems(items: List<SelectableDeviceItem>): Boolean {
        if (items.isEmpty()) return false
        val mode = _uiState.value.channelMode
        if (mode != AndroidChannelMode.LAN_WEBRTC && mode != AndroidChannelMode.RELAY_ZERO_DISK) {
            if (_uiState.value.offlineLanUrl != null) {
                items.forEach { item ->
                    item.uri?.let { shareUriOverOfflineLan(it) }
                    item.filePath?.let { path ->
                        val f = File(path)
                        if (f.exists()) {
                            offlineServer.addSharedFile(f)
                            _uiState.update {
                                it.copy(
                                    offlineSharedCount = offlineServer.listSharedFiles().size,
                                    offlineSharedName = f.name,
                                    statusMessage = "已添加到纯内网下载列表（${offlineServer.listSharedFiles().size} 个文件）"
                                )
                            }
                        }
                    }
                }
                return true
            }
            _uiState.update { it.copy(statusMessage = "请先配对电脑网页，或开启「纯内网双向直连」后再发送文件") }
            return false
        }
        val transferId = "tx_${System.currentTimeMillis()}_${recordSeq.incrementAndGet()}"
        pendingSendItems[transferId] = items
        channelState.registerPendingOffer(transferId)

        val offerItems = items.mapIndexed { idx, item ->
            OfferFileItem(
                fileId = idx + 1,
                name = SafeFileNameResolver.sanitize(item.name),
                size = item.sizeBytes,
                mime = item.mimeType,
                category = item.category.name.lowercase()
            )
        }
        val offerJson = TransferProtocol.encodeFileOffer(
            transferId = transferId,
            senderName = resolveDeviceName(),
            items = offerItems,
            totalSize = offerItems.sumOf { it.size }
        )
        if (!sendControlText(offerJson)) {
            pendingSendItems.remove(transferId)
            channelState.clearOffer(transferId)
            _uiState.update { it.copy(statusMessage = "连接通道已断开，请重新配对后再发送") }
            return false
        }
        _uiState.update { it.copy(statusMessage = "已发送传输请求，等待对方确认保存...") }
        return true
    }

    fun acceptIncomingOffer() {
        val offer = _uiState.value.pendingIncomingOffer ?: return
        _uiState.update { it.copy(pendingIncomingOffer = null, activeLabel = "正在准备接收 ${offer.items.size} 个文件...") }

        scope.launch {
            closeAllRxStreams()
            val acceptedIds = mutableListOf<Int>()
            synchronized(rxWriteLock) {
                rxTransferId = offer.transferId
                rxTransferHash = TransferFrameCodec.hashTransferId(offer.transferId)
                lastRxUiUpdateMs = 0L

                val existing = existingTargetNames().toMutableSet()
                offer.items.forEach { item ->
                    val safeName = SafeFileNameResolver.resolveUnique(item.name, existing)
                    existing.add(safeName)
                    val (os, locationRef) = openTargetOutputStream(safeName, item.mime)
                    if (os != null) {
                        rxStreams[item.fileId] = os
                        rxDigests[item.fileId] = MessageDigest.getInstance("SHA-256")
                        rxMeta[item.fileId] = safeName to locationRef
                        rxBytes[item.fileId] = 0L
                        rxExpectedBytes[item.fileId] = item.size.coerceAtLeast(1L)
                        rxStartMs[item.fileId] = System.currentTimeMillis()
                        rxPendingChunks[item.fileId] = HashMap()
                        rxNextChunkIndex[item.fileId] = 0
                        acceptedIds.add(item.fileId)
                    }
                }
            }

            if (acceptedIds.isEmpty()) {
                _uiState.update {
                    it.copy(
                        activeLabel = "",
                        statusMessage = "无法在当前保存目录创建文件，请检查存储空间或重置默认保存目录"
                    )
                }
                sendControlText(TransferProtocol.encodeFileReject(offer.transferId, "目标保存目录不可写入"))
                return@launch
            }

            TransferForegroundService.update(context, "流匣正在接收文件", 5)
            // Dedicated async I/O channel decouples flash writes + SHA-256 from libwebrtc's native network thread
            val ch = Channel<ByteArray>(capacity = 128)
            rxFrameChannel = ch
            rxWriterJob = scope.launch(Dispatchers.IO) {
                for (raw in ch) {
                    if (!isActive) break
                    processBinaryFrame(raw)
                }
            }
            sendControlText(TransferProtocol.encodeFileAccept(offer.transferId, acceptedIds))
        }
    }

    fun rejectIncomingOffer() {
        val offer = _uiState.value.pendingIncomingOffer ?: return
        _uiState.update { it.copy(pendingIncomingOffer = null) }
        sendControlText(TransferProtocol.encodeFileReject(offer.transferId, "手机端已拒绝接收"))
    }

    fun sendTextMessage(text: String): Boolean {
        val clean = text.trim()
        if (clean.isEmpty()) return false
        val json = TransferProtocol.encodeTextMessage("txt_${System.currentTimeMillis()}", clean, System.currentTimeMillis())
        return if (sendControlText(json)) {
            _uiState.update { it.copy(receivedTextMessages = listOf("我发出" to clean) + it.receivedTextMessages) }
            true
        } else {
            _uiState.update { it.copy(statusMessage = "消息发送失败：通道已断开，请重新配对") }
            false
        }
    }

    fun toggleOfflineLanServer(sampleFile: File? = null) {
        scope.launch {
            if (_uiState.value.offlineLanUrl != null) {
                offlineServer.stop()
                _uiState.update {
                    it.copy(
                        offlineLanUrl = null,
                        offlineSharedName = null,
                        offlineSharedCount = 0,
                        statusMessage = "已关闭纯内网双向直连服务"
                    )
                }
            } else {
                val url = runCatching { offlineServer.start(sampleFile) }.getOrNull()
                if (url == null) {
                    _uiState.update { it.copy(statusMessage = "开启纯内网服务失败，请检查 Wi-Fi 状态后重试") }
                } else {
                    _uiState.update {
                        it.copy(
                            offlineLanUrl = url,
                            offlineSharedName = sampleFile?.name,
                            offlineSharedCount = offlineServer.listSharedFiles().size,
                            statusMessage = "纯内网双向直连已开启（0 服务器流量）：电脑浏览器打开地址即可双向传文件"
                        )
                    }
                }
            }
        }
    }

    fun shareUriOverOfflineLan(uri: Uri) {
        scope.launch {
            val (name, _) = queryDisplayNameAndSize(uri)
            val safeName = SafeFileNameResolver.sanitize(name)
            cacheGovernance.transferCacheDir.mkdirs()
            val tempFile = File(cacheGovernance.transferCacheDir, "offline_$safeName")
            val copied = runCatching {
                context.contentResolver.openInputStream(uri)?.use { input ->
                    tempFile.outputStream().buffered().use { output -> input.copyTo(output, 64 * 1024) }
                } ?: error("无法读取选中文件")
                tempFile
            }.getOrNull()
            if (copied == null) {
                _uiState.update { it.copy(statusMessage = "无法读取要离线分享的文件") }
                return@launch
            }
            if (_uiState.value.offlineLanUrl != null) {
                offlineServer.addSharedFile(copied)
                val count = offlineServer.listSharedFiles().size
                _uiState.update {
                    it.copy(
                        offlineSharedName = safeName,
                        offlineSharedCount = count,
                        statusMessage = "已加入纯内网下载列表（共 $count 个文件）：$safeName"
                    )
                }
            } else {
                val url = runCatching { offlineServer.start(copied) }.getOrNull()
                if (url == null) {
                    _uiState.update { it.copy(statusMessage = "开启纯内网服务失败，请检查 Wi-Fi 后重试") }
                } else {
                    _uiState.update {
                        it.copy(
                            offlineLanUrl = url,
                            offlineSharedName = safeName,
                            offlineSharedCount = 1,
                            statusMessage = "已开启纯内网双向直连并挂载：$safeName"
                        )
                    }
                }
            }
        }
    }

    fun consumePendingMediaDeleteIntent() {
        val next = synchronized(deleteQueueLock) { pendingDeleteIntents.removeFirstOrNull() }
        _uiState.update { it.copy(pendingMediaDeleteIntent = next) }
    }

    fun removeRecord(record: TransferRecord, deleteLocalFile: Boolean) {
        _uiState.update { s -> s.copy(records = s.records.filterNot { it.id == record.id }) }
        if (deleteLocalFile) {
            scope.launch {
                record.localFilePath?.let { runCatching { File(it).delete() } }
                record.documentUri?.let { uriStr -> deleteContentUri(uriStr) }
            }
        }
    }

    fun disconnectSession() {
        scope.launch {
            disconnectSessionInternal(stopOfflineLan = true, statusHint = null)
        }
    }

    private fun disconnectSessionInternal(stopOfflineLan: Boolean, statusHint: String?) {
        iceTimeoutJob?.cancel()
        activeSendJob?.cancel()
        activeSendJob = null
        val rtc = webRtcEngine
        val relay = relayEngine
        webRtcEngine = null
        relayEngine = null
        relayCrypto = null
        relayWsOpen = false
        pendingRemoteJwk = null
        pendingRemoteOffer = null
        synchronized(pendingIceLock) { pendingRemoteIce.clear() }
        currentSessionId = ""
        currentRelayToken = ""
        rtc?.close()
        relay?.close()
        if (stopOfflineLan) {
            offlineServer.stop()
        }
        closeAllRxStreams()
        pendingSendItems.clear()
        pendingDeleteAfterAck.clear()
        TransferForegroundService.stop(context)
        if (endpointStore.isAutoCleanTempEnabled()) {
            cleanTransferOwnedTempFiles(keepOfflineShares = !stopOfflineLan)
        }
        _uiState.update {
            it.copy(
                channelMode = AndroidChannelMode.IDLE,
                remotePeerName = "",
                offlineLanUrl = if (stopOfflineLan) null else it.offlineLanUrl,
                offlineSharedName = if (stopOfflineLan) null else it.offlineSharedName,
                offlineSharedCount = if (stopOfflineLan) 0 else it.offlineSharedCount,
                activeProgress = 0f,
                activeLabel = "",
                activeSpeedBps = 0L,
                serverRelayBytes = 0L,
                statusMessage = statusHint ?: it.statusMessage
            )
        }
    }

    fun close() {
        signalClient.disconnect()
        CoroutineScope(Dispatchers.IO).launch {
            disconnectSessionInternal(stopOfflineLan = true, statusHint = null)
        }
        scope.cancel()
    }

    /**
     * Deletes only completed transfer-owned temp files in `transferCacheDir`,
     * never touching `processingTempDir` (DocScan/Media/Vault active outputs),
     * active `offline_*` LAN shares, or in-progress `liuxia-update-*` APKs.
     */
    private fun cleanTransferOwnedTempFiles(keepOfflineShares: Boolean) {
        val activeOffline = if (keepOfflineShares) {
            offlineServer.listSharedFiles().map { it.absolutePath }.toSet()
        } else {
            emptySet()
        }
        runCatching {
            cacheGovernance.transferCacheDir.listFiles()?.forEach { f ->
                if (f.name.startsWith("liuxia-update-")) return@forEach
                if (f.absolutePath in activeOffline) return@forEach
                f.deleteRecursively()
            }
        }
    }

    private fun handleSignalMessage(msg: JSONObject) {
        val msgSid = msg.optString("sessionId", "")
        when (msg.optString("type")) {
            "WELCOME" -> {
                _uiState.update { it.copy(myPairCode = msg.optString("pairCode", "")) }
                welcomeSignal.complete(Unit)
            }
            "PAIR_CODE_UPDATED" -> {
                _uiState.update { it.copy(myPairCode = msg.optString("pairCode", "")) }
            }
            "PEERS" -> {
                val arr = msg.optJSONArray("peers")
                val list = buildList {
                    if (arr != null) {
                        for (i in 0 until arr.length()) {
                            val o = arr.getJSONObject(i)
                            add(PeerItem(o.getString("peerId"), o.optString("name", "在线设备"), o.optString("deviceType", "desktop")))
                        }
                    }
                }
                _uiState.update { it.copy(peers = list) }
            }
            "PAIR_REQUEST" -> {
                _uiState.update {
                    it.copy(
                        incomingPairRequest = PairRequestBanner(
                            fromPeerId = msg.getString("fromPeerId"),
                            fromName = msg.optString("fromName", "电脑网页端")
                        )
                    )
                }
            }
            "PAIR_ESTABLISHED" -> {
                val sid = msg.getString("sessionId")
                currentSessionId = sid
                currentRelayToken = msg.getString("relayToken")
                remotePeerId = msg.getString("targetPeer")
                val remoteName = msg.optString("fromName", "电脑网页端")
                val initiator = msg.optBoolean("initiator", false)
                startSession(sid, remoteName, initiator)
            }
            "SDP_OFFER" -> msg.optJSONObject("payload")?.let { offer ->
                val rtc = webRtcEngine
                if (rtc != null && currentSessionId == msgSid) {
                    rtc.onRemoteOffer(offer)
                } else {
                    pendingRemoteOffer = msgSid to offer
                }
            }
            "SDP_ANSWER" -> msg.optJSONObject("payload")?.let { webRtcEngine?.onRemoteAnswer(it) }
            "ICE_CANDIDATE" -> msg.optJSONObject("payload")?.let { cand ->
                val rtc = webRtcEngine
                if (rtc != null && currentSessionId == msgSid) {
                    rtc.onRemoteIce(cand)
                } else {
                    synchronized(pendingIceLock) {
                        if (pendingRemoteIce.size < 64) {
                            pendingRemoteIce.add(msgSid to cand)
                        }
                    }
                }
            }
            "ECDH_PUBKEY" -> msg.optJSONObject("payload")?.let { onRemoteEcdhKey(msgSid, it) }
            "RELAY_FALLBACK" -> activateRelayFallback(notifyPeer = false)
            "ERROR" -> _uiState.update { it.copy(statusMessage = msg.optString("message", "信令错误")) }
        }
    }

    private fun onRemoteEcdhKey(sessionId: String, remoteJwk: JSONObject) {
        val crypto = relayCrypto
        if (crypto == null || currentSessionId != sessionId) {
            pendingRemoteJwk = sessionId to remoteJwk
            return
        }
        runCatching {
            crypto.deriveSharedKey(remoteJwk)
            tryMarkRelayEncryptedReady()
        }.onFailure { err ->
            _uiState.update { it.copy(statusMessage = "端到端加密握手失败：${err.message}") }
        }
    }

    private fun tryMarkRelayEncryptedReady() {
        if (relayWsOpen && relayCrypto?.isReady == true && _uiState.value.channelMode != AndroidChannelMode.RELAY_ZERO_DISK) {
            _uiState.update { it.copy(channelMode = AndroidChannelMode.RELAY_ZERO_DISK) }
        }
    }

    private fun startSession(sessionId: String, remoteName: String, initiator: Boolean) {
        // Tear down any previous session engines before creating fresh ones
        iceTimeoutJob?.cancel()
        activeSendJob?.cancel()
        activeSendJob = null
        webRtcEngine?.close()
        relayEngine?.close()
        webRtcEngine = null
        relayEngine = null

        channelState.onPairingStarted(System.currentTimeMillis())
        relayWsOpen = false
        val crypto = RelayE2eeCrypto()
        relayCrypto = crypto
        signalClient.send(JSONObject().apply {
            put("type", "ECDH_PUBKEY")
            put("sessionId", sessionId)
            put("targetPeer", remotePeerId)
            put("payload", crypto.exportPublicJwk())
        })
        pendingRemoteJwk?.takeIf { it.first == sessionId }?.let { (_, jwk) ->
            pendingRemoteJwk = null
            onRemoteEcdhKey(sessionId, jwk)
        }

        _uiState.update {
            it.copy(
                channelMode = AndroidChannelMode.CONNECTING,
                remotePeerName = remoteName,
                serverRelayBytes = 0L,
                statusMessage = null
            )
        }

        val transportListener = object : DataTransportListener {
            override fun onChannelOpen() {
                channelState.onP2pConnected()
                iceTimeoutJob?.cancel()
                CrashLogStore.logEvent(context, "transfer", "INFO", "WebRTC 局域网直连已建立（0 服务器流量）")
                _uiState.update {
                    it.copy(
                        channelMode = AndroidChannelMode.LAN_WEBRTC,
                        serverRelayBytes = 0L,
                        statusMessage = "已建立局域网端到端直连（0 字节服务器流量）"
                    )
                }
            }
            override fun onTextFrame(text: String) = handleAppControl(text)
            override fun onBinaryFrame(bytes: ByteArray) = handleBinaryFrame(bytes)
            override fun onDisconnected(reason: String) {
                // Always dispatch off libwebrtc's native callback thread before disposing PeerConnection
                scope.launch {
                    if (reason == "ICE_FAILED") {
                        handleLanFailure()
                    } else if (currentSessionId == sessionId) {
                        disconnectSessionInternal(
                            stopOfflineLan = false,
                            statusHint = "对方已断开连接，可重新配对或使用纯内网直连"
                        )
                    }
                }
            }
        }

        val rtc = WebRtcDataChannelEngine(
            context = context,
            onSendSignal = { type, payload ->
                signalClient.send(JSONObject().apply {
                    put("type", type)
                    put("sessionId", sessionId)
                    put("targetPeer", remotePeerId)
                    put("payload", payload)
                })
            },
            listener = transportListener
        )
        webRtcEngine = rtc
        runCatching {
            rtc.start(initiator, _uiState.value.strictLanOnly)
            if (!initiator) {
                pendingRemoteOffer?.takeIf { it.first == sessionId }?.let { (_, offer) ->
                    pendingRemoteOffer = null
                    rtc.onRemoteOffer(offer)
                }
            }
            val queuedIce = synchronized(pendingIceLock) {
                val matching = pendingRemoteIce.filter { it.first == sessionId }.map { it.second }
                pendingRemoteIce.removeAll { it.first == sessionId }
                matching
            }
            queuedIce.forEach { rtc.onRemoteIce(it) }
        }.onFailure {
            handleLanFailure()
            return
        }

        iceTimeoutJob?.cancel()
        iceTimeoutJob = scope.launch {
            delay(15_000L)
            if (_uiState.value.channelMode == AndroidChannelMode.CONNECTING) {
                handleLanFailure()
            }
        }
    }

    private fun handleLanFailure() {
        if (_uiState.value.channelMode == AndroidChannelMode.LAN_WEBRTC ||
            _uiState.value.channelMode == AndroidChannelMode.RELAY_ZERO_DISK
        ) return

        iceTimeoutJob?.cancel()
        CrashLogStore.logEvent(context, "transfer", "WARN", "WebRTC 局域网 ICE 直连协商超时或被隔离（strictLanOnly=${_uiState.value.strictLanOnly}）")
        if (_uiState.value.strictLanOnly) {
            _uiState.update {
                it.copy(
                    channelMode = AndroidChannelMode.LAN_FAILED,
                    statusMessage = "未能建立局域网直连（已严格阻止消耗服务器流量）。同 Wi-Fi 下推荐使用「纯内网双向直连」，跨网可手动点「临时跨网转发」。"
                )
            }
            return
        }
        activateRelayFallback(notifyPeer = true)
    }

    private fun activateRelayFallback(notifyPeer: Boolean) {
        if (_uiState.value.channelMode == AndroidChannelMode.RELAY_ZERO_DISK || relayEngine != null || currentSessionId.isEmpty()) return
        iceTimeoutJob?.cancel()
        webRtcEngine?.close()
        webRtcEngine = null

        val crypto = relayCrypto ?: RelayE2eeCrypto().also { relayCrypto = it }
        if (notifyPeer) {
            signalClient.send(JSONObject().apply {
                put("type", "RELAY_FALLBACK")
                put("sessionId", currentSessionId)
                put("targetPeer", remotePeerId)
            })
        }

        val relay = ZeroDiskRelayEngine(
            crypto = crypto,
            listener = object : DataTransportListener {
                override fun onChannelOpen() {
                    relayWsOpen = true
                    tryMarkRelayEncryptedReady()
                }
                override fun onTextFrame(text: String) = handleAppControl(text)
                override fun onBinaryFrame(bytes: ByteArray) {
                    _uiState.update { it.copy(serverRelayBytes = it.serverRelayBytes + bytes.size) }
                    handleBinaryFrame(bytes)
                }
                override fun onDisconnected(reason: String) {
                    relayWsOpen = false
                    relayEngine = null
                    _uiState.update { it.copy(channelMode = AndroidChannelMode.IDLE, statusMessage = "转发通道已关闭：$reason") }
                }
            }
        )
        relayEngine = relay
        relay.connect(activeOrigin, currentSessionId, currentRelayToken)
    }

    private fun handleAppControl(rawText: String) {
        when (val ctrl = runCatching { TransferProtocol.parseControl(rawText) }.getOrNull() ?: return) {
            is TransferProtocol.Control.FileOffer -> {
                _uiState.update { it.copy(pendingIncomingOffer = ctrl) }
            }
            is TransferProtocol.Control.FileAccept -> {
                channelState.markAccepted(ctrl.transferId)
                streamAcceptedItems(ctrl.transferId, ctrl.acceptedFileIds)
            }
            is TransferProtocol.Control.FileReject -> {
                channelState.clearOffer(ctrl.transferId)
                pendingSendItems.remove(ctrl.transferId)
                _uiState.update { it.copy(statusMessage = ctrl.reason) }
            }
            is TransferProtocol.Control.TransferCancel -> {
                channelState.clearOffer(ctrl.transferId)
                pendingSendItems.remove(ctrl.transferId)
                activeSendJob?.cancel()
                activeSendJob = null
                closeAllRxStreams()
                TransferForegroundService.stop(context)
                _uiState.update { it.copy(statusMessage = ctrl.reason, activeLabel = "", activeProgress = 0f, activeSpeedBps = 0L) }
            }
            is TransferProtocol.Control.FileDone -> onFileDoneReceived(ctrl.fileId, ctrl.sha256, ctrl.totalChunks)
            is TransferProtocol.Control.FileAck -> handleVerifiedFileAck(ctrl.transferId, ctrl.fileId, ctrl.verified)
            is TransferProtocol.Control.TextMessage -> {
                _uiState.update { it.copy(receivedTextMessages = listOf("对方发来" to ctrl.text) + it.receivedTextMessages) }
            }
            is TransferProtocol.Control.Unknown -> Unit
        }
    }

    private fun handleVerifiedFileAck(transferId: String, fileId: Int, verified: Boolean) {
        val uri = pendingDeleteAfterAck.remove("${transferId}_$fileId") ?: return
        if (!verified) {
            _uiState.update { it.copy(statusMessage = "对方校验未通过，已自动保留本地原文件") }
            return
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && uri.authority == MediaStore.AUTHORITY) {
            runCatching {
                val pi = MediaStore.createDeleteRequest(context.contentResolver, listOf(uri))
                enqueueMediaDeleteIntent(pi)
            }
        } else if (Build.VERSION.SDK_INT == Build.VERSION_CODES.Q && uri.authority == MediaStore.AUTHORITY) {
            try {
                context.contentResolver.delete(uri, null, null)
            } catch (rse: RecoverableSecurityException) {
                enqueueMediaDeleteIntent(rse.userAction.actionIntent)
            } catch (_: Throwable) {
                // ignore
            }
        } else {
            deleteContentUri(uri.toString())
        }
    }

    private fun enqueueMediaDeleteIntent(pi: PendingIntent) {
        val immediate = synchronized(deleteQueueLock) {
            if (_uiState.value.pendingMediaDeleteIntent == null) {
                true
            } else {
                pendingDeleteIntents.addLast(pi)
                false
            }
        }
        if (immediate) {
            _uiState.update { it.copy(pendingMediaDeleteIntent = pi) }
        }
    }

    private fun streamAcceptedItems(transferId: String, acceptedIds: Set<Int>) {
        if (!channelState.canPushChunks(transferId)) return
        val items = pendingSendItems.remove(transferId) ?: return
        val tHash = TransferFrameCodec.hashTransferId(transferId)

        activeSendJob?.cancel()
        activeSendJob = scope.launch {
            var aborted = false
            try {
                TransferForegroundService.update(context, "流匣正在发送 ${items.size} 个文件", 1)
                for ((idx, item) in items.withIndex()) {
                    if (!isActive) {
                        aborted = true
                        break
                    }
                    val fileId = idx + 1
                    if (fileId !in acceptedIds) continue
                    val sourceStream = openSourceStream(item)
                    if (sourceStream == null) {
                        _uiState.update { it.copy(statusMessage = "无法读取源文件，已跳过：${item.name}") }
                        continue
                    }

                    val md = MessageDigest.getInstance("SHA-256")
                    var sent = 0L
                    var chunkIndex = 0
                    val startMs = System.currentTimeMillis()
                    var lastUiUpdateMs = 0L

                    // Producer-consumer 6 MB pipeline decouples flash I/O + SHA-256 from 4-lane WebRTC dispatch
                    coroutineScope {
                        val frameChannel = Channel<Pair<ByteArray, Int>>(capacity = 96)
                        val producer = launch(Dispatchers.IO) {
                            val buf = ByteArray(TransferFrameCodec.DEFAULT_CHUNK_SIZE)
                            try {
                                sourceStream.use { input ->
                                    while (isActive) {
                                        val n = input.read(buf)
                                        if (n <= 0) break
                                        val slice = if (n == buf.size) buf.copyOf() else buf.copyOf(n)
                                        md.update(slice)
                                        val frame = TransferFrameCodec.encode(tHash, fileId, chunkIndex++, slice)
                                        frameChannel.send(frame to n)
                                    }
                                }
                            } finally {
                                frameChannel.close()
                            }
                        }

                        for ((frame, payloadLen) in frameChannel) {
                            if (!isActive || !sendBinaryBytes(frame)) {
                                aborted = true
                                producer.cancel()
                                break
                            }
                            sent += payloadLen
                            if (_uiState.value.channelMode == AndroidChannelMode.RELAY_ZERO_DISK) {
                                _uiState.update { it.copy(serverRelayBytes = it.serverRelayBytes + frame.size) }
                            }
                            val now = System.currentTimeMillis()
                            if (now - lastUiUpdateMs >= 120L || sent >= item.sizeBytes) {
                                lastUiUpdateMs = now
                                val ratio = if (item.sizeBytes > 0) (sent.toFloat() / item.sizeBytes).coerceIn(0f, 1f) else 1f
                                val bps = (sent * 1000L) / maxOf(50L, now - startMs)
                                _uiState.update {
                                    it.copy(
                                        activeProgress = ratio,
                                        activeLabel = "正在发送 ${item.name}",
                                        activeSpeedBps = bps
                                    )
                                }
                                TransferForegroundService.update(context, "正在发送 ${item.name}", (ratio * 100).toInt())
                            }
                        }
                        producer.join()
                    }
                    if (aborted) break

                    val shaHex = md.digest().joinToString("") { "%02x".format(it) }
                    if (endpointStore.isDeleteSourceAfterSendEnabled() && item.category != PickerCategory.APPS) {
                        item.uri?.let { pendingDeleteAfterAck["${transferId}_$fileId"] = it }
                    }
                    if (!sendControlText(TransferProtocol.encodeFileDone(transferId, fileId, shaHex, chunkIndex))) {
                        aborted = true
                        break
                    }

                    _uiState.update {
                        it.copy(
                            records = listOf(
                                TransferRecord(
                                    id = "${transferId}_${fileId}_${recordSeq.incrementAndGet()}",
                                    name = item.name,
                                    sizeBytes = sent,
                                    direction = "已发送",
                                    verified = true,
                                    savedLocation = "已送达并等待对方校验"
                                )
                            ) + it.records
                        )
                    }
                }

                if (aborted) {
                    sendControlText(TransferProtocol.encodeTransferCancel(transferId, "发送中断：通道已断开"))
                    _uiState.update {
                        it.copy(
                            activeProgress = 0f,
                            activeLabel = "",
                            activeSpeedBps = 0L,
                            statusMessage = "传输中断：连接通道已断开，请重新配对后再试"
                        )
                    }
                } else {
                    if (endpointStore.isAutoCleanTempEnabled()) {
                        cleanTransferOwnedTempFiles(keepOfflineShares = _uiState.value.offlineLanUrl != null)
                    }
                    _uiState.update {
                        it.copy(
                            activeProgress = 1f,
                            activeLabel = "",
                            activeSpeedBps = 0L,
                            statusMessage = "全部文件发送完成"
                        )
                    }
                }
            } catch (ce: CancellationException) {
                throw ce
            } catch (t: Throwable) {
                _uiState.update {
                    it.copy(
                        activeProgress = 0f,
                        activeLabel = "",
                        activeSpeedBps = 0L,
                        statusMessage = "发送失败：${t.message ?: "请检查连接"}"
                    )
                }
            } finally {
                TransferForegroundService.stop(context)
            }
        }
    }

    private fun onFileDoneReceived(fileId: Int, expectedSha: String, totalChunks: Int) {
        val readyToFinalize = synchronized(rxWriteLock) {
            val nextIdx = rxNextChunkIndex[fileId] ?: 0
            if (totalChunks > 0 && nextIdx < totalChunks) {
                rxDeferredDone[fileId] = expectedSha to totalChunks
                false
            } else {
                true
            }
        }
        if (readyToFinalize) {
            finalizeReceivedFile(fileId, expectedSha)
        }
    }

    private fun handleBinaryFrame(raw: ByteArray) {
        val ch = rxFrameChannel
        if (ch != null) {
            val res = ch.trySend(raw)
            if (res.isFailure && !res.isClosed) {
                runCatching { runBlocking { ch.send(raw) } }
            }
            return
        }
        processBinaryFrame(raw)
    }

    private fun processBinaryFrame(raw: ByteArray) {
        val frame = runCatching { TransferFrameCodec.decode(raw) }.getOrNull() ?: return
        if (frame.transferHash != rxTransferHash) return

        var deferredShaToFinalize: String? = null
        var updatedTotal = 0L
        var wroteAny = false
        var fatalError: String? = null

        synchronized(rxWriteLock) {
            val os = rxStreams[frame.fileId] ?: return
            val pending = rxPendingChunks.getOrPut(frame.fileId) { HashMap() }
            pending[frame.chunkIndex] = frame.payload

            var nextIdx = rxNextChunkIndex[frame.fileId] ?: 0
            val digest = rxDigests[frame.fileId]
            var added = 0L
            try {
                while (true) {
                    val payload = pending.remove(nextIdx) ?: break
                    os.write(payload)
                    digest?.update(payload)
                    added += payload.size
                    nextIdx++
                }
            } catch (t: Throwable) {
                fatalError = "写入本地文件失败（可能存储空间不足）：${t.message ?: "IO 错误"}"
            }
            rxNextChunkIndex[frame.fileId] = nextIdx

            if (fatalError == null && pending.size > MAX_REORDER_PENDING_CHUNKS) {
                fatalError = "多通道分片丢失过多，已中止接收以保护内存"
            }

            if (fatalError == null && added > 0L) {
                wroteAny = true
                updatedTotal = (rxBytes[frame.fileId] ?: 0L) + added
                rxBytes[frame.fileId] = updatedTotal
            }

            if (fatalError == null) {
                val deferred = rxDeferredDone[frame.fileId]
                if (deferred != null && nextIdx >= deferred.second) {
                    rxDeferredDone.remove(frame.fileId)
                    deferredShaToFinalize = deferred.first
                }
            }
        }

        if (fatalError != null) {
            val err = fatalError!!
            val tid = rxTransferId
            scope.launch {
                closeAllRxStreams()
                if (tid.isNotEmpty()) {
                    sendControlText(TransferProtocol.encodeTransferCancel(tid, err))
                }
                TransferForegroundService.stop(context)
                _uiState.update { it.copy(activeLabel = "", activeProgress = 0f, activeSpeedBps = 0L, statusMessage = err) }
            }
            return
        }

        if (wroteAny) {
            val expected = rxExpectedBytes[frame.fileId] ?: 0L
            val now = System.currentTimeMillis()
            if (now - lastRxUiUpdateMs >= 120L || (expected > 0L && updatedTotal >= expected)) {
                lastRxUiUpdateMs = now
                val start = rxStartMs[frame.fileId] ?: now
                val bps = (updatedTotal * 1000L) / maxOf(50L, now - start)
                val ratio = if (expected > 0L) (updatedTotal.toFloat() / expected).coerceIn(0f, 1f) else 0f
                val fileName = rxMeta[frame.fileId]?.first ?: "文件"
                _uiState.update {
                    it.copy(
                        activeProgress = ratio,
                        activeLabel = "正在接收 $fileName（${SafeFileNames.formatBytes(updatedTotal)}）",
                        activeSpeedBps = bps
                    )
                }
                TransferForegroundService.update(context, "正在接收 $fileName", (ratio * 100).toInt())
            }
        }

        deferredShaToFinalize?.let { sha ->
            finalizeReceivedFile(frame.fileId, sha)
        }
    }

    private fun finalizeReceivedFile(fileId: Int, expectedSha: String) {
        val os: OutputStream?
        val actualSha: String
        val meta: Pair<String, String>
        val size: Long
        val allDone: Boolean
        synchronized(rxWriteLock) {
            os = rxStreams.remove(fileId)
            runCatching { os?.flush(); os?.close() }
            actualSha = rxDigests.remove(fileId)?.digest()?.joinToString("") { "%02x".format(it) }.orEmpty()
            meta = rxMeta.remove(fileId) ?: ("已接收文件" to "")
            size = rxBytes.remove(fileId) ?: 0L
            rxExpectedBytes.remove(fileId)
            rxStartMs.remove(fileId)
            rxPendingChunks.remove(fileId)
            rxNextChunkIndex.remove(fileId)
            rxDeferredDone.remove(fileId)
            allDone = rxStreams.isEmpty()
        }
        val (name, ref) = meta
        val verified = expectedSha.isBlank() || expectedSha.equals(actualSha, ignoreCase = true)

        if (verified) {
            finalizePendingMediaStoreUri(ref, commit = true)
        } else {
            if (ref.startsWith("/")) runCatching { File(ref).delete() }
            if (ref.startsWith("content://")) {
                if (!finalizePendingMediaStoreUri(ref, commit = false)) {
                    deleteContentUri(ref)
                }
            }
        }
        sendControlText(TransferProtocol.encodeFileAck(rxTransferId, fileId, verified))

        _uiState.update {
            it.copy(
                activeLabel = "",
                activeProgress = 1f,
                activeSpeedBps = 0L,
                statusMessage = if (verified) "已保存 $name（完整性校验通过）" else "$name 完整性校验失败，已自动清理损坏文件",
                records = listOf(
                    TransferRecord(
                        id = "${rxTransferId}_${fileId}_${recordSeq.incrementAndGet()}",
                        name = name,
                        sizeBytes = size,
                        direction = "已接收",
                        verified = verified,
                        savedLocation = _uiState.value.saveLocationLabel,
                        localFilePath = ref.takeIf { verified && it.startsWith("/") },
                        documentUri = ref.takeIf { verified && it.startsWith("content://") }
                    )
                ) + it.records
            )
        }
        if (allDone) {
            rxFrameChannel?.close()
            rxFrameChannel = null
            TransferForegroundService.stop(context)
            if (endpointStore.isAutoCleanTempEnabled()) {
                cleanTransferOwnedTempFiles(keepOfflineShares = _uiState.value.offlineLanUrl != null)
            }
        }
    }

    private fun closeAllRxStreams() {
        rxFrameChannel?.close()
        rxFrameChannel = null
        rxWriterJob?.cancel()
        rxWriterJob = null
        synchronized(rxWriteLock) {
            rxStreams.keys.toList().forEach { fid ->
                runCatching { rxStreams.remove(fid)?.close() }
                val ref = rxMeta.remove(fid)?.second
                if (!ref.isNullOrBlank()) {
                    if (ref.startsWith("content://")) {
                        if (!finalizePendingMediaStoreUri(ref, commit = false)) {
                            deleteContentUri(ref)
                        }
                    } else if (ref.startsWith("/")) {
                        runCatching { File(ref).delete() }
                    }
                }
            }
            rxStreams.clear()
            rxDigests.clear()
            rxMeta.clear()
            rxBytes.clear()
            rxExpectedBytes.clear()
            rxStartMs.clear()
            rxPendingChunks.clear()
            rxNextChunkIndex.clear()
            rxDeferredDone.clear()
        }
    }

    private fun sendControlText(text: String): Boolean {
        return when (_uiState.value.channelMode) {
            AndroidChannelMode.LAN_WEBRTC -> webRtcEngine?.sendText(text) == true
            AndroidChannelMode.RELAY_ZERO_DISK -> relayEngine?.sendText(text) == true
            else -> false
        }
    }

    private fun sendBinaryBytes(bytes: ByteArray): Boolean {
        return when (_uiState.value.channelMode) {
            AndroidChannelMode.LAN_WEBRTC -> webRtcEngine?.sendBinary(bytes) == true
            AndroidChannelMode.RELAY_ZERO_DISK -> relayEngine?.sendBinary(bytes) == true
            else -> false
        }
    }

    private fun openSourceStream(item: SelectableDeviceItem): InputStream? {
        val raw = when {
            item.filePath != null -> runCatching { File(item.filePath).inputStream() }.getOrNull()
            item.uri != null -> runCatching { context.contentResolver.openInputStream(item.uri) }.getOrNull()
            else -> null
        } ?: return null
        return BufferedInputStream(raw, 512 * 1024)
    }

    private fun openTargetOutputStream(safeName: String, mime: String): Pair<OutputStream?, String> {
        val safeMime = mime.ifBlank { "application/octet-stream" }
        val treeUriStr = endpointStore.getSaveTreeUri()
        if (!treeUriStr.isNullOrBlank()) {
            val safOut = runCatching {
                val tree = DocumentFile.fromTreeUri(context, Uri.parse(treeUriStr))
                val doc = tree?.createFile(safeMime, safeName)
                if (doc != null) {
                    val os = context.contentResolver.openOutputStream(doc.uri)
                    if (os != null) BufferedOutputStream(os, 512 * 1024) to doc.uri.toString() else null
                } else {
                    null
                }
            }.getOrNull()
            if (safOut != null) return safOut
        }
        // On Android 10+, save directly into public Downloads/流匣 via MediaStore so received files
        // never inflate the app's own storage footprint and are immediately visible in system File Manager.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, safeName)
                put(MediaStore.MediaColumns.MIME_TYPE, safeMime)
                put(MediaStore.MediaColumns.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/流匣")
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
            val uri = runCatching {
                context.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
            }.getOrNull()
            if (uri != null) {
                val os = runCatching { context.contentResolver.openOutputStream(uri) }.getOrNull()
                if (os != null) {
                    val uriStr = uri.toString()
                    pendingMediaStoreUris.add(uriStr)
                    return BufferedOutputStream(os, 512 * 1024) to uriStr
                } else {
                    runCatching { context.contentResolver.delete(uri, null, null) }
                }
            }
        }
        return runCatching {
            val fallbackDir = File(
                context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: context.filesDir,
                "流匣"
            ).apply { mkdirs() }
            val file = File(fallbackDir, safeName)
            BufferedOutputStream(file.outputStream(), 512 * 1024) to file.absolutePath
        }.getOrDefault(null to "")
    }

    private fun finalizePendingMediaStoreUri(uriStr: String, commit: Boolean): Boolean {
        if (!pendingMediaStoreUris.remove(uriStr)) return false
        val uri = Uri.parse(uriStr)
        if (commit && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val done = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
            runCatching { context.contentResolver.update(uri, done, null, null) }
        } else {
            runCatching { context.contentResolver.delete(uri, null, null) }
        }
        return true
    }

    private fun deleteContentUri(uriStr: String) {
        val uri = Uri.parse(uriStr)
        val removed = runCatching { context.contentResolver.delete(uri, null, null) }.getOrDefault(0)
        if (removed <= 0) {
            runCatching { DocumentFile.fromSingleUri(context, uri)?.delete() }
        }
    }

    private fun existingTargetNames(): Set<String> {
        val treeUriStr = endpointStore.getSaveTreeUri()
        if (!treeUriStr.isNullOrBlank()) {
            val tree = DocumentFile.fromTreeUri(context, Uri.parse(treeUriStr))
            return tree?.listFiles()?.mapNotNull { it.name }?.toSet().orEmpty()
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val names = mutableSetOf<String>()
            runCatching {
                context.contentResolver.query(
                    MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                    arrayOf(MediaStore.MediaColumns.DISPLAY_NAME),
                    "${MediaStore.MediaColumns.RELATIVE_PATH} LIKE ?",
                    arrayOf("${Environment.DIRECTORY_DOWNLOADS}/流匣%"),
                    null
                )?.use { cursor ->
                    while (cursor.moveToNext()) {
                        cursor.getString(0)?.let(names::add)
                    }
                }
            }
            return names
        }
        val dir = File(
            context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: context.filesDir,
            "流匣"
        )
        return dir.listFiles()?.map { it.name }?.toSet().orEmpty()
    }

    private fun resolveSaveLocationLabel(): String {
        val raw = endpointStore.getSaveTreeUri() ?: return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            "系统下载 / 流匣（公共目录）"
        } else {
            "下载目录 / 流匣（应用默认）"
        }
        val tree = runCatching { DocumentFile.fromTreeUri(context, Uri.parse(raw)) }.getOrNull()
        return "自定义目录：${tree?.name ?: "已授权文件夹"}"
    }

    private fun queryDisplayNameAndSize(uri: Uri): Pair<String, Long> {
        var name = "文件_${System.currentTimeMillis()}"
        var size = 0L
        runCatching {
            context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    c.getString(0)?.let { name = it }
                    if (!c.isNull(1)) size = c.getLong(1)
                }
            }
        }
        return name to size
    }

    companion object {
        private const val MAX_REORDER_PENDING_CHUNKS = 256
    }
}
