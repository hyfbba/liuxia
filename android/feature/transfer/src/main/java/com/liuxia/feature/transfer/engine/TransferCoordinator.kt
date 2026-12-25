package com.liuxia.feature.transfer.engine

import android.app.PendingIntent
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
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap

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
    private val offlineServer: OfflineLanHttpServer = OfflineLanHttpServer(
        uploadSinkFactory = { fileName, _ ->
            val safe = SafeFileNameResolver.resolveUnique(fileName, existingTargetNames())
            openTargetOutputStream(safe, LocalMediaSaver.inferMimeType(safe))
        },
        onUploadCompleted = { fileName, sizeBytes, ref ->
            _uiState.update { s ->
                s.copy(
                    statusMessage = "纯内网直连已接收：$fileName（${SafeFileNames.formatBytes(sizeBytes)} · 0 服务器流量）",
                    records = listOf(
                        TransferRecord(
                            id = "lan_${System.currentTimeMillis()}",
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
        }
    )

    private var webRtcEngine: WebRtcDataChannelEngine? = null
    private var relayEngine: ZeroDiskRelayEngine? = null
    private var relayCrypto: RelayE2eeCrypto? = null
    @Volatile
    private var relayWsOpen: Boolean = false
    private var pendingRemoteJwk: Pair<String, JSONObject>? = null
    private var pendingRemoteOffer: Pair<String, JSONObject>? = null
    private var iceTimeoutJob: Job? = null
    @Volatile
    private var welcomeSignal: CompletableDeferred<Unit> = CompletableDeferred()

    private var activeOrigin: String = endpointStore.trustBoundary.resolveTransferOrigin()
    private var currentSessionId: String = ""
    private var currentRelayToken: String = ""
    private var remotePeerId: String = ""
    private val pendingSendItems = ConcurrentHashMap<String, List<SelectableDeviceItem>>()
    private val pendingDeleteAfterAck = ConcurrentHashMap<String, Uri>()

    private var rxTransferId: String = ""
    private var rxTransferHash: Int = 0
    private val rxStreams = ConcurrentHashMap<Int, OutputStream>()
    private val rxDigests = ConcurrentHashMap<Int, MessageDigest>()
    private val rxMeta = ConcurrentHashMap<Int, Pair<String, String>>()
    private val rxBytes = ConcurrentHashMap<Int, Long>()
    private val rxExpectedBytes = ConcurrentHashMap<Int, Long>()
    private val rxStartMs = ConcurrentHashMap<Int, Long>()
    @Volatile
    private var lastRxUiUpdateMs: Long = 0L

    private val _uiState = MutableStateFlow(
        TransferUiState(
            saveLocationLabel = resolveSaveLocationLabel(),
            autoCleanTemp = endpointStore.isAutoCleanTempEnabled(),
            deleteSourceAfterSend = endpointStore.isDeleteSourceAfterSendEnabled(),
            strictLanOnly = endpointStore.isStrictLanOnlyEnabled()
        )
    )
    val uiState: StateFlow<TransferUiState> = _uiState.asStateFlow()

    fun resolveDeviceName(): String {
        val custom = endpointStore.getCustomDeviceName()
        if (custom.isNotBlank()) return custom
        return "${Build.BRAND} ${Build.MODEL}".trim().ifBlank { "安卓设备" }
    }

    fun connectSignaling(sessionOriginOverride: String? = null) {
        activeOrigin = runCatching {
            endpointStore.trustBoundary.resolveTransferOrigin(sessionOriginOverride)
        }.getOrElse {
            _uiState.update { s -> s.copy(statusMessage = it.message ?: "服务器地址无效") }
            return
        }
        welcomeSignal = CompletableDeferred()
        val devName = resolveDeviceName()
        signalClient.connect(
            origin = activeOrigin,
            deviceName = devName,
            listener = object : SignalListener {
                override fun onMessage(json: JSONObject) = handleSignalMessage(json)
                override fun onClosed(reason: String) {
                    _uiState.update { it.copy(statusMessage = "信令连接已断开，可点击刷新重连或使用纯内网直连") }
                }
                override fun onFailure(message: String) {
                    CrashLogStore.logEvent(context, "transfer", "WARN", "信令连接失败：$message")
                    _uiState.update { it.copy(statusMessage = "信令未连接：$message（推荐直接用下方「纯内网双向直连」）") }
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
        activateRelayFallback(notifyPeer = true)
    }

    fun handleScannedQr(rawPayload: String) {
        val parsed = endpointStore.trustBoundary.parseTransferQr(rawPayload)
        parsed.onFailure { err ->
            _uiState.update { it.copy(statusMessage = err.message ?: "无效的配对二维码") }
        }.onSuccess { target ->
            connectSignaling(sessionOriginOverride = target.origin)
            scope.launch {
                val ready = withTimeoutOrNull(5_000L) { welcomeSignal.await() }
                if (ready != null) {
                    requestPairByCode(target.pairCode)
                } else {
                    _uiState.update { it.copy(statusMessage = "连接信令超时，请检查网络或使用纯内网直连") }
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
        signalClient.send(JSONObject().apply {
            put("type", "PAIR_REQUEST")
            put("pairCode", clean)
        })
    }

    fun requestPairByPeer(peerId: String) {
        signalClient.send(JSONObject().apply {
            put("type", "PAIR_REQUEST")
            put("targetPeer", peerId)
        })
    }

    fun acceptPairRequest() {
        val req = _uiState.value.incomingPairRequest ?: return
        signalClient.send(JSONObject().apply {
            put("type", "PAIR_ACCEPT")
            put("targetPeer", req.fromPeerId)
        })
        _uiState.update { it.copy(incomingPairRequest = null) }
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
        _uiState.update { it.copy(saveLocationLabel = resolveSaveLocationLabel()) }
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
        val items = uris.mapIndexed { idx, uri ->
            val (name, size) = queryDisplayNameAndSize(uri)
            SelectableDeviceItem(
                id = "EXT_$idx",
                name = name,
                sizeBytes = size,
                mimeType = context.contentResolver.getType(uri) ?: "application/octet-stream",
                category = PickerCategory.DOCUMENTS,
                uri = uri
            )
        }
        sendSelectableItems(items)
    }

    fun sendSelectableItems(items: List<SelectableDeviceItem>) {
        if (items.isEmpty()) return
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
                return
            }
            _uiState.update { it.copy(statusMessage = "请先配对电脑网页，或开启「纯内网双向直连」后再发送文件") }
            return
        }
        val transferId = "tx_${System.currentTimeMillis()}"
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
        sendControlText(offerJson)
        _uiState.update { it.copy(statusMessage = "已发送传输请求，等待对方确认保存...") }
    }

    fun acceptIncomingOffer() {
        val offer = _uiState.value.pendingIncomingOffer ?: return
        _uiState.update { it.copy(pendingIncomingOffer = null, activeLabel = "正在接收 ${offer.items.size} 个文件...") }

        rxTransferId = offer.transferId
        rxTransferHash = TransferFrameCodec.hashTransferId(offer.transferId)
        rxStreams.clear()
        rxDigests.clear()
        rxMeta.clear()
        rxBytes.clear()
        rxExpectedBytes.clear()
        rxStartMs.clear()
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
            }
        }

        TransferForegroundService.update(context, "流匣正在接收文件", 5)
        sendControlText(TransferProtocol.encodeFileAccept(offer.transferId, offer.items.map { it.fileId }))
    }

    fun rejectIncomingOffer() {
        val offer = _uiState.value.pendingIncomingOffer ?: return
        _uiState.update { it.copy(pendingIncomingOffer = null) }
        sendControlText(TransferProtocol.encodeFileReject(offer.transferId, "手机端已拒绝接收"))
    }

    fun sendTextMessage(text: String) {
        val clean = text.trim()
        if (clean.isEmpty()) return
        val json = TransferProtocol.encodeTextMessage("txt_${System.currentTimeMillis()}", clean, System.currentTimeMillis())
        if (sendControlText(json)) {
            _uiState.update { it.copy(receivedTextMessages = listOf("我发出" to clean) + it.receivedTextMessages) }
        }
    }

    fun toggleOfflineLanServer(sampleFile: File? = null) {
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
            val url = offlineServer.start(sampleFile)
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

    fun shareUriOverOfflineLan(uri: Uri) {
        scope.launch {
            val (name, _) = queryDisplayNameAndSize(uri)
            val safeName = SafeFileNameResolver.sanitize(name)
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
                val url = offlineServer.start(copied)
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

    fun consumePendingMediaDeleteIntent() {
        _uiState.update { it.copy(pendingMediaDeleteIntent = null) }
    }

    fun removeRecord(record: TransferRecord, deleteLocalFile: Boolean) {
        if (deleteLocalFile) {
            record.localFilePath?.let { runCatching { File(it).delete() } }
            record.documentUri?.let { uriStr ->
                runCatching { DocumentFile.fromSingleUri(context, Uri.parse(uriStr))?.delete() }
            }
        }
        _uiState.update { s -> s.copy(records = s.records.filterNot { it.id == record.id }) }
    }

    fun disconnectSession() {
        iceTimeoutJob?.cancel()
        webRtcEngine?.close()
        relayEngine?.close()
        offlineServer.stop()
        closeAllRxStreams()
        pendingSendItems.clear()
        pendingDeleteAfterAck.clear()
        webRtcEngine = null
        relayEngine = null
        relayCrypto = null
        relayWsOpen = false
        pendingRemoteJwk = null
        pendingRemoteOffer = null
        currentSessionId = ""
        currentRelayToken = ""
        TransferForegroundService.stop(context)
        if (endpointStore.isAutoCleanTempEnabled()) {
            cacheGovernance.cleanTempCache()
        }
        _uiState.update {
            it.copy(
                channelMode = AndroidChannelMode.IDLE,
                remotePeerName = "",
                offlineLanUrl = null,
                offlineSharedName = null,
                offlineSharedCount = 0,
                activeProgress = 0f,
                activeLabel = "",
                activeSpeedBps = 0L,
                serverRelayBytes = 0L
            )
        }
    }

    fun close() {
        disconnectSession()
        signalClient.disconnect()
        scope.cancel()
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
            "ICE_CANDIDATE" -> msg.optJSONObject("payload")?.let { webRtcEngine?.onRemoteIce(it) }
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
                if (reason == "ICE_FAILED") {
                    handleLanFailure()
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
            rtc.start(initiator)
            if (!initiator) {
                pendingRemoteOffer?.takeIf { it.first == sessionId }?.let { (_, offer) ->
                    pendingRemoteOffer = null
                    rtc.onRemoteOffer(offer)
                }
            }
        }.onFailure {
            handleLanFailure()
            return
        }

        iceTimeoutJob?.cancel()
        iceTimeoutJob = scope.launch {
            delay(10_000L)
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
                closeAllRxStreams()
                TransferForegroundService.stop(context)
                _uiState.update { it.copy(statusMessage = ctrl.reason, activeLabel = "", activeProgress = 0f, activeSpeedBps = 0L) }
            }
            is TransferProtocol.Control.FileDone -> finalizeReceivedFile(ctrl.fileId, ctrl.sha256)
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
                _uiState.update { it.copy(pendingMediaDeleteIntent = pi) }
            }
        } else {
            runCatching { context.contentResolver.delete(uri, null, null) }
        }
    }

    private fun streamAcceptedItems(transferId: String, acceptedIds: Set<Int>) {
        if (!channelState.canPushChunks(transferId)) return
        val items = pendingSendItems.remove(transferId) ?: return
        val tHash = TransferFrameCodec.hashTransferId(transferId)

        scope.launch {
            TransferForegroundService.update(context, "流匣正在发送 ${items.size} 个文件", 1)
            items.forEachIndexed { idx, item ->
                val fileId = idx + 1
                if (fileId !in acceptedIds) return@forEachIndexed
                val sourceStream = openSourceStream(item)
                if (sourceStream == null) {
                    _uiState.update { it.copy(statusMessage = "无法读取源文件，已跳过：${item.name}") }
                    return@forEachIndexed
                }

                val md = MessageDigest.getInstance("SHA-256")
                val buf = ByteArray(TransferFrameCodec.DEFAULT_CHUNK_SIZE)
                var sent = 0L
                var chunkIndex = 0
                val startMs = System.currentTimeMillis()
                var lastUiUpdateMs = 0L

                sourceStream.use { input ->
                    while (true) {
                        val n = input.read(buf)
                        if (n <= 0) break
                        val slice = if (n == buf.size) buf else buf.copyOf(n)
                        md.update(slice)
                        val frame = TransferFrameCodec.encode(tHash, fileId, chunkIndex++, slice)
                        sendBinaryBytes(frame)
                        sent += n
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
                }
                val shaHex = md.digest().joinToString("") { "%02x".format(it) }
                if (endpointStore.isDeleteSourceAfterSendEnabled() && item.category != PickerCategory.APPS) {
                    item.uri?.let { pendingDeleteAfterAck["${transferId}_$fileId"] = it }
                }
                sendControlText(TransferProtocol.encodeFileDone(transferId, fileId, shaHex))

                _uiState.update {
                    it.copy(
                        records = listOf(
                            TransferRecord(
                                id = "${transferId}_$fileId",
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

            if (endpointStore.isAutoCleanTempEnabled()) {
                cacheGovernance.cleanTempCache()
            }
            TransferForegroundService.stop(context)
            _uiState.update {
                it.copy(
                    activeProgress = 1f,
                    activeLabel = "",
                    activeSpeedBps = 0L,
                    statusMessage = "全部文件发送完成"
                )
            }
        }
    }

    private fun handleBinaryFrame(raw: ByteArray) {
        val frame = runCatching { TransferFrameCodec.decode(raw) }.getOrNull() ?: return
        if (frame.transferHash != rxTransferHash) return
        val os = rxStreams[frame.fileId] ?: return
        os.write(frame.payload)
        rxDigests[frame.fileId]?.update(frame.payload)
        val total = (rxBytes[frame.fileId] ?: 0L) + frame.payload.size
        rxBytes[frame.fileId] = total
        val expected = rxExpectedBytes[frame.fileId] ?: 0L
        val now = System.currentTimeMillis()
        if (now - lastRxUiUpdateMs >= 120L || (expected > 0L && total >= expected)) {
            lastRxUiUpdateMs = now
            val start = rxStartMs[frame.fileId] ?: now
            val bps = (total * 1000L) / maxOf(50L, now - start)
            val ratio = if (expected > 0L) (total.toFloat() / expected).coerceIn(0f, 1f) else 0f
            val fileName = rxMeta[frame.fileId]?.first ?: "文件"
            _uiState.update {
                it.copy(
                    activeProgress = ratio,
                    activeLabel = "正在接收 $fileName（${SafeFileNames.formatBytes(total)}）",
                    activeSpeedBps = bps
                )
            }
            TransferForegroundService.update(context, "正在接收 $fileName", (ratio * 100).toInt())
        }
    }

    private fun finalizeReceivedFile(fileId: Int, expectedSha: String) {
        val os = rxStreams.remove(fileId)
        runCatching { os?.flush(); os?.close() }
        val actualSha = rxDigests.remove(fileId)?.digest()?.joinToString("") { "%02x".format(it) }.orEmpty()
        val verified = expectedSha.isBlank() || expectedSha.equals(actualSha, ignoreCase = true)
        val (name, ref) = rxMeta.remove(fileId) ?: ("已接收文件" to "")
        val size = rxBytes.remove(fileId) ?: 0L
        rxExpectedBytes.remove(fileId)
        rxStartMs.remove(fileId)

        if (!verified) {
            if (ref.startsWith("/")) runCatching { File(ref).delete() }
            if (ref.startsWith("content://")) runCatching { DocumentFile.fromSingleUri(context, Uri.parse(ref))?.delete() }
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
                        id = "${rxTransferId}_$fileId",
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
        if (rxStreams.isEmpty()) {
            TransferForegroundService.stop(context)
            if (endpointStore.isAutoCleanTempEnabled()) cacheGovernance.cleanTempCache()
        }
    }

    private fun closeAllRxStreams() {
        rxStreams.values.forEach { runCatching { it.close() } }
        rxStreams.clear()
        rxDigests.clear()
        rxExpectedBytes.clear()
        rxStartMs.clear()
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
        val treeUriStr = endpointStore.getSaveTreeUri()
        if (!treeUriStr.isNullOrBlank()) {
            val tree = DocumentFile.fromTreeUri(context, Uri.parse(treeUriStr))
            val doc = tree?.createFile(mime, safeName)
            if (doc != null) {
                val os = context.contentResolver.openOutputStream(doc.uri)
                if (os != null) return BufferedOutputStream(os, 512 * 1024) to doc.uri.toString()
            }
        }
        val fallbackDir = File(
            context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: context.filesDir,
            "流匣"
        ).apply { mkdirs() }
        val file = File(fallbackDir, safeName)
        return BufferedOutputStream(file.outputStream(), 512 * 1024) to file.absolutePath
    }

    private fun existingTargetNames(): Set<String> {
        val treeUriStr = endpointStore.getSaveTreeUri()
        if (!treeUriStr.isNullOrBlank()) {
            val tree = DocumentFile.fromTreeUri(context, Uri.parse(treeUriStr))
            return tree?.listFiles()?.mapNotNull { it.name }?.toSet().orEmpty()
        }
        val dir = File(
            context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: context.filesDir,
            "流匣"
        )
        return dir.listFiles()?.map { it.name }?.toSet().orEmpty()
    }

    private fun resolveSaveLocationLabel(): String {
        val raw = endpointStore.getSaveTreeUri() ?: return "下载目录 / 流匣（应用默认）"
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
}
