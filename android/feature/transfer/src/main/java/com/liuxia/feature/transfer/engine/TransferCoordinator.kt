package com.liuxia.feature.transfer.engine

import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.OpenableColumns
import androidx.documentfile.provider.DocumentFile
import com.liuxia.core.common.CacheGovernance
import com.liuxia.core.common.SafeFileNames
import com.liuxia.core.common.StreamingHash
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
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap

enum class AndroidChannelMode(val label: String) {
    IDLE("等待配对连接"),
    CONNECTING("正在建立局域网直连..."),
    LAN_WEBRTC("局域网端到端直连（0 服务器流量）"),
    RELAY_ZERO_DISK("服务器纯内存零落盘流式转发")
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
    val receivedTextMessages: List<Pair<String, String>> = emptyList(),
    val records: List<TransferRecord> = emptyList(),
    val offlineLanUrl: String? = null,
    val statusMessage: String? = null,
    val saveLocationLabel: String = "Download/流匣",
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
    private val offlineServer = OfflineLanHttpServer()

    private var webRtcEngine: WebRtcDataChannelEngine? = null
    private var relayEngine: ZeroDiskRelayEngine? = null
    private var iceTimeoutJob: Job? = null

    private var activeOrigin: String = endpointStore.trustBoundary.resolveTransferOrigin()
    private var currentSessionId: String = ""
    private var currentRelayToken: String = ""
    private var remotePeerId: String = ""
    private val pendingSendItems = ConcurrentHashMap<String, List<SelectableDeviceItem>>()

    private var rxTransferId: String = ""
    private var rxTransferHash: Int = 0
    private val rxStreams = ConcurrentHashMap<Int, OutputStream>()
    private val rxDigests = ConcurrentHashMap<Int, MessageDigest>()
    private val rxMeta = ConcurrentHashMap<Int, Pair<String, String>>() // fileId -> (displayName, pathOrUri)
    private val rxBytes = ConcurrentHashMap<Int, Long>()

    private val _uiState = MutableStateFlow(
        TransferUiState(
            saveLocationLabel = resolveSaveLocationLabel(),
            autoCleanTemp = endpointStore.isAutoCleanTempEnabled(),
            deleteSourceAfterSend = endpointStore.isDeleteSourceAfterSendEnabled()
        )
    )
    val uiState: StateFlow<TransferUiState> = _uiState.asStateFlow()

    fun connectSignaling(sessionOriginOverride: String? = null) {
        activeOrigin = runCatching {
            endpointStore.trustBoundary.resolveTransferOrigin(sessionOriginOverride)
        }.getOrElse {
            _uiState.update { s -> s.copy(statusMessage = it.message ?: "服务器地址无效") }
            return
        }
        val devName = "${Build.BRAND} ${Build.MODEL}".trim().ifBlank { "安卓设备" }
        signalClient.connect(
            origin = activeOrigin,
            deviceName = devName,
            listener = object : SignalListener {
                override fun onMessage(json: JSONObject) = handleSignalMessage(json)
                override fun onClosed(reason: String) {
                    _uiState.update { it.copy(statusMessage = "信令连接已关闭") }
                }
                override fun onFailure(message: String) {
                    _uiState.update { it.copy(statusMessage = "未能连接信令服务：$message（可使用纯内网离线直连）") }
                }
            }
        )
    }

    fun handleScannedQr(rawPayload: String) {
        val parsed = endpointStore.trustBoundary.parseTransferQr(rawPayload)
        parsed.onFailure { err ->
            _uiState.update { it.copy(statusMessage = err.message ?: "无效的配对二维码") }
        }.onSuccess { target ->
            // Only switch transfer signaling origin; update/resource origins stay strictly isolated!
            connectSignaling(sessionOriginOverride = target.origin)
            scope.launch {
                delay(400)
                requestPairByCode(target.pairCode)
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
            _uiState.update { it.copy(statusMessage = "请先配对电脑官网后再发送文件") }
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
            senderName = "${Build.BRAND} ${Build.MODEL}".trim(),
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
            _uiState.update { it.copy(offlineLanUrl = null, statusMessage = "已关闭纯内网离线直连服务") }
        } else {
            val url = offlineServer.start(sampleFile)
            _uiState.update { it.copy(offlineLanUrl = url, statusMessage = "纯内网直连已开启，电脑浏览器访问该地址即可") }
        }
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
        webRtcEngine = null
        relayEngine = null
        TransferForegroundService.stop(context)
        if (endpointStore.isAutoCleanTempEnabled()) {
            cacheGovernance.cleanTempCache()
        }
        _uiState.update {
            it.copy(channelMode = AndroidChannelMode.IDLE, remotePeerName = "", activeProgress = 0f, activeLabel = "")
        }
    }

    private fun handleSignalMessage(msg: JSONObject) {
        when (msg.optString("type")) {
            "WELCOME", "PAIR_CODE_UPDATED" -> {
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
                currentSessionId = msg.getString("sessionId")
                currentRelayToken = msg.getString("relayToken")
                remotePeerId = msg.getString("targetPeer")
                val remoteName = msg.optString("fromName", "电脑网页端")
                val initiator = msg.optBoolean("initiator", false)
                startSession(remoteName, initiator)
            }
            "SDP_OFFER" -> msg.optJSONObject("payload")?.let { webRtcEngine?.onRemoteOffer(it) }
            "SDP_ANSWER" -> msg.optJSONObject("payload")?.let { webRtcEngine?.onRemoteAnswer(it) }
            "ICE_CANDIDATE" -> msg.optJSONObject("payload")?.let { webRtcEngine?.onRemoteIce(it) }
            "RELAY_FALLBACK" -> activateRelayFallback(notifyPeer = false)
            "ERROR" -> _uiState.update { it.copy(statusMessage = msg.optString("message", "信令错误")) }
        }
    }

    private fun startSession(remoteName: String, initiator: Boolean) {
        channelState.onPairingStarted(System.currentTimeMillis())
        _uiState.update {
            it.copy(channelMode = AndroidChannelMode.CONNECTING, remotePeerName = remoteName, statusMessage = null)
        }

        val transportListener = object : DataTransportListener {
            override fun onChannelOpen() {
                channelState.onP2pConnected()
                iceTimeoutJob?.cancel()
                _uiState.update { it.copy(channelMode = AndroidChannelMode.LAN_WEBRTC) }
            }
            override fun onTextFrame(text: String) = handleAppControl(text)
            override fun onBinaryFrame(bytes: ByteArray) = handleBinaryFrame(bytes)
            override fun onDisconnected(reason: String) {
                if (reason == "ICE_FAILED") {
                    activateRelayFallback(notifyPeer = true)
                }
            }
        }

        val rtc = WebRtcDataChannelEngine(
            context = context,
            onSendSignal = { type, payload ->
                signalClient.send(JSONObject().apply {
                    put("type", type)
                    put("sessionId", currentSessionId)
                    put("targetPeer", remotePeerId)
                    put("payload", payload)
                })
            },
            listener = transportListener
        )
        webRtcEngine = rtc
        runCatching { rtc.start(initiator) }.onFailure {
            activateRelayFallback(notifyPeer = true)
            return
        }

        iceTimeoutJob?.cancel()
        iceTimeoutJob = scope.launch {
            delay(5_000L)
            if (channelState.shouldFallbackToRelay(System.currentTimeMillis())) {
                activateRelayFallback(notifyPeer = true)
            }
        }
    }

    private fun activateRelayFallback(notifyPeer: Boolean) {
        if (_uiState.value.channelMode == AndroidChannelMode.RELAY_ZERO_DISK || currentSessionId.isEmpty()) return
        iceTimeoutJob?.cancel()
        webRtcEngine?.close()
        webRtcEngine = null

        if (notifyPeer) {
            signalClient.send(JSONObject().apply {
                put("type", "RELAY_FALLBACK")
                put("sessionId", currentSessionId)
                put("targetPeer", remotePeerId)
            })
        }

        val relay = ZeroDiskRelayEngine(
            object : DataTransportListener {
                override fun onChannelOpen() {
                    _uiState.update { it.copy(channelMode = AndroidChannelMode.RELAY_ZERO_DISK) }
                }
                override fun onTextFrame(text: String) = handleAppControl(text)
                override fun onBinaryFrame(bytes: ByteArray) = handleBinaryFrame(bytes)
                override fun onDisconnected(reason: String) {
                    _uiState.update { it.copy(channelMode = AndroidChannelMode.IDLE, statusMessage = "转发通道已关闭") }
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
                _uiState.update { it.copy(statusMessage = ctrl.reason, activeLabel = "", activeProgress = 0f) }
            }
            is TransferProtocol.Control.FileDone -> finalizeReceivedFile(ctrl.fileId, ctrl.sha256)
            is TransferProtocol.Control.TextMessage -> {
                _uiState.update { it.copy(receivedTextMessages = listOf("对方发来" to ctrl.text) + it.receivedTextMessages) }
            }
            is TransferProtocol.Control.Unknown -> Unit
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
                val md = MessageDigest.getInstance("SHA-256")
                val buf = ByteArray(TransferFrameCodec.DEFAULT_CHUNK_SIZE)
                var sent = 0L
                var chunkIndex = 0

                openSourceStream(item)?.use { input ->
                    while (true) {
                        val n = input.read(buf)
                        if (n <= 0) break
                        val slice = if (n == buf.size) buf else buf.copyOf(n)
                        md.update(slice)
                        val frame = TransferFrameCodec.encode(tHash, fileId, chunkIndex++, slice)
                        sendBinaryBytes(frame)
                        sent += n
                        val ratio = if (item.sizeBytes > 0) (sent.toFloat() / item.sizeBytes).coerceIn(0f, 1f) else 1f
                        _uiState.update { it.copy(activeProgress = ratio, activeLabel = "正在发送 ${item.name}") }
                        TransferForegroundService.update(context, "正在发送 ${item.name}", (ratio * 100).toInt())
                    }
                }
                val shaHex = md.digest().joinToString("") { "%02x".format(it) }
                sendControlText(TransferProtocol.encodeFileDone(transferId, fileId, shaHex))

                // Only delete local source file if user explicitly opted in AND item is not an installed system APK
                if (endpointStore.isDeleteSourceAfterSendEnabled() && item.category != PickerCategory.APPS) {
                    item.uri?.let { runCatching { context.contentResolver.delete(it, null, null) } }
                }

                _uiState.update {
                    it.copy(
                        records = listOf(
                            TransferRecord(
                                id = "${transferId}_$fileId",
                                name = item.name,
                                sizeBytes = item.sizeBytes,
                                direction = "已发送",
                                verified = true,
                                savedLocation = "已安全送达对方"
                            )
                        ) + it.records
                    )
                }
            }

            if (endpointStore.isAutoCleanTempEnabled()) {
                cacheGovernance.cleanTempCache()
            }
            TransferForegroundService.stop(context)
            _uiState.update { it.copy(activeProgress = 1f, activeLabel = "", statusMessage = "全部文件发送完成") }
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
        _uiState.update { it.copy(activeLabel = "已接收 ${SafeFileNames.formatBytes(total)}") }
    }

    private fun finalizeReceivedFile(fileId: Int, expectedSha: String) {
        val os = rxStreams.remove(fileId)
        runCatching { os?.flush(); os?.close() }
        val actualSha = rxDigests.remove(fileId)?.digest()?.joinToString("") { "%02x".format(it) }.orEmpty()
        val verified = expectedSha.isBlank() || expectedSha.equals(actualSha, ignoreCase = true)
        val (name, ref) = rxMeta.remove(fileId) ?: ("已接收文件" to "")
        val size = rxBytes.remove(fileId) ?: 0L

        _uiState.update {
            it.copy(
                activeLabel = "",
                activeProgress = 1f,
                statusMessage = if (verified) "已保存 $name（SHA-256 校验通过）" else "$name 完整性校验失败",
                records = listOf(
                    TransferRecord(
                        id = "${rxTransferId}_$fileId",
                        name = name,
                        sizeBytes = size,
                        direction = "已接收",
                        verified = verified,
                        savedLocation = _uiState.value.saveLocationLabel,
                        localFilePath = ref.takeIf { it.startsWith("/") },
                        documentUri = ref.takeIf { it.startsWith("content://") }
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
        return when {
            item.filePath != null -> runCatching { File(item.filePath).inputStream() }.getOrNull()
            item.uri != null -> runCatching { context.contentResolver.openInputStream(item.uri) }.getOrNull()
            else -> null
        }
    }

    private fun openTargetOutputStream(safeName: String, mime: String): Pair<OutputStream?, String> {
        val treeUriStr = endpointStore.getSaveTreeUri()
        if (!treeUriStr.isNullOrBlank()) {
            val tree = DocumentFile.fromTreeUri(context, Uri.parse(treeUriStr))
            val doc = tree?.createFile(mime, safeName)
            if (doc != null) {
                val os = context.contentResolver.openOutputStream(doc.uri)
                if (os != null) return os to doc.uri.toString()
            }
        }
        val fallbackDir = File(
            context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: context.filesDir,
            "流匣"
        ).apply { mkdirs() }
        val file = File(fallbackDir, safeName)
        return file.outputStream() to file.absolutePath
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
        val raw = endpointStore.getSaveTreeUri() ?: return "Download/流匣（应用默认目录）"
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
                    size = c.getLong(1)
                }
            }
        }
        return name to size
    }
}
