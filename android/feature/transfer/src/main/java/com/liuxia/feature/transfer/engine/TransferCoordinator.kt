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
import android.webkit.MimeTypeMap
import androidx.documentfile.provider.DocumentFile
import com.liuxia.core.common.CacheGovernance
import com.liuxia.core.common.CrashLogStore
import com.liuxia.core.common.LocalMediaSaver
import com.liuxia.core.common.SafeFileNames
import com.liuxia.core.network.AnnouncementDto
import com.liuxia.core.network.DevicePresencePayload
import com.liuxia.core.network.EndpointStore
import com.liuxia.core.network.RealtimePushParser
import com.liuxia.core.network.RemoteDeviceCommand
import com.liuxia.core.network.SignalListener
import com.liuxia.core.network.SignalWsClient
import com.liuxia.feature.transfer.lan2.LanV2DiscoveredPeer
import com.liuxia.feature.transfer.lan2.LanV2FrameCodec
import com.liuxia.feature.transfer.lan2.LanV2IdentityStore
import com.liuxia.feature.transfer.lan2.LanV2NodeEngine
import com.liuxia.feature.transfer.lan2.LanV2PeerSessionInfo
import com.liuxia.feature.transfer.lan2.LanV2SasPrompt
import com.liuxia.feature.transfer.lan2.LanV2SendItem
import com.liuxia.feature.transfer.lan2.LanV2SessionListener
import com.liuxia.feature.transfer.lan2.LanV2DiscoveryManager
import com.liuxia.feature.transfer.picker.PickerCategory
import com.liuxia.feature.transfer.picker.SelectableDeviceItem
import com.liuxia.feature.transfer.picker.SplitApkZipStreamer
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
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import org.webrtc.DataChannel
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
    LAN_V2_DIRECT("桌面端千兆原生直连 · mTLS 1.3 · 0 流量"),
    LAN_WEBRTC("局域网加密直连 · 0 字节服务器流量"),
    LAN_FAILED("未打通局域网直连 · 已拦截服务器流量"),
    RELAY_ZERO_DISK("已手动开启跨网加密转发（0 落盘）")
}

data class PeerItem(
    val peerId: String,
    val name: String,
    val deviceType: String,
    val clientKey: String = "",
    val trusted: Boolean = false
)
data class PairRequestBanner(
    val fromPeerId: String,
    val fromName: String,
    val fromClientKey: String = ""
)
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
    val lan2Peers: List<LanV2DiscoveredPeer> = emptyList(),
    val pendingLan2Sas: LanV2SasPrompt? = null,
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
    val deleteSourceAfterSend: Boolean = false,
    val autoAcceptTrusted: Boolean = false,
    val pendingNewPhotoCount: Int = 0,
    val queuedExternalShareCount: Int = 0,
    val vpnActive: Boolean = false
)

private sealed interface RxEvent {
    class Binary(val raw: ByteArray) : RxEvent
    class FileDone(
        val transferId: String,
        val fileId: Int,
        val expectedSha: String,
        val totalChunks: Int
    ) : RxEvent
}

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
    private val signalingConnected = AtomicBoolean(false)
    private val foregroundActive = AtomicBoolean(true)
    private val lastReconnectAttemptMs = AtomicLong(0L)
    private var reconnectBackoffMs = 2_000L
    private var autoReconnectJob: Job? = null
    private val peersById = ConcurrentHashMap<String, PeerItem>()
    private val queuedShareLock = Any()
    private val queuedExternalShares = mutableListOf<SelectableDeviceItem>()
    private val lan2IdentityStore = LanV2IdentityStore(File(context.applicationContext.filesDir, "lan2"))
    @Volatile
    private var pendingLan2OfferId: String? = null
    @Volatile
    private var lan2TransferActive: Boolean = false
    private val lan2Node: LanV2NodeEngine = LanV2NodeEngine(
        identityStore = lan2IdentityStore,
        deviceNameProvider = ::resolveDeviceName,
        openReceiveSink = { fileName, _ ->
            val safe = SafeFileNameResolver.resolveUnique(fileName, existingTargetNames())
            openTargetOutputStream(safe, LocalMediaSaver.inferMimeType(safe))
        },
        finalizeReceiveSink = { ref, commit ->
            if (commit) {
                finalizePendingMediaStoreUri(ref, commit = true)
            } else {
                if (ref.startsWith("content://")) {
                    if (!finalizePendingMediaStoreUri(ref, commit = false)) {
                        deleteContentUri(ref)
                    }
                } else if (ref.startsWith("/")) {
                    runCatching { File(ref).delete() }
                }
            }
        },
        listener = object : LanV2SessionListener {
            override fun onPeerConnected(info: LanV2PeerSessionInfo) {
                lan2Discovery.refreshTrustBadges()
                _uiState.update {
                    it.copy(
                        channelMode = AndroidChannelMode.LAN_V2_DIRECT,
                        remotePeerName = info.name,
                        pendingLan2Sas = null,
                        serverRelayBytes = 0L,
                        statusMessage = "已与「${info.name}」建立千兆 mTLS 1.3 加密直连（0 服务器流量）"
                    )
                }
                flushQueuedExternalSharesIfReady()
            }

            override fun onPeerDisconnected(reason: String) {
                lan2TransferActive = false
                val clearedOfferId = pendingLan2OfferId
                pendingLan2OfferId = null
                _uiState.update { s ->
                    if (s.channelMode == AndroidChannelMode.LAN_V2_DIRECT || s.pendingLan2Sas != null) {
                        s.copy(
                            channelMode = AndroidChannelMode.IDLE,
                            remotePeerName = "",
                            pendingLan2Sas = null,
                            pendingIncomingOffer = if (clearedOfferId != null && s.pendingIncomingOffer?.transferId == clearedOfferId) null else s.pendingIncomingOffer,
                            activeLabel = "",
                            activeProgress = 0f,
                            activeSpeedBps = 0L,
                            statusMessage = reason
                        )
                    } else {
                        s
                    }
                }
                refreshForegroundService()
            }

            override fun onSasConfirmRequired(prompt: LanV2SasPrompt) {
                _uiState.update {
                    it.copy(
                        pendingLan2Sas = prompt,
                        statusMessage = if (prompt.isInbound) {
                            "收到「${prompt.peerName}」直连配对请求，请核对 6 位安全核验码：${prompt.sas6}"
                        } else {
                            "请在电脑「${prompt.peerName}」上确认 6 位安全核验码：${prompt.sas6}"
                        }
                    )
                }
            }

            override fun onIncomingOffer(offer: LanV2FrameCodec.TransferOfferPayload) {
                val fileEntries = offer.entries.filter { !it.isDir }
                if (fileEntries.isEmpty()) {
                    lan2Node.respondIncomingOffer(offer.transferId, accept = true)
                    return
                }
                pendingLan2OfferId = offer.transferId
                val uiOffer = TransferProtocol.Control.FileOffer(
                    transferId = offer.transferId,
                    senderName = lan2Node.currentPeer()?.name ?: "电脑桌面端",
                    items = fileEntries.map { e ->
                        val baseName = e.relPath.substringAfterLast('/').ifBlank { e.relPath }
                        OfferFileItem(
                            fileId = e.fileId,
                            name = baseName,
                            size = e.size,
                            mime = LocalMediaSaver.inferMimeType(baseName),
                            category = "desktop"
                        )
                    },
                    totalSize = offer.totalBytes
                )
                _uiState.update {
                    it.copy(
                        pendingIncomingOffer = uiOffer,
                        statusMessage = "电脑端请求发送 ${fileEntries.size} 个文件（${SafeFileNames.formatBytes(offer.totalBytes)}），请确认保存"
                    )
                }
            }

            override fun onClipboardReceived(senderName: String, text: String, tsMs: Long) {
                _uiState.update { s ->
                    s.copy(
                        receivedTextMessages = listOf("$senderName（桌面端）" to text) + s.receivedTextMessages,
                        statusMessage = "收到来自「$senderName」的剪贴板文字，轻点即可复制"
                    )
                }
            }

            override fun onTransferProgress(
                transferId: String,
                label: String,
                bytesDone: Long,
                totalBytes: Long,
                speedBps: Long,
                isSend: Boolean
            ) {
                lan2TransferActive = true
                val ratio = if (totalBytes > 0L) (bytesDone.toFloat() / totalBytes).coerceIn(0f, 1f) else 1f
                _uiState.update {
                    it.copy(
                        activeProgress = ratio,
                        activeLabel = label,
                        activeSpeedBps = speedBps
                    )
                }
                TransferForegroundService.update(context, label, (ratio * 100).toInt())
            }

            override fun onFileReceived(
                transferId: String,
                fileId: Int,
                fileName: String,
                sizeBytes: Long,
                verified: Boolean,
                locationRef: String
            ) {
                _uiState.update { s ->
                    s.copy(
                        records = listOf(
                            TransferRecord(
                                id = "lan2_rx_${recordSeq.incrementAndGet()}",
                                name = fileName,
                                sizeBytes = sizeBytes,
                                direction = "千兆接收",
                                verified = verified,
                                savedLocation = s.saveLocationLabel,
                                localFilePath = locationRef.takeIf { verified && it.startsWith("/") },
                                documentUri = locationRef.takeIf { verified && it.startsWith("content://") }
                            )
                        ) + s.records
                    )
                }
            }

            override fun onTransferCompleted(transferId: String, isSend: Boolean, summary: String) {
                lan2TransferActive = false
                if (pendingLan2OfferId == transferId) pendingLan2OfferId = null
                _uiState.update {
                    it.copy(
                        activeLabel = "",
                        activeProgress = 1f,
                        activeSpeedBps = 0L,
                        statusMessage = if (isSend) {
                            "千兆直传完成：$summary（电脑端完整校验通过 · 0 服务器流量）"
                        } else {
                            "千兆接收完成：$summary（SHA-256 校验通过 · 0 服务器流量）"
                        }
                    )
                }
                refreshForegroundService()
                if (endpointStore.isAutoCleanTempEnabled()) {
                    cleanTransferOwnedTempFiles(keepOfflineShares = _uiState.value.offlineLanUrl != null)
                }
            }

            override fun onTransferFailed(transferId: String, isSend: Boolean, reason: String) {
                lan2TransferActive = false
                if (pendingLan2OfferId == transferId) pendingLan2OfferId = null
                _uiState.update {
                    it.copy(
                        activeLabel = "",
                        activeProgress = 0f,
                        activeSpeedBps = 0L,
                        statusMessage = reason
                    )
                }
                refreshForegroundService()
            }
        }
    )
    private val lan2Discovery: LanV2DiscoveryManager = LanV2DiscoveryManager(
        context = context.applicationContext,
        identityStore = lan2IdentityStore,
        deviceNameProvider = ::resolveDeviceName,
        tcpPortProvider = { lan2Node.localPort() }
    )
    private val offlineServer: OfflineLanHttpServer = OfflineLanHttpServer(
        context = context.applicationContext,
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
        },
        onClipboardMessage = { sender, text ->
            _uiState.update { s ->
                s.copy(receivedTextMessages = listOf(sender to text) + s.receivedTextMessages)
            }
        }
    )

    @Volatile
    private var webRtcEngine: WebRtcDataChannelEngine? = null
    @Volatile
    private var webRtcSessionId: String = ""
    @Volatile
    private var relayEngine: ZeroDiskRelayEngine? = null
    @Volatile
    private var relayCrypto: RelayE2eeCrypto? = null
    @Volatile
    private var relayWsOpen: Boolean = false
    @Volatile
    private var relayApprovedForCurrentSession: Boolean = false
    @Volatile
    private var pendingRemoteJwk: Pair<String, JSONObject>? = null
    @Volatile
    private var pendingRemoteOffer: Pair<String, JSONObject>? = null
    private val pendingRemoteIce = mutableListOf<Pair<String, JSONObject>>()
    private val pendingIceLock = Any()
    private var iceTimeoutJob: Job? = null
    private var activeSendJob: Job? = null
    @Volatile
    private var activeSendTransferId: String = ""
    @Volatile
    private var rxEventChannel: Channel<RxEvent>? = null
    private var rxWriterJob: Job? = null
    @Volatile
    private var welcomeSignal: CompletableDeferred<Unit> = CompletableDeferred()

    @Volatile
    private var activeOrigin: String = runCatching { endpointStore.trustBoundary.resolveTransferOrigin() }.getOrDefault("")
    @Volatile
    private var currentSessionId: String = ""
    @Volatile
    private var currentRelayToken: String = ""
    @Volatile
    private var remotePeerId: String = ""
    private val pendingSendItems = ConcurrentHashMap<String, List<SelectableDeviceItem>>()
    private val pendingSplitPlans = ConcurrentHashMap<String, SplitApkZipStreamer.StoredZipPlan>()
    private val sentRecordIds = ConcurrentHashMap<String, String>()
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
            strictLanOnly = endpointStore.isStrictLanOnlyEnabled(),
            autoAcceptTrusted = endpointStore.isAutoAcceptTrustedEnabled()
        )
    )
    val uiState: StateFlow<TransferUiState> = _uiState.asStateFlow()

    // Sub-second live push channels driven directly by the open signaling WebSocket (zero polling lag!)
    private val _liveAnnouncements = MutableStateFlow<List<AnnouncementDto>?>(null)
    val liveAnnouncements: StateFlow<List<AnnouncementDto>?> = _liveAnnouncements.asStateFlow()

    private val _releaseUpdateTick = MutableStateFlow(0L)
    val releaseUpdateTick: StateFlow<Long> = _releaseUpdateTick.asStateFlow()

    private val _wsConnectedTick = MutableStateFlow(0L)
    val wsConnectedTick: StateFlow<Long> = _wsConnectedTick.asStateFlow()

    private val _remoteCommands = MutableSharedFlow<RemoteDeviceCommand>(extraBufferCapacity = 16)
    val remoteCommands: SharedFlow<RemoteDeviceCommand> = _remoteCommands.asSharedFlow()

    private val appVersionName: String by lazy {
        runCatching {
            context.packageManager.getPackageInfo(context.packageName, 0).versionName.orEmpty()
        }.getOrDefault("")
    }

    fun sendPresenceOverWs(payload: DevicePresencePayload): Boolean {
        if (!signalingConnected.get()) return false
        return signalClient.send(RealtimePushParser.encodePresenceUpdateFrame(payload))
    }

    fun hasActiveBackgroundTransfer(): Boolean {
        val hasOffline = _uiState.value.offlineLanUrl != null
        val hasSend = activeSendJob?.isActive == true
        val hasRecv = synchronized(rxWriteLock) { rxStreams.isNotEmpty() }
        return hasOffline || hasSend || hasRecv || lan2TransferActive || lan2Node.isConnected()
    }

    /**
     * Immediately sends CLIENT_OFFLINE and closes the signaling WebSocket when the user exits/backgrounds
     * the app without an active file transfer — guaranteeing sub-second offline status in Admin Console.
     * Returns true if signaling was disconnected; false if kept alive for an active background transfer.
     */
    fun sendOfflineAndPauseSignaling(): Boolean {
        foregroundActive.set(false)
        autoReconnectJob?.cancel()
        autoReconnectJob = null
        val curMode = _uiState.value.channelMode
        if (hasActiveBackgroundTransfer() ||
            curMode == AndroidChannelMode.CONNECTING ||
            curMode == AndroidChannelMode.LAN_V2_DIRECT ||
            curMode == AndroidChannelMode.LAN_WEBRTC ||
            curMode == AndroidChannelMode.RELAY_ZERO_DISK
        ) {
            return false
        }
        val devId = endpointStore.getDeviceHash()
        runCatching {
            signalClient.send(RealtimePushParser.encodeClientOfflineFrame(devId))
        }
        signalingConnected.set(false)
        // Reset reconnect throttle so returning from SAF picker / permission sheet reconnects IMMEDIATELY!
        lastReconnectAttemptMs.set(0L)
        signalClient.disconnect()
        return true
    }

    init {
        scope.launch {
            val label = resolveSaveLocationLabel()
            _uiState.update { it.copy(saveLocationLabel = label) }
        }
        scope.launch {
            lan2Node.startListener()
            lan2Discovery.start()
            lan2Discovery.peers.collect { list ->
                _uiState.update { it.copy(lan2Peers = list) }
            }
        }
    }

    fun resolveDeviceName(): String {
        val custom = endpointStore.getCustomDeviceName()
        if (custom.isNotBlank()) return custom
        return "${Build.BRAND} ${Build.MODEL}".trim().ifBlank { "安卓设备" }
    }

    fun setForegroundActive(active: Boolean) {
        foregroundActive.set(active)
        if (!active) {
            autoReconnectJob?.cancel()
            autoReconnectJob = null
            if (!lan2Node.isConnected() && !lan2TransferActive) {
                scope.launch { lan2Discovery.stop() }
            }
        } else {
            reconnectBackoffMs = 2_000L
            ensureSignalingConnected()
            refreshPendingNewPhotoCount()
            scope.launch {
                lan2Node.startListener()
                lan2Discovery.start()
                lan2Discovery.triggerImmediateAnnounce()
            }
        }
    }

    fun setAutoAcceptTrusted(enabled: Boolean) {
        endpointStore.setAutoAcceptTrustedEnabled(enabled)
        _uiState.update { it.copy(autoAcceptTrusted = enabled) }
    }

    fun refreshPendingNewPhotoCount() {
        scope.launch {
            val count = queryNewPhotoItems(limit = 80).size
            _uiState.update { it.copy(pendingNewPhotoCount = count) }
        }
    }

    fun syncNewPhotosToPeer() {
        scope.launch {
            val items = queryNewPhotoItems(limit = 80)
            if (items.isEmpty()) {
                _uiState.update { it.copy(pendingNewPhotoCount = 0, statusMessage = "相册暂无新增照片需要同步") }
                return@launch
            }
            val mode = _uiState.value.channelMode
            if (mode != AndroidChannelMode.LAN_V2_DIRECT &&
                mode != AndroidChannelMode.LAN_WEBRTC &&
                mode != AndroidChannelMode.RELAY_ZERO_DISK
            ) {
                _uiState.update { it.copy(statusMessage = "请先扫码或配对电脑，再一键增量同步 ${items.size} 张新增照片") }
                return@launch
            }
            val nowSec = System.currentTimeMillis() / 1000L
            endpointStore.setLastPhotoSyncSec(nowSec)
            _uiState.update {
                it.copy(
                    pendingNewPhotoCount = 0,
                    statusMessage = "正在局域网增量同步 ${items.size} 张新照片（0 服务器流量）..."
                )
            }
            sendSelectableItems(items)
        }
    }

    private fun queryNewPhotoItems(limit: Int = 80): List<SelectableDeviceItem> {
        val lastSec = endpointStore.getLastPhotoSyncSec()
        val cutoffSec = if (lastSec > 0L) lastSec else (System.currentTimeMillis() / 1000L) - 86_400L
        return runCatching {
            val out = mutableListOf<SelectableDeviceItem>()
            val projection = arrayOf(
                MediaStore.Images.Media._ID,
                MediaStore.Images.Media.DISPLAY_NAME,
                MediaStore.Images.Media.SIZE,
                MediaStore.Images.Media.MIME_TYPE,
                MediaStore.Images.Media.DATE_ADDED
            )
            context.contentResolver.query(
                MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
                projection,
                "${MediaStore.Images.Media.DATE_ADDED} > ? AND ${MediaStore.Images.Media.SIZE} > 0",
                arrayOf(cutoffSec.toString()),
                "${MediaStore.Images.Media.DATE_ADDED} DESC"
            )?.use { cursor ->
                val idCol = cursor.getColumnIndexOrThrow(MediaStore.Images.Media._ID)
                val nameCol = cursor.getColumnIndexOrThrow(MediaStore.Images.Media.DISPLAY_NAME)
                val sizeCol = cursor.getColumnIndexOrThrow(MediaStore.Images.Media.SIZE)
                val mimeCol = cursor.getColumnIndexOrThrow(MediaStore.Images.Media.MIME_TYPE)
                while (cursor.moveToNext() && out.size < limit) {
                    val id = cursor.getLong(idCol)
                    val name = cursor.getString(nameCol) ?: "IMG_$id.jpg"
                    val size = cursor.getLong(sizeCol).coerceAtLeast(0L)
                    val mime = cursor.getString(mimeCol) ?: "image/jpeg"
                    val uri = android.content.ContentUris.withAppendedId(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, id)
                    out.add(
                        SelectableDeviceItem(
                            id = "sync_img_$id",
                            name = name,
                            sizeBytes = size,
                            mimeType = mime,
                            category = PickerCategory.PHOTOS,
                            uri = uri
                        )
                    )
                }
            }
            out
        }.getOrDefault(emptyList())
    }

    private fun scheduleSignalingReconnect() {
        if (!foregroundActive.get() || signalingConnected.get()) return
        if (autoReconnectJob?.isActive == true) return
        val delayMs = reconnectBackoffMs
        reconnectBackoffMs = (reconnectBackoffMs * 2L).coerceAtMost(15_000L)
        autoReconnectJob = scope.launch {
            delay(delayMs)
            if (foregroundActive.get() && !signalingConnected.get()) {
                connectSignaling()
            }
        }
    }

    fun connectSignalingIfNeeded() {
        if (signalingStarted.compareAndSet(false, true)) {
            connectSignaling()
        }
    }

    fun ensureSignalingConnected() {
        if (signalingConnected.get()) return
        val now = System.currentTimeMillis()
        val prev = lastReconnectAttemptMs.get()
        if (now - prev < 5_000L) return
        if (lastReconnectAttemptMs.compareAndSet(prev, now)) {
            connectSignaling()
        }
    }

    fun connectSignaling(sessionOriginOverride: String? = null) {
        signalingStarted.set(true)
        lastReconnectAttemptMs.set(System.currentTimeMillis())
        val freshWelcome = CompletableDeferred<Unit>()
        welcomeSignal = freshWelcome
        activeOrigin = runCatching {
            endpointStore.trustBoundary.resolveTransferOrigin(sessionOriginOverride)
        }.getOrElse {
            signalingConnected.set(false)
            freshWelcome.completeExceptionally(it)
            _uiState.update { s -> s.copy(statusMessage = it.message ?: "服务器地址无效") }
            return
        }
        val devName = resolveDeviceName()
        val appVer = runCatching {
            context.packageManager.getPackageInfo(context.packageName, 0).versionName.orEmpty()
        }.getOrDefault("")
        signalClient.connect(
            origin = activeOrigin,
            deviceName = devName,
            clientId = endpointStore.getDeviceHash(),
            visitorId = endpointStore.getDeviceHash(),
            appVersion = appVer,
            model = android.os.Build.MODEL.orEmpty(),
            sdk = android.os.Build.VERSION.SDK_INT,
            listener = object : SignalListener {
                override fun onMessage(json: JSONObject) = handleSignalMessage(json)
                override fun onClosed(reason: String) {
                    signalingConnected.set(false)
                    freshWelcome.completeExceptionally(IllegalStateException("信令已关闭"))
                    _uiState.update {
                        it.copy(
                            myPairCode = "",
                            peers = emptyList(),
                            incomingPairRequest = null,
                            statusMessage = "信令波动断开，正在自动重连..."
                        )
                    }
                    scheduleSignalingReconnect()
                }
                override fun onFailure(message: String) {
                    signalingConnected.set(false)
                    freshWelcome.completeExceptionally(IllegalStateException(message))
                    CrashLogStore.logEvent(context, "transfer", "WARN", "信令连接失败：$message")
                    _uiState.update {
                        it.copy(
                            myPairCode = "",
                            peers = emptyList(),
                            incomingPairRequest = null,
                            statusMessage = "信令重连中：$message（也可使用「纯内网双向直连」）"
                        )
                    }
                    scheduleSignalingReconnect()
                }
            }
        )
    }

    fun setStrictLanOnly(enabled: Boolean) {
        endpointStore.setStrictLanOnlyEnabled(enabled)
        _uiState.update { it.copy(strictLanOnly = enabled) }
    }

    /** Authorizes encrypted relay ONLY for the current session without weakening global strictLanOnly. */
    fun enableCrossNetworkRelayForSession() {
        if (currentSessionId.isEmpty() || currentRelayToken.isEmpty()) {
            _uiState.update { it.copy(statusMessage = "当前没有待恢复的配对会话，请先重新配对") }
            return
        }
        relayApprovedForCurrentSession = true
        scope.launch { activateRelayFallback(notifyPeer = true) }
    }

    fun handleScannedQr(rawPayload: String) {
        val trimmed = rawPayload.trim()
        if (LanV2FrameCodec.isLan2Qr(trimmed)) {
            connectLan2Qr(trimmed)
            return
        }
        val parsed = endpointStore.trustBoundary.parseTransferQr(trimmed)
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

    fun connectLan2Qr(rawQr: String) {
        scope.launch {
            _uiState.update {
                it.copy(
                    channelMode = AndroidChannelMode.CONNECTING,
                    pendingLan2Sas = null,
                    statusMessage = "正在通过二维码直连电脑桌面端（mTLS 1.3 · 0 服务器流量）..."
                )
            }
            lan2Node.connectQr(rawQr).onFailure { err ->
                _uiState.update {
                    it.copy(
                        channelMode = if (lan2Node.isConnected()) AndroidChannelMode.LAN_V2_DIRECT else AndroidChannelMode.IDLE,
                        pendingLan2Sas = null,
                        statusMessage = err.message ?: "连接电脑桌面端失败，请确认手机与电脑同网并放行防火墙"
                    )
                }
            }
        }
    }

    fun connectLan2Peer(peer: LanV2DiscoveredPeer) {
        scope.launch {
            _uiState.update {
                it.copy(
                    channelMode = AndroidChannelMode.CONNECTING,
                    remotePeerName = peer.name,
                    pendingLan2Sas = null,
                    statusMessage = "正在千兆直连「${peer.name}」（${peer.lanIps.firstOrNull().orEmpty()}）..."
                )
            }
            lan2Node.connectDiscoveredPeer(peer).onFailure { err ->
                _uiState.update {
                    it.copy(
                        channelMode = if (lan2Node.isConnected()) AndroidChannelMode.LAN_V2_DIRECT else AndroidChannelMode.IDLE,
                        remotePeerName = lan2Node.currentPeer()?.name.orEmpty(),
                        pendingLan2Sas = null,
                        statusMessage = err.message ?: "连接「${peer.name}」失败，请确认电脑防火墙放行或使用扫码连接"
                    )
                }
            }
        }
    }

    fun respondLan2Sas(approved: Boolean) {
        val prompt = _uiState.value.pendingLan2Sas ?: return
        _uiState.update { it.copy(pendingLan2Sas = null) }
        if (prompt.isInbound) {
            lan2Node.respondInboundSas(approved)
        } else if (!approved) {
            scope.launch { lan2Node.disconnect("已取消核验码配对") }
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

    fun cancelActiveTransfer() {
        scope.launch {
            if (_uiState.value.channelMode == AndroidChannelMode.LAN_V2_DIRECT) {
                lan2Node.cancelActiveTransfer()
                lan2TransferActive = false
            }
            val sendTid = activeSendTransferId
            val recvTid = rxTransferId
            activeSendJob?.cancel()
            activeSendJob = null
            activeSendTransferId = ""
            closeAllRxStreams()
            if (sendTid.isNotEmpty()) {
                pendingSendItems.remove(sendTid)
                channelState.clearOffer(sendTid)
                sendControlText(TransferProtocol.encodeTransferCancel(sendTid, "发送方已主动取消传输"))
            }
            if (recvTid.isNotEmpty()) {
                sendControlText(TransferProtocol.encodeTransferCancel(recvTid, "接收方已主动取消传输"))
            }
            refreshForegroundService()
            _uiState.update {
                it.copy(
                    activeProgress = 0f,
                    activeLabel = "",
                    activeSpeedBps = 0L,
                    statusMessage = "已取消当前文件传输"
                )
            }
        }
    }

    fun clearQueuedExternalShares() {
        synchronized(queuedShareLock) { queuedExternalShares.clear() }
        _uiState.update { it.copy(queuedExternalShareCount = 0) }
    }

    private fun flushQueuedExternalSharesIfReady() {
        val drained = synchronized(queuedShareLock) {
            if (queuedExternalShares.isEmpty()) return
            val copy = queuedExternalShares.toList()
            queuedExternalShares.clear()
            copy
        }
        _uiState.update { it.copy(queuedExternalShareCount = 0) }
        sendSelectableItems(drained)
    }

    fun sendExternalUris(uris: List<Uri>) {
        if (uris.isEmpty()) return
        scope.launch {
            val items = uris.mapIndexed { idx, uri ->
                val (name, rawSize) = queryDisplayNameAndSize(uri)
                val mime = runCatching { context.contentResolver.getType(uri) }.getOrNull() ?: "application/octet-stream"
                if (rawSize > 0L) {
                    SelectableDeviceItem(
                        id = "EXT_${recordSeq.incrementAndGet()}_$idx",
                        name = name,
                        sizeBytes = rawSize,
                        mimeType = mime,
                        category = PickerCategory.DOCUMENTS,
                        uri = uri
                    )
                } else {
                    // Resolve unknown ContentProvider size by staging once so FILE_OFFER never declares size=0 for non-empty files!
                    val staged = stageUnknownSizeUri(uri, name)
                    if (staged != null) {
                        SelectableDeviceItem(
                            id = "EXT_${recordSeq.incrementAndGet()}_$idx",
                            name = name,
                            sizeBytes = staged.length(),
                            mimeType = mime,
                            category = PickerCategory.DOCUMENTS,
                            filePath = staged.absolutePath
                        )
                    } else {
                        SelectableDeviceItem(
                            id = "EXT_${recordSeq.incrementAndGet()}_$idx",
                            name = name,
                            sizeBytes = 0L,
                            mimeType = mime,
                            category = PickerCategory.DOCUMENTS,
                            uri = uri
                        )
                    }
                }
            }
            val mode = _uiState.value.channelMode
            val ready = mode == AndroidChannelMode.LAN_V2_DIRECT ||
                mode == AndroidChannelMode.LAN_WEBRTC ||
                mode == AndroidChannelMode.RELAY_ZERO_DISK ||
                _uiState.value.offlineLanUrl != null
            if (!ready) {
                val count = synchronized(queuedShareLock) {
                    queuedExternalShares.addAll(items)
                    queuedExternalShares.size
                }
                _uiState.update {
                    it.copy(
                        queuedExternalShareCount = count,
                        statusMessage = "已暂存 $count 个待发送分享文件，配对电脑或开启「纯内网双向传」后将自动发送"
                    )
                }
                return@launch
            }
            sendSelectableItems(items)
        }
    }

    private fun stageUnknownSizeUri(uri: Uri, displayName: String): File? = runCatching {
        cacheGovernance.transferCacheDir.mkdirs()
        val safe = SafeFileNameResolver.sanitize(displayName)
        val tmp = File(cacheGovernance.transferCacheDir, "share_stage_${System.currentTimeMillis()}_$safe")
        context.contentResolver.openInputStream(uri)?.use { input ->
            tmp.outputStream().buffered().use { out -> input.copyTo(out, 64 * 1024) }
        } ?: return null
        tmp
    }.getOrNull()

    fun sendSelectableItems(items: List<SelectableDeviceItem>): Boolean {
        if (items.isEmpty()) return false
        val mode = _uiState.value.channelMode
        if (mode == AndroidChannelMode.LAN_V2_DIRECT) {
            sendItemsOverLan2(items)
            return true
        }
        if (mode != AndroidChannelMode.LAN_WEBRTC && mode != AndroidChannelMode.RELAY_ZERO_DISK) {
            if (_uiState.value.offlineLanUrl != null) {
                scope.launch {
                    items.forEach { item ->
                        mountItemToOfflineLan(item)
                    }
                }
                return true
            }
            _uiState.update { it.copy(statusMessage = "请先扫码连电脑桌面端、配对网页，或开启「纯内网双向直连」后再发送文件") }
            return false
        }

        val hasSplits = items.any { it.splitFilePaths.size > 1 }
        if (hasSplits) {
            _uiState.update { it.copy(statusMessage = "正在计算完整分包安装包校验信息（零拷贝流式封装）...") }
        }
        scope.launch {
            val preparedItems = items.map { item ->
                if (item.splitFilePaths.size > 1) {
                    val splitFiles = item.splitFilePaths.map(::File)
                    val plan = runCatching { SplitApkZipStreamer.buildPlan(splitFiles) }.getOrNull()
                    if (plan != null) {
                        pendingSplitPlans[item.id] = plan
                        item.copy(sizeBytes = plan.totalBytes)
                    } else {
                        item
                    }
                } else {
                    item
                }
            }

            val transferId = "tx_${System.currentTimeMillis()}_${recordSeq.incrementAndGet()}"
            pendingSendItems[transferId] = preparedItems
            channelState.registerPendingOffer(transferId)

            // When on same-LAN WebRTC, automatically mount every item zero-copy onto OfflineLanHttpServer
            // so the paired PC browser can pull big files (e.g. 100 MB–GB APKs/videos) at 50–100+ MB/s native TCP in 1 click!
            var lanWorkbenchUrl = ""
            if (mode == AndroidChannelMode.LAN_WEBRTC) {
                val baseUrl = ensureLanTurboStarted(silent = true)
                if (!baseUrl.isNullOrBlank()) {
                    val mountedIds = preparedItems.mapNotNull { item ->
                        mountItemToOfflineLan(item, updateUiMessage = false)
                    }
                    if (mountedIds.isNotEmpty()) {
                        lanWorkbenchUrl = "$baseUrl&autodl=${mountedIds.joinToString(",")}"
                        _uiState.update {
                            it.copy(
                                offlineSharedCount = offlineServer.sharedEntryCount(),
                                offlineSharedName = preparedItems.lastOrNull()?.name
                            )
                        }
                    }
                }
            }

            val offerItems = preparedItems.mapIndexed { idx, item ->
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
                totalSize = offerItems.sumOf { it.size },
                lanWorkbenchUrl = lanWorkbenchUrl
            )
            if (!sendControlText(offerJson)) {
                pendingSendItems.remove(transferId)
                preparedItems.forEach { pendingSplitPlans.remove(it.id) }
                channelState.clearOffer(transferId)
                _uiState.update { it.copy(statusMessage = "连接通道已断开，请重新配对后再发送") }
                return@launch
            }
            _uiState.update { it.copy(statusMessage = "已发送传输请求，等待对方确认保存...") }
        }
        return true
    }

    private fun mountItemToOfflineLan(item: SelectableDeviceItem, updateUiMessage: Boolean = true): String? {
        val safeName = SafeFileNameResolver.sanitize(item.name)
        val mountedId: String? = when {
            item.splitFilePaths.size > 1 -> {
                val plan = pendingSplitPlans[item.id]
                    ?: runCatching { SplitApkZipStreamer.buildPlan(item.splitFilePaths.map(::File)) }.getOrNull()
                if (plan != null) {
                    offlineServer.addSharedStream(
                        name = safeName,
                        sizeBytes = plan.totalBytes,
                        dedupeKey = "split:${item.id}"
                    ) { SplitApkZipStreamer.openStream(plan) }
                } else {
                    null
                }
            }
            item.filePath != null -> {
                val f = File(item.filePath)
                if (f.exists()) offlineServer.addSharedFile(f) else null
            }
            item.uri != null -> {
                val uri = item.uri
                val size = if (item.sizeBytes > 0L) item.sizeBytes else queryDisplayNameAndSize(uri).second
                offlineServer.addSharedStream(
                    name = safeName,
                    sizeBytes = size,
                    dedupeKey = uri.toString()
                ) { runCatching { context.contentResolver.openInputStream(uri) }.getOrNull() }
            }
            else -> null
        }
        if (updateUiMessage && mountedId != null) {
            val count = offlineServer.sharedEntryCount()
            _uiState.update {
                it.copy(
                    offlineSharedCount = count,
                    offlineSharedName = safeName,
                    statusMessage = "已零拷贝加入纯内网下载列表（共 $count 个文件）：$safeName"
                )
            }
        }
        return mountedId
    }

    private fun sendItemsOverLan2(items: List<SelectableDeviceItem>) {
        activeSendJob?.cancel()
        activeSendJob = scope.launch {
            lan2TransferActive = true
            _uiState.update { it.copy(statusMessage = "已向电脑桌面端发送接收请求，等待电脑端确认保存...") }
            val preparedItems = items.map { item ->
                if (item.splitFilePaths.size > 1) {
                    val plan = runCatching { SplitApkZipStreamer.buildPlan(item.splitFilePaths.map(::File)) }.getOrNull()
                    if (plan != null) {
                        pendingSplitPlans[item.id] = plan
                        item.copy(sizeBytes = plan.totalBytes)
                    } else item
                } else item
            }

            val byFileId = HashMap<Int, SelectableDeviceItem>()
            val lan2Items = preparedItems.mapIndexed { idx, item ->
                val fid = idx + 1
                byFileId[fid] = item
                val safeName = SafeFileNameResolver.sanitize(item.name)
                LanV2SendItem(
                    fileId = fid,
                    relPath = safeName,
                    sizeBytes = item.sizeBytes.coerceAtLeast(0L),
                    mtimeMs = System.currentTimeMillis(),
                    openInputStream = { openSourceStream(item) }
                )
            }

            try {
                TransferForegroundService.update(context, "流匣正在千兆发送 ${lan2Items.size} 个文件", 1)
                lan2Node.sendFiles(lan2Items) { tid, fid, verified, savedRel ->
                    val sentItem = byFileId[fid] ?: return@sendFiles
                    val recId = "lan2_tx_${recordSeq.incrementAndGet()}"
                    _uiState.update { s ->
                        s.copy(
                            records = listOf(
                                TransferRecord(
                                    id = recId,
                                    name = sentItem.name,
                                    sizeBytes = sentItem.sizeBytes,
                                    direction = "千兆发出",
                                    verified = verified,
                                    savedLocation = if (verified) {
                                        "电脑已校验落盘：$savedRel"
                                    } else {
                                        "电脑校验未通过"
                                    }
                                )
                            ) + s.records
                        )
                    }
                    if (verified && endpointStore.isDeleteSourceAfterSendEnabled() &&
                        sentItem.category != PickerCategory.APPS && sentItem.uri != null
                    ) {
                        val key = "${tid}_$fid"
                        pendingDeleteAfterAck[key] = sentItem.uri
                        handleVerifiedFileAck(tid, fid, true)
                    }
                }
            } finally {
                preparedItems.forEach { pendingSplitPlans.remove(it.id) }
                lan2TransferActive = false
                refreshForegroundService()
            }
        }
    }

    fun acceptIncomingOffer() {
        val offer = _uiState.value.pendingIncomingOffer ?: return
        if (pendingLan2OfferId == offer.transferId) {
            _uiState.update {
                it.copy(
                    pendingIncomingOffer = null,
                    activeLabel = "正在千兆接收 ${offer.items.size} 个文件..."
                )
            }
            TransferForegroundService.update(context, "流匣正在千兆接收文件", 5)
            lan2Node.respondIncomingOffer(offer.transferId, accept = true)
            return
        }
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
                        rxExpectedBytes[item.fileId] = item.size.coerceAtLeast(0L)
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
            // Single unified ordered channel serializes BOTH binary chunks and FILE_DONE off libwebrtc thread
            val ch = Channel<RxEvent>(capacity = 2048)
            rxEventChannel = ch
            rxWriterJob = scope.launch(Dispatchers.IO) {
                for (ev in ch) {
                    if (!isActive) break
                    when (ev) {
                        is RxEvent.Binary -> processBinaryFrame(ev.raw)
                        is RxEvent.FileDone -> handleQueuedFileDone(ev)
                    }
                }
            }
            sendControlText(TransferProtocol.encodeFileAccept(offer.transferId, acceptedIds))
        }
    }

    fun rejectIncomingOffer() {
        val offer = _uiState.value.pendingIncomingOffer ?: return
        _uiState.update { it.copy(pendingIncomingOffer = null) }
        if (pendingLan2OfferId == offer.transferId) {
            pendingLan2OfferId = null
            lan2Node.respondIncomingOffer(offer.transferId, accept = false)
            return
        }
        sendControlText(TransferProtocol.encodeFileReject(offer.transferId, "手机端已拒绝接收"))
    }

    fun sendTextMessage(text: String): Boolean {
        val clean = text.trim()
        if (clean.isEmpty()) return false
        val mode = _uiState.value.channelMode
        if (mode == AndroidChannelMode.LAN_V2_DIRECT) {
            scope.launch {
                val ok = lan2Node.sendClipboard(clean)
                _uiState.update {
                    if (ok) {
                        it.copy(
                            receivedTextMessages = listOf("我发出（桌面端）" to clean) + it.receivedTextMessages,
                            statusMessage = "已千兆直传同步到电脑桌面端剪贴板"
                        )
                    } else {
                        it.copy(statusMessage = "发送失败：电脑桌面端连接已断开")
                    }
                }
            }
            return true
        }
        if (mode == AndroidChannelMode.LAN_WEBRTC || mode == AndroidChannelMode.RELAY_ZERO_DISK) {
            val json = TransferProtocol.encodeTextMessage("txt_${System.currentTimeMillis()}", clean, System.currentTimeMillis())
            return if (sendControlText(json)) {
                _uiState.update { it.copy(receivedTextMessages = listOf("我发出" to clean) + it.receivedTextMessages) }
                true
            } else {
                _uiState.update { it.copy(statusMessage = "消息发送失败：通道已断开，请重新配对") }
                false
            }
        }
        if (_uiState.value.offlineLanUrl != null) {
            offlineServer.postPhoneMessage(clean)
            _uiState.update {
                it.copy(
                    receivedTextMessages = listOf("纯内网发出" to clean) + it.receivedTextMessages,
                    statusMessage = "已推送至纯内网网页剪贴板（电脑端 3 秒内自动同步）"
                )
            }
            return true
        }
        _uiState.update { it.copy(statusMessage = "请先配对电脑或开启纯内网直连后再发送文字") }
        return false
    }

    private fun ensureLanTurboStarted(silent: Boolean): String? {
        val existing = _uiState.value.offlineLanUrl
        if (!existing.isNullOrBlank()) return existing
        val url = runCatching { offlineServer.start(null) }.getOrNull() ?: return null
        TransferForegroundService.update(context, "流匣千兆纯内网直连保活中（0 流量）", 0)
        _uiState.update {
            it.copy(
                offlineLanUrl = url,
                offlineSharedCount = offlineServer.sharedEntryCount(),
                statusMessage = if (silent) it.statusMessage else "千兆原生直连已自动就绪：$url"
            )
        }
        return url
    }

    /**
     * Starts (or reuses) the local Gigabit TCP LAN HTTP workbench and pushes its authenticated URL
     * to the currently paired peer over the encrypted control channel for 50-100+ MB/s big-file transfers.
     */
    fun pushLanTurboToPeer(silent: Boolean = false) {
        scope.launch {
            val mode = _uiState.value.channelMode
            if (mode != AndroidChannelMode.LAN_WEBRTC && mode != AndroidChannelMode.RELAY_ZERO_DISK) {
                if (!silent) {
                    _uiState.update { it.copy(statusMessage = "请先配对电脑网页，再推送千兆直连通道") }
                }
                return@launch
            }
            val url = ensureLanTurboStarted(silent = true)
            if (url == null) {
                if (!silent) {
                    sendControlText(TransferProtocol.encodeLanTurboInfo("", "手机未获取到局域网 Wi-Fi 地址，请确认已连 Wi-Fi"))
                    _uiState.update { it.copy(statusMessage = "开启千兆直连失败，请检查手机是否已连同一 Wi-Fi") }
                }
                return@launch
            }
            if (sendControlText(TransferProtocol.encodeLanTurboInfo(url)) && !silent) {
                _uiState.update {
                    it.copy(statusMessage = "已推送千兆原生 TCP 直连地址到电脑网页，在电脑端一键打开即可满速传大文件")
                }
            }
        }
    }

    fun toggleOfflineLanServer(sampleFile: File? = null) {
        scope.launch {
            val existing = _uiState.value.offlineLanUrl
            val vpn = offlineServer.isVpnActive()
            _uiState.update { it.copy(vpnActive = vpn) }
            if (existing != null) {
                offlineServer.stop()
                if (_uiState.value.channelMode == AndroidChannelMode.LAN_WEBRTC ||
                    _uiState.value.channelMode == AndroidChannelMode.RELAY_ZERO_DISK
                ) {
                    sendControlText(TransferProtocol.encodeLanTurboInfo("", "手机端已关闭纯内网服务"))
                }
                _uiState.update {
                    it.copy(
                        offlineLanUrl = null,
                        offlineSharedName = null,
                        offlineSharedCount = 0,
                        statusMessage = "已关闭纯内网双向直连服务"
                    )
                }
                refreshForegroundService()
            } else {
                val url = runCatching { offlineServer.start(sampleFile) }.getOrNull()
                if (url == null) {
                    _uiState.update { it.copy(statusMessage = "开启纯内网服务失败，请检查 Wi-Fi 状态后重试") }
                } else {
                    TransferForegroundService.update(context, "流匣纯内网直连保活中（0 流量）", 0)
                    val vpnHint = if (vpn) "（检测到代理/VPN 正在运行，如电脑打不开请将流匣或局域网段加入绕过）" else ""
                    _uiState.update {
                        it.copy(
                            offlineLanUrl = url,
                            offlineSharedName = sampleFile?.name,
                            offlineSharedCount = offlineServer.sharedEntryCount(),
                            statusMessage = "纯内网双向直连已开启（0 服务器流量）：电脑浏览器打开地址即可双向传文件$vpnHint"
                        )
                    }
                    flushQueuedExternalSharesIfReady()
                }
            }
        }
    }

    /** Zero-copy URI mounting onto OfflineLanHttpServer (never duplicates 500 MB files into cacheDir). */
    fun shareUriOverOfflineLan(uri: Uri) {
        scope.launch {
            val (name, size) = queryDisplayNameAndSize(uri)
            val safeName = SafeFileNameResolver.sanitize(name)
            val readable = runCatching {
                context.contentResolver.openInputStream(uri)?.use { true } ?: false
            }.getOrDefault(false)
            if (!readable) {
                _uiState.update { it.copy(statusMessage = "无法读取要离线分享的文件") }
                return@launch
            }
            if (_uiState.value.offlineLanUrl == null) {
                val url = runCatching { offlineServer.start(null) }.getOrNull()
                if (url == null) {
                    _uiState.update { it.copy(statusMessage = "开启纯内网服务失败，请检查 Wi-Fi 后重试") }
                    return@launch
                }
                TransferForegroundService.update(context, "流匣纯内网直连保活中（0 流量）", 0)
                _uiState.update { it.copy(offlineLanUrl = url) }
            }
            offlineServer.addSharedStream(
                name = safeName,
                sizeBytes = size,
                dedupeKey = uri.toString()
            ) { runCatching { context.contentResolver.openInputStream(uri) }.getOrNull() }
            val count = offlineServer.sharedEntryCount()
            _uiState.update {
                it.copy(
                    offlineSharedName = safeName,
                    offlineSharedCount = count,
                    statusMessage = "已零拷贝加入纯内网下载列表（共 $count 个文件）：$safeName"
                )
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

    private fun refreshForegroundService() {
        val hasOffline = _uiState.value.offlineLanUrl != null
        val hasSend = activeSendJob?.isActive == true
        val hasRecv = synchronized(rxWriteLock) { rxStreams.isNotEmpty() }
        if (!hasOffline && !hasSend && !hasRecv && !lan2TransferActive) {
            TransferForegroundService.stop(context)
            // If a background transfer just finished while app is not in foreground, release WS so Admin shows offline immediately
            if (!foregroundActive.get() && signalingConnected.get() && !lan2Node.isConnected()) {
                sendOfflineAndPauseSignaling()
            }
        } else if (hasOffline && !hasSend && !hasRecv && !lan2TransferActive) {
            TransferForegroundService.update(context, "流匣纯内网直连保活中（0 流量）", 0)
        }
    }

    private fun disconnectSessionInternal(stopOfflineLan: Boolean, statusHint: String?) {
        iceTimeoutJob?.cancel()
        activeSendJob?.cancel()
        activeSendJob = null
        activeSendTransferId = ""
        val rtc = webRtcEngine
        val relay = relayEngine
        webRtcEngine = null
        webRtcSessionId = ""
        relayEngine = null
        relayCrypto = null
        relayWsOpen = false
        relayApprovedForCurrentSession = false
        pendingRemoteJwk = null
        pendingRemoteOffer = null
        synchronized(pendingIceLock) { pendingRemoteIce.clear() }
        currentSessionId = ""
        currentRelayToken = ""
        // CRITICAL: Close rxEventChannel FIRST to unblock any libwebrtc observer thread in enqueueRxEvent
        // before calling rtc?.close() / pc.dispose() — prevents native libwebrtc deadlock / ANR!
        closeAllRxStreams()
        rtc?.close()
        relay?.close()
        if (stopOfflineLan) {
            offlineServer.stop()
        }
        pendingLan2OfferId = null
        lan2TransferActive = false
        if (lan2Node.isConnected()) {
            lan2Node.disconnect(statusHint ?: "已断开电脑桌面端连接")
        }
        pendingSendItems.clear()
        pendingSplitPlans.clear()
        pendingDeleteAfterAck.clear()
        sentRecordIds.clear()
        if (endpointStore.isAutoCleanTempEnabled()) {
            cleanTransferOwnedTempFiles(keepOfflineShares = !stopOfflineLan)
        }
        _uiState.update {
            it.copy(
                channelMode = AndroidChannelMode.IDLE,
                remotePeerName = "",
                pendingLan2Sas = null,
                pendingIncomingOffer = null,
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
        refreshForegroundService()
    }

    fun close() {
        lan2Discovery.stop()
        lan2Node.shutdown()
        signalClient.disconnect()
        CoroutineScope(Dispatchers.IO).launch {
            disconnectSessionInternal(stopOfflineLan = true, statusHint = null)
        }
        scope.cancel()
    }

    private fun cleanTransferOwnedTempFiles(keepOfflineShares: Boolean) {
        val activeOffline = if (keepOfflineShares) {
            offlineServer.listSharedFiles().map { it.absolutePath }.toSet()
        } else {
            emptySet()
        }
        val queuedStaged = synchronized(queuedShareLock) {
            queuedExternalShares.mapNotNull { it.filePath }.toSet()
        }
        runCatching {
            cacheGovernance.transferCacheDir.listFiles()?.forEach { f ->
                if (f.name.startsWith("liuxia-update-")) return@forEach
                if (f.absolutePath in activeOffline) return@forEach
                if (f.absolutePath in queuedStaged) return@forEach
                f.deleteRecursively()
            }
        }
    }

    private fun handleSignalMessage(msg: JSONObject) {
        val msgSid = msg.optString("sessionId", "")
        when (msg.optString("type")) {
            "WELCOME" -> {
                signalingConnected.set(true)
                reconnectBackoffMs = 2_000L
                autoReconnectJob?.cancel()
                autoReconnectJob = null
                _uiState.update { it.copy(myPairCode = msg.optString("pairCode", "")) }
                _wsConnectedTick.update { it + 1L }
                welcomeSignal.complete(Unit)
            }
            "ANNOUNCEMENTS_SYNC" -> {
                val parsed = RealtimePushParser.parseAnnouncementsPayload(
                    payload = msg.optJSONObject("payload"),
                    appVersion = appVersionName
                )
                _liveAnnouncements.value = parsed
            }
            "RELEASE_SYNC" -> {
                _releaseUpdateTick.update { it + 1L }
            }
            "REMOTE_COMMAND" -> {
                RealtimePushParser.parseRemoteCommand(msg.optJSONObject("payload"))?.let { cmd ->
                    _remoteCommands.tryEmit(cmd)
                }
            }
            "PAIR_REJECT" -> {
                _uiState.update { it.copy(statusMessage = msg.optString("message", "对方拒绝了配对请求")) }
            }
            "PAIR_CODE_UPDATED" -> {
                _uiState.update { it.copy(myPairCode = msg.optString("pairCode", "")) }
            }
            "PEERS" -> {
                val trustedKeys = endpointStore.getTrustedPeerKeys()
                val arr = msg.optJSONArray("peers")
                peersById.clear()
                val list = buildList {
                    if (arr != null) {
                        for (i in 0 until arr.length()) {
                            val o = arr.getJSONObject(i)
                            val pid = o.getString("peerId")
                            val cKey = o.optString("clientKey", "")
                            val item = PeerItem(
                                peerId = pid,
                                name = o.optString("name", "在线设备"),
                                deviceType = o.optString("deviceType", "desktop"),
                                clientKey = cKey,
                                trusted = cKey.isNotBlank() && cKey in trustedKeys
                            )
                            peersById[pid] = item
                            add(item)
                        }
                    }
                }
                _uiState.update { it.copy(peers = list) }
            }
            "PAIR_REQUEST" -> {
                val fromId = msg.getString("fromPeerId")
                val fromName = msg.optString("fromName", "电脑网页端")
                val known = peersById[fromId]
                val cKey = known?.clientKey.orEmpty()
                if (endpointStore.isAutoAcceptTrustedEnabled() && cKey.isNotBlank() && cKey in endpointStore.getTrustedPeerKeys()) {
                    signalClient.send(JSONObject().apply {
                        put("type", "PAIR_ACCEPT")
                        put("targetPeer", fromId)
                    })
                    _uiState.update { it.copy(statusMessage = "已自动同意常用设备「$fromName」的局域网连接") }
                } else {
                    _uiState.update {
                        it.copy(
                            incomingPairRequest = PairRequestBanner(
                                fromPeerId = fromId,
                                fromName = fromName,
                                fromClientKey = cKey
                            )
                        )
                    }
                }
            }
            "PAIR_ESTABLISHED" -> {
                val sid = msg.getString("sessionId")
                currentSessionId = sid
                currentRelayToken = msg.getString("relayToken")
                remotePeerId = msg.getString("targetPeer")
                peersById[remotePeerId]?.clientKey?.takeIf { it.isNotBlank() }?.let {
                    endpointStore.addTrustedPeerKey(it)
                }
                val remoteName = msg.optString("fromName", "电脑网页端")
                val initiator = msg.optBoolean("initiator", false)
                // Dispatch off OkHttp's WebSocket reader thread so pc.dispose()/setup never blocks signaling
                scope.launch { startSession(sid, remoteName, initiator) }
            }
            "SDP_OFFER" -> msg.optJSONObject("payload")?.let { offer ->
                val rtc = webRtcEngine
                if (rtc != null && webRtcSessionId == msgSid) {
                    rtc.onRemoteOffer(offer)
                } else {
                    pendingRemoteOffer = msgSid to offer
                }
            }
            "SDP_ANSWER" -> msg.optJSONObject("payload")?.let { ans ->
                val rtc = webRtcEngine
                if (rtc != null && webRtcSessionId == msgSid) {
                    rtc.onRemoteAnswer(ans)
                }
            }
            "ICE_CANDIDATE" -> msg.optJSONObject("payload")?.let { cand ->
                val rtc = webRtcEngine
                if (rtc != null && webRtcSessionId == msgSid) {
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
            "RELAY_FALLBACK" -> {
                if (_uiState.value.strictLanOnly && !relayApprovedForCurrentSession) {
                    iceTimeoutJob?.cancel()
                    _uiState.update {
                        it.copy(
                            channelMode = AndroidChannelMode.LAN_FAILED,
                            statusMessage = "对方请求切换跨网中继，但本机已开启「严格仅局域网直连」已自动拦截（0 服务器流量）。如需跨网请手动点击「临时跨网转发」。"
                        )
                    }
                } else {
                    activateRelayFallback(notifyPeer = false)
                }
            }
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
            flushQueuedExternalSharesIfReady()
        }
    }

    private fun startSession(sessionId: String, remoteName: String, initiator: Boolean) {
        iceTimeoutJob?.cancel()
        activeSendJob?.cancel()
        activeSendJob = null
        activeSendTransferId = ""
        // Close rxEventChannel BEFORE closing WebRTC/Relay to prevent native observer deadlock
        closeAllRxStreams()
        webRtcEngine?.close()
        relayEngine?.close()
        webRtcEngine = null
        relayEngine = null
        relayApprovedForCurrentSession = false
        pendingSendItems.clear()
        pendingSplitPlans.clear()
        pendingDeleteAfterAck.clear()
        sentRecordIds.clear()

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
                pendingIncomingOffer = null,
                activeProgress = 0f,
                activeLabel = "",
                activeSpeedBps = 0L,
                serverRelayBytes = 0L,
                statusMessage = null
            )
        }

        val transportListener = object : DataTransportListener {
            override fun onChannelOpen() {
                channelState.onP2pConnected()
                iceTimeoutJob?.cancel()
                CrashLogStore.logEvent(context, "transfer", "INFO", "WebRTC 局域网 4 通道并发直连已建立（0 服务器流量）")
                _uiState.update {
                    it.copy(
                        channelMode = AndroidChannelMode.LAN_WEBRTC,
                        serverRelayBytes = 0L,
                        statusMessage = "已建立局域网直连并自动就绪千兆原生 TCP 通道（0 服务器流量）"
                    )
                }
                // Auto-start & push native Gigabit TCP workbench URL right on LAN connect (zero extra clicks!)
                pushLanTurboToPeer(silent = true)
                flushQueuedExternalSharesIfReady()
            }
            override fun onTextFrame(text: String) = handleAppControl(text)
            override fun onBinaryFrame(bytes: ByteArray) = handleBinaryFrame(bytes)
            override fun onDisconnected(reason: String) {
                scope.launch {
                    if (reason == "ICE_FAILED" && _uiState.value.channelMode == AndroidChannelMode.CONNECTING) {
                        handleLanFailure()
                    } else if (currentSessionId == sessionId) {
                        disconnectSessionInternal(
                            stopOfflineLan = false,
                            statusHint = if (reason == "ICE_FAILED") {
                                "局域网直连已中断，请重新配对或改用「纯内网双向传」"
                            } else {
                                "对方已断开连接，可重新配对或使用纯内网直连"
                            }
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
        runCatching {
            // Initialize peerConnection BEFORE exposing webRtcEngine to the WS reader thread so early SDP_OFFER is never dropped!
            rtc.start(initiator, _uiState.value.strictLanOnly)
            webRtcEngine = rtc
            webRtcSessionId = sessionId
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
            runCatching { rtc.close() }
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
        if (_uiState.value.strictLanOnly && !relayApprovedForCurrentSession) {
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
        closeAllRxStreams()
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

        val sessionIdSnapshot = currentSessionId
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
                    val hint = if (reason.contains("403")) {
                        "服务端管理员已关闭跨网中继总闸，请改用同局域网直连或纯内网双向传"
                    } else {
                        "转发通道已关闭：$reason"
                    }
                    scope.launch {
                        if (currentSessionId == sessionIdSnapshot || relayEngine != null) {
                            disconnectSessionInternal(stopOfflineLan = false, statusHint = hint)
                        }
                    }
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
            is TransferProtocol.Control.LanDirectAccepted -> {
                channelState.clearOffer(ctrl.transferId)
                val items = pendingSendItems.remove(ctrl.transferId).orEmpty()
                items.forEach { pendingSplitPlans.remove(it.id) }
                val totalBytes = items.sumOf { it.sizeBytes }
                val summaryName = if (items.size == 1) items.first().name else "${items.size} 个文件"
                _uiState.update { s ->
                    s.copy(
                        statusMessage = "对方已通过千兆原生 TCP 通道满速接收：$summaryName（0 服务器流量）",
                        records = items.map { item ->
                            TransferRecord(
                                id = "${ctrl.transferId}_tcp_${recordSeq.incrementAndGet()}",
                                name = item.name,
                                sizeBytes = item.sizeBytes,
                                direction = "千兆直连发出",
                                verified = true,
                                savedLocation = "电脑端千兆原生 TCP 直存"
                            )
                        } + s.records
                    )
                }
            }
            is TransferProtocol.Control.FileReject -> {
                channelState.clearOffer(ctrl.transferId)
                pendingSendItems.remove(ctrl.transferId)?.forEach { pendingSplitPlans.remove(it.id) }
                _uiState.update { it.copy(statusMessage = ctrl.reason) }
            }
            is TransferProtocol.Control.TransferCancel -> {
                channelState.clearOffer(ctrl.transferId)
                pendingSendItems.remove(ctrl.transferId)?.forEach { pendingSplitPlans.remove(it.id) }
                val cancelledSend = ctrl.transferId.isBlank() || ctrl.transferId == activeSendTransferId
                if (cancelledSend) {
                    activeSendJob?.cancel()
                    activeSendJob = null
                    activeSendTransferId = ""
                }
                val cancelledRx = synchronized(rxWriteLock) {
                    ctrl.transferId.isBlank() || ctrl.transferId == rxTransferId
                }
                if (cancelledRx) {
                    closeAllRxStreams()
                }
                refreshForegroundService()
                if (cancelledSend || cancelledRx) {
                    _uiState.update { it.copy(statusMessage = ctrl.reason, activeLabel = "", activeProgress = 0f, activeSpeedBps = 0L) }
                }
            }
            is TransferProtocol.Control.FileDone -> {
                enqueueRxEvent(RxEvent.FileDone(ctrl.transferId, ctrl.fileId, ctrl.sha256, ctrl.totalChunks))
            }
            is TransferProtocol.Control.FileAck -> handleVerifiedFileAck(ctrl.transferId, ctrl.fileId, ctrl.verified)
            is TransferProtocol.Control.TextMessage -> {
                _uiState.update { it.copy(receivedTextMessages = listOf("对方发来" to ctrl.text) + it.receivedTextMessages) }
            }
            is TransferProtocol.Control.RequestLanTurbo -> {
                pushLanTurboToPeer()
            }
            is TransferProtocol.Control.LanTurboInfo -> {
                if (ctrl.url.isNotBlank()) {
                    _uiState.update { it.copy(statusMessage = "对方已开启千兆原生直连：${ctrl.url}") }
                }
            }
            is TransferProtocol.Control.Unknown -> Unit
        }
    }

    private fun handleVerifiedFileAck(transferId: String, fileId: Int, verified: Boolean) {
        val key = "${transferId}_$fileId"
        val recId = sentRecordIds.remove(key)
        if (recId != null) {
            _uiState.update { s ->
                s.copy(
                    records = s.records.map { rec ->
                        if (rec.id == recId) {
                            rec.copy(
                                verified = verified,
                                savedLocation = if (verified) "对方已完整接收并校验通过" else "对方校验异常（建议重发）"
                            )
                        } else {
                            rec
                        }
                    },
                    statusMessage = if (!verified) "警告：对方反馈文件完整性校验未通过，建议改用「纯内网双向传」重发" else s.statusMessage
                )
            }
        }
        val uri = pendingDeleteAfterAck.remove(key) ?: return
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

        val prevSendId = activeSendTransferId
        if (prevSendId.isNotEmpty() && prevSendId != transferId && activeSendJob?.isActive == true) {
            activeSendJob?.cancel()
            sendControlText(TransferProtocol.encodeTransferCancel(prevSendId, "已开始新的传输任务"))
        } else {
            activeSendJob?.cancel()
        }
        activeSendTransferId = transferId
        activeSendJob = scope.launch {
            var aborted = false
            var abortReason = "发送中断：通道已断开"
            try {
                TransferForegroundService.update(context, "流匣正在发送 ${items.size} 个文件", 1)
                for ((idx, item) in items.withIndex()) {
                    if (!isActive) {
                        aborted = true
                        break
                    }
                    val fileId = idx + 1
                    if (fileId !in acceptedIds) {
                        pendingSplitPlans.remove(item.id)
                        continue
                    }
                    val sourceStream = openSourceStream(item)
                    if (sourceStream == null) {
                        pendingSplitPlans.remove(item.id)
                        aborted = true
                        abortReason = "无法读取源文件：${item.name}"
                        break
                    }

                    val isLanRtc = _uiState.value.channelMode == AndroidChannelMode.LAN_WEBRTC
                    if (isLanRtc && webRtcEngine?.getOpenBulkLanes().isNullOrEmpty()) {
                        runCatching { sourceStream.close() }
                        aborted = true
                        break
                    }

                    val md = MessageDigest.getInstance("SHA-256")
                    var sent = 0L
                    var chunkIndex = 0
                    val startMs = System.currentTimeMillis()
                    var lastUiUpdateMs = 0L
                    val usedLanes = HashSet<DataChannel>()

                    coroutineScope {
                        val frameChannel = Channel<Pair<ByteArray, Int>>(capacity = 256)
                        val producer = launch(Dispatchers.IO) {
                            try {
                                sourceStream.use { input ->
                                    while (isActive) {
                                        val buf = ByteArray(TransferFrameCodec.HEADER_BYTES + TransferFrameCodec.DEFAULT_CHUNK_SIZE)
                                        var filled = 0
                                        while (filled < TransferFrameCodec.DEFAULT_CHUNK_SIZE) {
                                            val n = input.read(
                                                buf,
                                                TransferFrameCodec.HEADER_BYTES + filled,
                                                TransferFrameCodec.DEFAULT_CHUNK_SIZE - filled
                                            )
                                            if (n <= 0) break
                                            filled += n
                                        }
                                        if (filled <= 0) break
                                        val frame = if (filled == TransferFrameCodec.DEFAULT_CHUNK_SIZE) {
                                            buf
                                        } else {
                                            buf.copyOf(TransferFrameCodec.HEADER_BYTES + filled)
                                        }
                                        md.update(frame, TransferFrameCodec.HEADER_BYTES, filled)
                                        TransferFrameCodec.writeHeader(frame, tHash, fileId, chunkIndex++)
                                        frameChannel.send(frame to filled)
                                    }
                                }
                            } finally {
                                frameChannel.close()
                            }
                        }

                        for ((frame, payloadLen) in frameChannel) {
                            if (!isActive) {
                                aborted = true
                                producer.cancel()
                                break
                            }
                            if (isLanRtc) {
                                val used = webRtcEngine?.sendBinaryStriped(frame)
                                if (used == null) {
                                    aborted = true
                                    producer.cancel()
                                    break
                                }
                                usedLanes.add(used)
                            } else if (!sendBinaryBytes(frame, null)) {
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
                    pendingSplitPlans.remove(item.id)
                    if (aborted) break

                    // Drain ALL used SCTP lanes to 0 before emitting FILE_DONE on the ordered control lane
                    if (isLanRtc && webRtcEngine?.waitUntilAllLanesDrained(usedLanes, 30_000L) != true) {
                        aborted = true
                        break
                    }

                    val shaHex = md.digest().joinToString("") { "%02x".format(it) }
                    if (endpointStore.isDeleteSourceAfterSendEnabled() && item.category != PickerCategory.APPS) {
                        item.uri?.let { pendingDeleteAfterAck["${transferId}_$fileId"] = it }
                    }
                    if (!sendControlText(TransferProtocol.encodeFileDone(transferId, fileId, shaHex, chunkIndex))) {
                        aborted = true
                        break
                    }

                    val recId = "${transferId}_${fileId}_${recordSeq.incrementAndGet()}"
                    sentRecordIds["${transferId}_$fileId"] = recId
                    _uiState.update {
                        it.copy(
                            records = listOf(
                                TransferRecord(
                                    id = recId,
                                    name = item.name,
                                    sizeBytes = sent,
                                    direction = "已发送",
                                    verified = true,
                                    savedLocation = "已送达，等待对方完整性确认"
                                )
                            ) + it.records
                        )
                    }
                }

                if (aborted) {
                    sendControlText(TransferProtocol.encodeTransferCancel(transferId, abortReason))
                    _uiState.update {
                        it.copy(
                            activeProgress = 0f,
                            activeLabel = "",
                            activeSpeedBps = 0L,
                            statusMessage = "$abortReason，请重新配对或改用「纯内网双向传」"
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
                val msg = "发送失败：${t.message ?: "请检查连接"}"
                sendControlText(TransferProtocol.encodeTransferCancel(transferId, msg))
                _uiState.update {
                    it.copy(
                        activeProgress = 0f,
                        activeLabel = "",
                        activeSpeedBps = 0L,
                        statusMessage = msg
                    )
                }
            } finally {
                items.forEach { pendingSplitPlans.remove(it.id) }
                if (activeSendTransferId == transferId) {
                    activeSendTransferId = ""
                }
                refreshForegroundService()
            }
        }
    }

    private fun enqueueRxEvent(event: RxEvent) {
        val ch = rxEventChannel
        if (ch != null) {
            val res = ch.trySend(event)
            if (res.isFailure && !res.isClosed) {
                runCatching { runBlocking { ch.send(event) } }
            }
            return
        }
        when (event) {
            is RxEvent.Binary -> processBinaryFrame(event.raw)
            is RxEvent.FileDone -> handleQueuedFileDone(event)
        }
    }

    private fun handleBinaryFrame(raw: ByteArray) {
        enqueueRxEvent(RxEvent.Binary(raw))
    }

    private fun handleQueuedFileDone(done: RxEvent.FileDone) {
        if (done.transferId.isNotEmpty() && rxTransferId.isNotEmpty() && done.transferId != rxTransferId) return
        val readyToFinalize = synchronized(rxWriteLock) {
            if (!rxStreams.containsKey(done.fileId)) return
            val nextIdx = rxNextChunkIndex[done.fileId] ?: 0
            if (done.totalChunks > 0 && nextIdx < done.totalChunks) {
                rxDeferredDone[done.fileId] = done.expectedSha to done.totalChunks
                false
            } else {
                true
            }
        }
        if (readyToFinalize) {
            finalizeReceivedFile(done.fileId, done.expectedSha)
        }
    }

    private fun processBinaryFrame(raw: ByteArray) {
        if (raw.size < TransferFrameCodec.HEADER_BYTES) return
        val transferHash = TransferFrameCodec.readIntBE(raw, 0)
        if (transferHash != rxTransferHash) return
        val fileId = TransferFrameCodec.readIntBE(raw, 4)
        val chunkIndex = TransferFrameCodec.readIntBE(raw, 8)

        var deferredShaToFinalize: String? = null
        var updatedTotal = 0L
        var wroteAny = false
        var fatalError: String? = null

        synchronized(rxWriteLock) {
            val os = rxStreams[fileId] ?: return
            val pending = rxPendingChunks.getOrPut(fileId) { HashMap() }
            pending[chunkIndex] = raw

            var nextIdx = rxNextChunkIndex[fileId] ?: 0
            val digest = rxDigests[fileId]
            var added = 0L
            try {
                while (true) {
                    val queuedRaw = pending.remove(nextIdx) ?: break
                    val payloadLen = queuedRaw.size - TransferFrameCodec.HEADER_BYTES
                    if (payloadLen > 0) {
                        os.write(queuedRaw, TransferFrameCodec.HEADER_BYTES, payloadLen)
                        digest?.update(queuedRaw, TransferFrameCodec.HEADER_BYTES, payloadLen)
                        added += payloadLen
                    }
                    nextIdx++
                }
            } catch (t: Throwable) {
                fatalError = "写入本地文件失败（可能存储空间不足）：${t.message ?: "IO 错误"}"
            }
            rxNextChunkIndex[fileId] = nextIdx

            if (fatalError == null && pending.size > MAX_REORDER_PENDING_CHUNKS) {
                fatalError = "分片乱序或丢包过多，已中止接收以防止文件损坏"
            }

            if (fatalError == null && added > 0L) {
                wroteAny = true
                updatedTotal = (rxBytes[fileId] ?: 0L) + added
                rxBytes[fileId] = updatedTotal
            }

            if (fatalError == null) {
                val deferred = rxDeferredDone[fileId]
                if (deferred != null && nextIdx >= deferred.second) {
                    rxDeferredDone.remove(fileId)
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
                refreshForegroundService()
                _uiState.update { it.copy(activeLabel = "", activeProgress = 0f, activeSpeedBps = 0L, statusMessage = err) }
            }
            return
        }

        if (wroteAny) {
            val expected = rxExpectedBytes[fileId] ?: 0L
            val now = System.currentTimeMillis()
            if (now - lastRxUiUpdateMs >= 120L || (expected > 0L && updatedTotal >= expected)) {
                lastRxUiUpdateMs = now
                val start = rxStartMs[fileId] ?: now
                val bps = (updatedTotal * 1000L) / maxOf(50L, now - start)
                val ratio = if (expected > 0L) (updatedTotal.toFloat() / expected).coerceIn(0f, 1f) else 0f
                val fileName = rxMeta[fileId]?.first ?: "文件"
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
            finalizeReceivedFile(fileId, sha)
        }
    }

    private fun finalizeReceivedFile(fileId: Int, expectedSha: String) {
        val os: OutputStream?
        val actualSha: String
        val meta: Pair<String, String>
        val size: Long
        val expectedSize: Long
        val allDone: Boolean
        val tidSnapshot: String
        synchronized(rxWriteLock) {
            tidSnapshot = rxTransferId
            os = rxStreams.remove(fileId)
            runCatching { os?.flush(); os?.close() }
            actualSha = rxDigests.remove(fileId)?.digest()?.joinToString("") { "%02x".format(it) }.orEmpty()
            meta = rxMeta.remove(fileId) ?: ("已接收文件" to "")
            size = rxBytes.remove(fileId) ?: 0L
            expectedSize = rxExpectedBytes.remove(fileId) ?: -1L
            rxStartMs.remove(fileId)
            rxPendingChunks.remove(fileId)
            rxNextChunkIndex.remove(fileId)
            rxDeferredDone.remove(fileId)
            allDone = rxStreams.isEmpty()
        }
        val (name, ref) = meta
        val sizeOk = expectedSize < 0L || size == expectedSize
        val shaOk = expectedSha.isBlank() || expectedSha.equals(actualSha, ignoreCase = true)
        val verified = sizeOk && shaOk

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
        sendControlText(TransferProtocol.encodeFileAck(tidSnapshot, fileId, verified))

        val statusMsg = when {
            verified -> "已保存 $name（${SafeFileNames.formatBytes(size)} · 完整校验通过）"
            !sizeOk -> "$name 字节数不完整（收到 ${SafeFileNames.formatBytes(size)} / 应为 ${SafeFileNames.formatBytes(expectedSize)}），已自动清理"
            else -> "$name 哈希校验失败，已自动清理损坏文件"
        }
        _uiState.update {
            it.copy(
                activeLabel = if (allDone) "" else it.activeLabel,
                activeProgress = if (allDone) (if (verified) 1f else 0f) else it.activeProgress,
                activeSpeedBps = if (allDone) 0L else it.activeSpeedBps,
                statusMessage = statusMsg,
                records = listOf(
                    TransferRecord(
                        id = "${tidSnapshot}_${fileId}_${recordSeq.incrementAndGet()}",
                        name = name,
                        sizeBytes = size,
                        direction = "已接收",
                        verified = verified,
                        savedLocation = if (verified) _uiState.value.saveLocationLabel else "已清理不完整文件",
                        localFilePath = ref.takeIf { verified && it.startsWith("/") },
                        documentUri = ref.takeIf { verified && it.startsWith("content://") }
                    )
                ) + it.records
            )
        }
        if (allDone) {
            rxEventChannel?.close()
            rxEventChannel = null
            rxTransferId = ""
            refreshForegroundService()
            if (endpointStore.isAutoCleanTempEnabled()) {
                cleanTransferOwnedTempFiles(keepOfflineShares = _uiState.value.offlineLanUrl != null)
            }
        }
    }

    private fun closeAllRxStreams() {
        rxEventChannel?.close()
        rxEventChannel = null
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
            rxTransferId = ""
        }
    }

    private fun sendControlText(text: String): Boolean {
        return when (_uiState.value.channelMode) {
            AndroidChannelMode.LAN_WEBRTC -> webRtcEngine?.sendText(text) == true
            AndroidChannelMode.RELAY_ZERO_DISK -> relayEngine?.sendText(text) == true
            else -> false
        }
    }

    private fun sendBinaryBytes(bytes: ByteArray, pinnedLane: DataChannel? = null): Boolean {
        return when (_uiState.value.channelMode) {
            AndroidChannelMode.LAN_WEBRTC -> webRtcEngine?.sendBinaryOnLane(pinnedLane, bytes) == true
            AndroidChannelMode.RELAY_ZERO_DISK -> relayEngine?.sendBinary(bytes) == true
            else -> false
        }
    }

    private fun openSourceStream(item: SelectableDeviceItem): InputStream? {
        val splitPlan = pendingSplitPlans[item.id]
        if (splitPlan != null) {
            return BufferedInputStream(SplitApkZipStreamer.openStream(splitPlan), 512 * 1024)
        }
        val raw = when {
            item.splitFilePaths.size > 1 -> runCatching {
                val plan = SplitApkZipStreamer.buildPlan(item.splitFilePaths.map(::File))
                SplitApkZipStreamer.openStream(plan)
            }.getOrNull()
            item.filePath != null -> runCatching { File(item.filePath).inputStream() }.getOrNull()
            item.uri != null -> runCatching { context.contentResolver.openInputStream(item.uri) }.getOrNull()
            else -> null
        } ?: return null
        return BufferedInputStream(raw, 512 * 1024)
    }

    private fun openTargetOutputStream(safeName: String, mime: String): Pair<OutputStream?, String> {
        val safeMime = mime.ifBlank { "application/octet-stream" }
        val ext = safeName.substringAfterLast('.', "").lowercase()
        val systemRecognizedMime = ext.isNotEmpty() &&
            MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) != null
        val treeUriStr = endpointStore.getSaveTreeUri()
        if (!treeUriStr.isNullOrBlank()) {
            val safMime = if (safeMime == "application/octet-stream" || !systemRecognizedMime) "*/*" else safeMime
            val safOut = runCatching {
                val tree = DocumentFile.fromTreeUri(context, Uri.parse(treeUriStr))
                val doc = tree?.createFile(safMime, safeName)
                if (doc != null) {
                    val os = context.contentResolver.openOutputStream(doc.uri)
                    if (os != null) BufferedOutputStream(os, 512 * 1024) to doc.uri.toString() else null
                } else {
                    null
                }
            }.getOrNull()
            if (safOut != null) return safOut
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, safeName)
                // Omit MIME_TYPE for unknown/octet-stream extensions (.lxvault, .apks) so Android 11-15 never appends ".bin"
                if (safeMime != "application/octet-stream" && systemRecognizedMime) {
                    put(MediaStore.MediaColumns.MIME_TYPE, safeMime)
                }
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
        var size = -1L
        runCatching {
            context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    c.getString(0)?.let { name = it }
                    if (!c.isNull(1)) size = c.getLong(1)
                }
            }
        }
        if (size < 0L) {
            runCatching {
                context.contentResolver.openAssetFileDescriptor(uri, "r")?.use { afd ->
                    if (afd.length >= 0L) size = afd.length
                }
            }
        }
        return name to size
    }

    companion object {
        private const val MAX_REORDER_PENDING_CHUNKS = 2048
    }
}
