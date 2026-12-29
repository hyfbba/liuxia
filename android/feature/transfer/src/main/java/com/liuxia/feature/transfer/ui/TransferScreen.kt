package com.liuxia.feature.transfer.ui

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Send
import androidx.compose.material.icons.rounded.Campaign
import androidx.compose.material.icons.rounded.ChatBubbleOutline
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Devices
import androidx.compose.material.icons.rounded.FolderOpen
import androidx.compose.material.icons.rounded.LinkOff
import androidx.compose.material.icons.rounded.QrCodeScanner
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Shield
import androidx.compose.material.icons.rounded.UploadFile
import androidx.compose.material.icons.rounded.WifiTethering
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.FileProvider
import com.liuxia.core.common.LocalMediaSaver
import com.liuxia.core.common.SafeFileNames
import com.liuxia.core.network.AnnouncementDto
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.input.KeyboardType
import com.liuxia.core.ui.LocalLiuxiaDarkTheme
import com.liuxia.core.ui.LiuxiaAnnouncementBanner
import com.liuxia.core.ui.LiuxiaAnnouncementItem
import com.liuxia.core.ui.LiuxiaCardDefaults
import com.liuxia.core.ui.LiuxiaColors
import com.liuxia.core.ui.LiuxiaFeedbackBanner
import com.liuxia.core.ui.LiuxiaHeroCard
import com.liuxia.core.ui.LiuxiaHeroTone
import com.liuxia.core.ui.LiuxiaOutlineButton
import com.liuxia.core.ui.LiuxiaPageHeader
import com.liuxia.core.ui.LiuxiaPrimaryButton
import com.liuxia.core.ui.LiuxiaSectionCard
import com.liuxia.core.ui.LiuxiaStatusPill
import com.liuxia.core.ui.LiuxiaSwitchRow
import com.liuxia.core.ui.LiuxiaTextField
import com.liuxia.feature.transfer.engine.AndroidChannelMode
import com.liuxia.feature.transfer.engine.TransferCoordinator

@Composable
fun TransferScreen(
    coordinator: TransferCoordinator,
    pendingShareUris: List<Uri>,
    onConsumePendingShares: () -> Unit,
    onOpenQrScanner: () -> Unit,
    contentPadding: PaddingValues,
    announcements: List<AnnouncementDto> = emptyList(),
    onOpenAnnouncements: () -> Unit = {},
    isActiveTab: Boolean = true,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val state by coordinator.uiState.collectAsState()
    var pairCodeInput by rememberSaveable { mutableStateOf("") }
    var textDraft by rememberSaveable { mutableStateOf("") }
    var confirmDeleteSourceDialog by remember { mutableStateOf(false) }
    var copyFeedback by remember { mutableStateOf<String?>(null) }
    var mediaPermTick by remember { mutableIntStateOf(0) }
    var permsRequestedOnce by rememberSaveable { mutableStateOf(false) }

    val safTreeLauncher = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
        if (uri != null) {
            val persisted = runCatching {
                context.contentResolver.takePersistableUriPermission(
                    uri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                )
                true
            }.getOrDefault(false)
            if (persisted) {
                coordinator.updateSaveTreeUri(uri)
                copyFeedback = "默认接收目录已更新"
            } else {
                copyFeedback = "该目录不支持长期写入授权，已保留默认保存位置"
            }
        }
    }

    val multiFileLauncher = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (uris.isNotEmpty()) coordinator.sendExternalUris(uris)
    }

    val offlineSharePicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) coordinator.shareUriOverOfflineLan(uri)
    }

    val mediaPermissionLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { _ ->
        mediaPermTick++
    }

    val allFilesAccessLauncher = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { _ ->
        mediaPermTick++
    }

    val mediaDeleteLauncher = rememberLauncherForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { _ ->
        coordinator.consumePendingMediaDeleteIntent()
    }

    LaunchedEffect(Unit) {
        if (!permsRequestedOnce) {
            permsRequestedOnce = true
            val perms = buildList {
                if (Build.VERSION.SDK_INT >= 37) {
                    add("android.permission.ACCESS_LOCAL_NETWORK")
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                    add(Manifest.permission.READ_MEDIA_IMAGES)
                    add(Manifest.permission.READ_MEDIA_VIDEO)
                    add(Manifest.permission.READ_MEDIA_AUDIO)
                    add(Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)
                    add(Manifest.permission.POST_NOTIFICATIONS)
                } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    add(Manifest.permission.READ_MEDIA_IMAGES)
                    add(Manifest.permission.READ_MEDIA_VIDEO)
                    add(Manifest.permission.READ_MEDIA_AUDIO)
                    add(Manifest.permission.POST_NOTIFICATIONS)
                } else {
                    add(Manifest.permission.READ_EXTERNAL_STORAGE)
                    if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.P) {
                        add(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                    }
                }
            }
            mediaPermissionLauncher.launch(perms.toTypedArray())
        }
        coordinator.connectSignalingIfNeeded()
    }

    LaunchedEffect(state.pendingMediaDeleteIntent) {
        val pi = state.pendingMediaDeleteIntent ?: return@LaunchedEffect
        runCatching {
            mediaDeleteLauncher.launch(IntentSenderRequest.Builder(pi.intentSender).build())
        }.onFailure {
            coordinator.consumePendingMediaDeleteIntent()
        }
    }

    LaunchedEffect(pendingShareUris) {
        if (pendingShareUris.isNotEmpty()) {
            coordinator.sendExternalUris(pendingShareUris)
            onConsumePendingShares()
        }
    }

    val isConnected = state.channelMode == AndroidChannelMode.LAN_V2_DIRECT ||
        state.channelMode == AndroidChannelMode.LAN_WEBRTC ||
        state.channelMode == AndroidChannelMode.RELAY_ZERO_DISK

    LazyColumn(
        modifier = modifier
            .fillMaxSize()
            .imePadding(),
        contentPadding = contentPadding,
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        // Editorial Page Header
        item {
            val isDark = LocalLiuxiaDarkTheme.current
            val warningInk = if (isDark) Color(0xFFFBBF24) else LiuxiaColors.Warning
            LiuxiaPageHeader(
                title = "跨端快传",
                subtitle = "默认局域网直连，不消耗云服务器流量",
                trailing = {
                    LiuxiaStatusPill(
                        text = when (state.channelMode) {
                            AndroidChannelMode.LAN_V2_DIRECT -> "桌面端千兆直连 · 0 流量"
                            AndroidChannelMode.LAN_WEBRTC -> "局域网直连 · 0 流量"
                            AndroidChannelMode.RELAY_ZERO_DISK -> "跨网转发（${SafeFileNames.formatBytes(state.serverRelayBytes)}）"
                            AndroidChannelMode.LAN_FAILED -> "已拦截服务器流量"
                            AndroidChannelMode.CONNECTING -> "协商直连中"
                            AndroidChannelMode.IDLE -> when {
                                state.offlineLanUrl != null -> "纯内网直连中"
                                state.myPairCode.isBlank() -> "连接信令中"
                                else -> "等待连接"
                            }
                        },
                        containerColor = when (state.channelMode) {
                            AndroidChannelMode.LAN_V2_DIRECT, AndroidChannelMode.LAN_WEBRTC -> MaterialTheme.colorScheme.secondaryContainer
                            AndroidChannelMode.RELAY_ZERO_DISK -> MaterialTheme.colorScheme.secondaryContainer
                            AndroidChannelMode.LAN_FAILED, AndroidChannelMode.CONNECTING -> LiuxiaColors.WarningTint
                            AndroidChannelMode.IDLE -> if (state.offlineLanUrl != null) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surfaceVariant
                        },
                        contentColor = when (state.channelMode) {
                            AndroidChannelMode.LAN_V2_DIRECT, AndroidChannelMode.LAN_WEBRTC -> MaterialTheme.colorScheme.onSecondaryContainer
                            AndroidChannelMode.RELAY_ZERO_DISK -> MaterialTheme.colorScheme.onSecondaryContainer
                            AndroidChannelMode.LAN_FAILED, AndroidChannelMode.CONNECTING -> warningInk
                            AndroidChannelMode.IDLE -> if (state.offlineLanUrl != null) MaterialTheme.colorScheme.onSecondaryContainer else MaterialTheme.colorScheme.onSurfaceVariant
                        },
                        showDot = isConnected || state.offlineLanUrl != null
                    )
                }
            )
        }

        // Smoothly animated Status / Feedback Banner
        item {
            LiuxiaFeedbackBanner(
                text = copyFeedback ?: state.statusMessage,
                onDismiss = if (copyFeedback != null) ({ copyFeedback = null }) else null
            )
        }

        // Redesigned Editorial Live Global Announcement Banner (sub-second WS synced; tap to open sheet)
        if (announcements.isNotEmpty()) {
            item {
                LiuxiaAnnouncementBanner(
                    announcements = announcements.map { ann ->
                        LiuxiaAnnouncementItem(
                            id = ann.id,
                            title = ann.title,
                            content = ann.content,
                            level = ann.level,
                            targetVersion = ann.targetVersion,
                            updatedAt = ann.updatedAt
                        )
                    },
                    onClick = onOpenAnnouncements
                )
            }
        }

        // Queued System Shares waiting for LAN connection (prevents dropping files on cold start!)
        if (state.queuedExternalShareCount > 0) {
            item {
                LiuxiaSectionCard(
                    title = "待发送系统分享（${state.queuedExternalShareCount} 个文件）",
                    subtitle = "配对电脑网页或开启「纯内网双向传」后将自动推送",
                    leadingIcon = Icons.Rounded.UploadFile,
                    trailing = {
                        TextButton(onClick = coordinator::clearQueuedExternalShares) {
                            Text("清空", color = MaterialTheme.colorScheme.error)
                        }
                    }
                ) {}
            }
        }

        // Strict-LAN Failed Opt-In Recovery Card
        if (state.channelMode == AndroidChannelMode.LAN_FAILED) {
            item {
                LiuxiaSectionCard(
                    title = "未能打通局域网直连",
                    subtitle = "已按隐私设置阻止走服务器流量。同 Wi-Fi 推荐开「纯内网双向直连」，跨网可手动启用转发",
                    leadingIcon = Icons.Rounded.WifiTethering
                ) {
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        LiuxiaPrimaryButton(
                            text = "开纯内网直连",
                            onClick = {
                                if (state.offlineLanUrl == null) coordinator.toggleOfflineLanServer()
                            },
                            modifier = Modifier.weight(1f)
                        )
                        LiuxiaOutlineButton(
                            text = "临时跨网转发",
                            onClick = coordinator::enableCrossNetworkRelayForSession,
                            modifier = Modifier.weight(1f)
                        )
                    }
                }
            }
        }

        // Incoming / Outbound LAN v2 6-Digit SAS Security Verification Card
        state.pendingLan2Sas?.let { sas ->
            item {
                LiuxiaSectionCard(
                    title = if (sas.isInbound) "电脑桌面端请求千兆直连" else "正在等待电脑端确认配对",
                    subtitle = if (sas.isInbound) {
                        "请核对「${sas.peerName}」屏幕上显示的 6 位安全核验码是否一致"
                    } else {
                        "请在「${sas.peerName}」桌面端弹窗中点击确认，核验码如下"
                    },
                    leadingIcon = Icons.Rounded.Shield
                ) {
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = MaterialTheme.colorScheme.surfaceContainer
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp, vertical = 12.dp),
                            horizontalArrangement = Arrangement.Center,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                text = sas.sas6.chunked(3).joinToString(" "),
                                fontSize = 26.sp,
                                fontWeight = FontWeight.Bold,
                                letterSpacing = 4.sp,
                                color = MaterialTheme.colorScheme.primary
                            )
                        }
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        if (sas.isInbound) {
                            LiuxiaOutlineButton(
                                text = "拒绝",
                                onClick = { coordinator.respondLan2Sas(false) },
                                modifier = Modifier.weight(1f)
                            )
                            LiuxiaPrimaryButton(
                                text = "核验码一致，允许",
                                onClick = { coordinator.respondLan2Sas(true) },
                                modifier = Modifier.weight(1.2f)
                            )
                        } else {
                            LiuxiaOutlineButton(
                                text = "取消等待",
                                onClick = { coordinator.respondLan2Sas(false) },
                                modifier = Modifier.fillMaxWidth()
                            )
                        }
                    }
                }
            }
        }

        // Incoming Pair Request Card
        state.incomingPairRequest?.let { req ->
            item {
                LiuxiaSectionCard(
                    title = "收到设备连接请求",
                    subtitle = "「${req.fromName}」请求与本机建立加密互传通道",
                    leadingIcon = Icons.Rounded.Devices
                ) {
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        LiuxiaOutlineButton(
                            text = "拒绝",
                            onClick = coordinator::rejectPairRequest,
                            modifier = Modifier.weight(1f)
                        )
                        LiuxiaPrimaryButton(
                            text = "确认连接",
                            onClick = coordinator::acceptPairRequest,
                            modifier = Modifier.weight(1f)
                        )
                    }
                }
            }
        }

        // Luminous TG Ocean / Emerald Flagship Connection Hero Card with Live Radar Pulse
        item {
            LiuxiaHeroCard(
                tone = if (isConnected || state.offlineLanUrl != null) LiuxiaHeroTone.EMERALD else LiuxiaHeroTone.OCEAN,
                showRadarPulse = isActiveTab && !isConnected
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp), modifier = Modifier.weight(1f)) {
                        Text(
                            text = when {
                                isConnected && state.remotePeerName.isNotBlank() -> "已连接 · ${state.remotePeerName}"
                                state.channelMode == AndroidChannelMode.CONNECTING && state.remotePeerName.isNotBlank() -> "正在连接 · ${state.remotePeerName}"
                                else -> "本机临时配对码"
                            },
                            color = Color.White.copy(alpha = 0.80f),
                            style = MaterialTheme.typography.labelMedium
                        )
                        if (isConnected || state.channelMode == AndroidChannelMode.CONNECTING) {
                            Text(
                                text = state.channelMode.label,
                                color = Color.White,
                                style = MaterialTheme.typography.titleMedium
                            )
                        } else {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp)
                            ) {
                                Text(
                                    text = state.myPairCode.ifBlank { "······" },
                                    color = Color.White,
                                    fontSize = 30.sp,
                                    fontWeight = FontWeight.Bold,
                                    letterSpacing = 6.sp
                                )
                                if (state.myPairCode.isNotBlank()) {
                                    IconButton(
                                        onClick = {
                                            copyToClipboard(context, "流匣配对码", state.myPairCode)
                                            copyFeedback = "已复制本机配对码 ${state.myPairCode}"
                                        },
                                        modifier = Modifier.size(34.dp)
                                    ) {
                                        Icon(
                                            imageVector = Icons.Rounded.ContentCopy,
                                            contentDescription = "复制配对码",
                                            tint = Color.White.copy(alpha = 0.85f),
                                            modifier = Modifier.size(17.dp)
                                        )
                                    }
                                }
                            }
                        }
                    }

                    if (isConnected || state.channelMode == AndroidChannelMode.CONNECTING || state.channelMode == AndroidChannelMode.LAN_FAILED) {
                        LiuxiaOutlineButton(
                            text = if (isConnected) "断开" else "取消",
                            icon = Icons.Rounded.LinkOff,
                            onClick = coordinator::disconnectSession,
                            onDarkSurface = true
                        )
                    } else {
                        IconButton(
                            onClick = { coordinator.connectSignaling() },
                            modifier = Modifier
                                .clip(CircleShape)
                                .background(Color.White.copy(alpha = 0.18f))
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.Refresh,
                                contentDescription = "重新连接信令服务",
                                tint = Color.White
                            )
                        }
                    }
                }

                // Primary hero actions on dark obsidian surface
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    if (state.channelMode == AndroidChannelMode.LAN_V2_DIRECT) {
                        LiuxiaPrimaryButton(
                            text = "发送文件给电脑",
                            icon = Icons.Rounded.UploadFile,
                            onClick = { multiFileLauncher.launch(arrayOf("*/*")) },
                            onDarkSurface = true,
                            modifier = Modifier.weight(1.15f)
                        )
                        LiuxiaOutlineButton(
                            text = "重新扫码",
                            icon = Icons.Rounded.QrCodeScanner,
                            onClick = onOpenQrScanner,
                            onDarkSurface = true,
                            modifier = Modifier.weight(0.95f)
                        )
                    } else if (isConnected) {
                        LiuxiaPrimaryButton(
                            text = "推送千兆极速直连",
                            icon = Icons.Rounded.WifiTethering,
                            onClick = { coordinator.pushLanTurboToPeer() },
                            onDarkSurface = true,
                            modifier = Modifier.weight(1.15f)
                        )
                        LiuxiaOutlineButton(
                            text = if (state.offlineLanUrl != null) "关闭纯内网" else "本机纯内网",
                            icon = Icons.Rounded.WifiTethering,
                            onClick = { coordinator.toggleOfflineLanServer() },
                            onDarkSurface = true,
                            modifier = Modifier.weight(0.95f)
                        )
                    } else {
                        LiuxiaPrimaryButton(
                            text = "扫码连电脑",
                            icon = Icons.Rounded.QrCodeScanner,
                            onClick = onOpenQrScanner,
                            onDarkSurface = true,
                            modifier = Modifier.weight(1.1f)
                        )
                        LiuxiaOutlineButton(
                            text = if (state.offlineLanUrl != null) "关闭纯内网" else "纯内网双向传",
                            icon = Icons.Rounded.WifiTethering,
                            onClick = { coordinator.toggleOfflineLanServer() },
                            onDarkSurface = true,
                            modifier = Modifier.weight(1.05f)
                        )
                    }
                }

                // Bidirectional Pure-LAN Workbench status when active
                AnimatedVisibility(visible = state.offlineLanUrl != null) {
                    Surface(
                        shape = RoundedCornerShape(16.dp),
                        color = Color.White.copy(alpha = 0.08f)
                    ) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(14.dp),
                            verticalArrangement = Arrangement.spacedBy(10.dp)
                        ) {
                            Text(
                                text = "同 Wi-Fi 电脑浏览器打开下方地址，可双向收发文件（100% 满速 · 0 服务器流量）",
                                color = Color(0xFFFAF8F5).copy(alpha = 0.76f),
                                style = MaterialTheme.typography.labelMedium
                            )
                            Text(
                                text = state.offlineLanUrl.orEmpty(),
                                color = LiuxiaColors.SageLight,
                                style = MaterialTheme.typography.bodyMedium,
                                fontWeight = FontWeight.SemiBold
                            )
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                LiuxiaOutlineButton(
                                    text = "复制地址",
                                    icon = Icons.Rounded.ContentCopy,
                                    onClick = {
                                        copyToClipboard(context, "流匣纯内网地址", state.offlineLanUrl.orEmpty())
                                        copyFeedback = "已复制纯内网双向访问地址"
                                    },
                                    onDarkSurface = true,
                                    modifier = Modifier.weight(1f)
                                )
                                LiuxiaPrimaryButton(
                                    text = if (state.offlineSharedCount > 0) "追加分享文件（${state.offlineSharedCount}）" else "添加分享文件",
                                    onClick = { offlineSharePicker.launch(arrayOf("*/*")) },
                                    onDarkSurface = true,
                                    modifier = Modifier.weight(1.15f)
                                )
                            }
                            if (state.vpnActive) {
                                Text(
                                    text = "提醒：检测到本机正在运行代理/VPN。若电脑打开上方地址超时，请在代理软件中绕过「流匣」与局域网网段，并确认系统设置已授予「本地网络」权限。",
                                    color = Color(0xFFFFD8A8),
                                    style = MaterialTheme.typography.labelMedium
                                )
                            }
                            if (state.offlineSharedName != null) {
                                Text(
                                    text = "最新挂载：${state.offlineSharedName}（下方勾选相册/应用也可直接加入）",
                                    color = Color(0xFFFAF8F5).copy(alpha = 0.72f),
                                    style = MaterialTheme.typography.labelMedium
                                )
                            }
                        }
                    }
                }
            }
        }

        // Manual 6-digit Pairing + Nearby LAN Peers Card
        if (!isConnected) {
            item {
                LiuxiaSectionCard(
                    title = "配对码或附近同网设备",
                    subtitle = "扫码或直点附近流匣桌面端实现千兆直传，也可输入网页 6 位配对码",
                    leadingIcon = Icons.Rounded.Devices
                ) {
                    if (state.lan2Peers.isNotEmpty()) {
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(
                                "附近同网桌面端（千兆直连 · 0 服务器流量）",
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.secondary,
                                fontWeight = FontWeight.SemiBold
                            )
                            state.lan2Peers.forEach { desktop ->
                                Surface(
                                    shape = RoundedCornerShape(14.dp),
                                    color = MaterialTheme.colorScheme.surfaceContainer
                                ) {
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .padding(horizontal = 14.dp, vertical = 10.dp),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically
                                    ) {
                                        Column(modifier = Modifier.weight(1f)) {
                                            Row(
                                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                                verticalAlignment = Alignment.CenterVertically
                                            ) {
                                                Text(
                                                    desktop.name,
                                                    style = MaterialTheme.typography.bodyMedium,
                                                    fontWeight = FontWeight.SemiBold
                                                )
                                                if (desktop.trusted) {
                                                    LiuxiaStatusPill(
                                                        text = "已信任电脑",
                                                        containerColor = LiuxiaColors.Success.copy(alpha = 0.14f),
                                                        contentColor = LiuxiaColors.Success
                                                    )
                                                }
                                            }
                                            Text(
                                                "${if (desktop.platform == "windows") "流匣桌面端" else desktop.platform} · ${desktop.lanIps.firstOrNull().orEmpty()}:${desktop.tcpPort}",
                                                style = MaterialTheme.typography.labelMedium,
                                                color = MaterialTheme.colorScheme.onSurfaceVariant
                                            )
                                        }
                                        LiuxiaPrimaryButton(
                                            text = if (desktop.trusted) "千兆直连" else "配对直连",
                                            onClick = { coordinator.connectLan2Peer(desktop) }
                                        )
                                    }
                                }
                            }
                        }
                    }

                    Row(
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        LiuxiaTextField(
                            value = pairCodeInput,
                            onValueChange = { pairCodeInput = it.filter(Char::isDigit).take(6) },
                            placeholder = "输入 6 位数字配对码",
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                            modifier = Modifier.weight(1f)
                        )
                        LiuxiaPrimaryButton(
                            text = "配对",
                            enabled = pairCodeInput.length == 6,
                            onClick = { coordinator.requestPairByCode(pairCodeInput) }
                        )
                    }

                    if (state.peers.isNotEmpty()) {
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(
                                "同局域网在线设备",
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                            state.peers.forEach { peer ->
                                Surface(
                                    shape = RoundedCornerShape(14.dp),
                                    color = MaterialTheme.colorScheme.surfaceContainer
                                ) {
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .padding(horizontal = 14.dp, vertical = 10.dp),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically
                                    ) {
                                        Column(modifier = Modifier.weight(1f)) {
                                            Row(
                                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                                verticalAlignment = Alignment.CenterVertically
                                            ) {
                                                Text(peer.name, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
                                                if (peer.trusted) {
                                                    LiuxiaStatusPill(
                                                        text = "常用设备",
                                                        containerColor = LiuxiaColors.Success.copy(alpha = 0.14f),
                                                        contentColor = LiuxiaColors.Success
                                                    )
                                                }
                                            }
                                            Text(
                                                if (peer.deviceType == "desktop") "电脑网页端" else "移动设备",
                                                style = MaterialTheme.typography.labelMedium,
                                                color = MaterialTheme.colorScheme.onSurfaceVariant
                                            )
                                        }
                                        LiuxiaPrimaryButton(
                                            text = if (peer.trusted) "一键重连" else "连接",
                                            onClick = { coordinator.requestPairByPeer(peer.peerId) }
                                        )
                                    }
                                }
                            }
                        }
                    }

                    LiuxiaSwitchRow(
                        title = "同网常用设备自动同意配对",
                        subtitle = "已配对过的熟人电脑再次发起同网连接时自动接受，免手动确认",
                        checked = state.autoAcceptTrusted,
                        onCheckedChange = coordinator::setAutoAcceptTrusted
                    )
                }
            }
        }

        // Incremental New Album Photo Sync Card (when paired with PC)
        if (isConnected) {
            item {
                LiuxiaSectionCard(
                    title = "增量同步手机新照片到电脑",
                    subtitle = if (state.pendingNewPhotoCount > 0) {
                        "检测到上次同步后新增 ${state.pendingNewPhotoCount} 张照片，局域网满速直传（0 服务器流量）"
                    } else {
                        "仅同步上次传输后的新增照片，不重复传旧图，彻底替代数据线"
                    },
                    leadingIcon = Icons.Rounded.UploadFile,
                    iconTint = LiuxiaColors.Azure
                ) {
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        LiuxiaPrimaryButton(
                            text = if (state.pendingNewPhotoCount > 0) "一键同步 ${state.pendingNewPhotoCount} 张新照片" else "检查并同步新增照片",
                            onClick = coordinator::syncNewPhotosToPeer,
                            modifier = Modifier.weight(1f)
                        )
                        LiuxiaOutlineButton(
                            text = "刷新",
                            onClick = coordinator::refreshPendingNewPhotoCount
                        )
                    }
                }
            }
        }

        // Active Transfer Progress with Live Speed, Smooth Animation & Cancel Button
        if (state.activeLabel.isNotBlank()) {
            item {
                val smoothProgress by animateFloatAsState(
                    targetValue = state.activeProgress.coerceIn(0f, 1f),
                    animationSpec = tween(durationMillis = 160),
                    label = "transfer_progress_anim"
                )
                val speedText = if (state.activeSpeedBps > 0L) " · ${SafeFileNames.formatBytes(state.activeSpeedBps)}/秒" else ""
                LiuxiaSectionCard(
                    title = "${state.activeLabel}$speedText",
                    trailing = {
                        TextButton(onClick = coordinator::cancelActiveTransfer) {
                            Text("取消传输", color = MaterialTheme.colorScheme.error)
                        }
                    }
                ) {
                    LinearProgressIndicator(
                        progress = { smoothProgress },
                        color = MaterialTheme.colorScheme.primary,
                        trackColor = MaterialTheme.colorScheme.surfaceVariant,
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(CircleShape)
                    )
                }
            }
        }

        // Full Device Content Picker (auto-refreshes when permissions are granted!)
        item {
            LiuxiaSectionCard(
                title = "发送手机内容与文件",
                subtitle = "支持原图、视频、音频、文档、已装应用安装包与任意目录文件",
                leadingIcon = Icons.Rounded.UploadFile,
                iconTint = LiuxiaColors.Success
            ) {
                DeviceContentPickerPanel(
                    onSendItems = coordinator::sendSelectableItems,
                    onOpenSystemSafPicker = { multiFileLauncher.launch(arrayOf("*/*")) },
                    onRequestAllFilesAccess = {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                            runCatching {
                                val intent = Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION).apply {
                                    data = Uri.parse("package:${context.packageName}")
                                }
                                allFilesAccessLauncher.launch(intent)
                            }
                        }
                    },
                    refreshTick = mediaPermTick
                )
            }
        }

        // Bidirectional Quick Text & Clipboard Sync
        item {
            LiuxiaSectionCard(
                title = "双向文字与链接快传",
                subtitle = "发往电脑或接收对方发来的文字，轻点一键复制",
                leadingIcon = Icons.Rounded.ChatBubbleOutline,
                iconTint = LiuxiaColors.Violet
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    LiuxiaTextField(
                        value = textDraft,
                        onValueChange = { textDraft = it },
                        placeholder = "输入链接、验证码或一段文字...",
                        modifier = Modifier.weight(1f)
                    )
                    LiuxiaPrimaryButton(
                        text = "发送",
                        icon = Icons.AutoMirrored.Rounded.Send,
                        enabled = textDraft.isNotBlank() && (isConnected || state.offlineLanUrl != null),
                        onClick = {
                            if (coordinator.sendTextMessage(textDraft)) {
                                textDraft = ""
                            }
                        }
                    )
                }

                if (state.receivedTextMessages.isNotEmpty()) {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        state.receivedTextMessages.take(8).forEach { (sender, content) ->
                            Surface(
                                shape = RoundedCornerShape(14.dp),
                                color = MaterialTheme.colorScheme.surfaceContainer
                            ) {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable {
                                            copyToClipboard(context, "流匣文字消息", content)
                                            copyFeedback = "已复制文字到剪贴板"
                                        }
                                        .padding(horizontal = 13.dp, vertical = 10.dp),
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                        Text(
                                            text = sender,
                                            style = MaterialTheme.typography.labelMedium,
                                            color = MaterialTheme.colorScheme.secondary
                                        )
                                        Text(
                                            text = content,
                                            style = MaterialTheme.typography.bodyMedium
                                        )
                                    }
                                    Icon(
                                        imageVector = Icons.Rounded.ContentCopy,
                                        contentDescription = "复制",
                                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                        modifier = Modifier.size(18.dp)
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }

        // Strict LAN, Save Location & Cleanup / Delete Switches
        item {
            LiuxiaSectionCard(
                title = "直连策略、保存位置与清理开关",
                subtitle = state.saveLocationLabel,
                leadingIcon = Icons.Rounded.Shield,
                iconTint = LiuxiaColors.Cyan,
                trailing = {
                    LiuxiaOutlineButton(
                        text = "改目录",
                        icon = Icons.Rounded.FolderOpen,
                        onClick = { safTreeLauncher.launch(null) }
                    )
                }
            ) {
                LiuxiaSwitchRow(
                    title = "严格仅局域网直连",
                    subtitle = "默认开启，绝不偷偷消耗云服务器流量",
                    checked = state.strictLanOnly,
                    onCheckedChange = coordinator::setStrictLanOnly
                )

                LiuxiaSwitchRow(
                    title = "传完自动释放临时缓存",
                    subtitle = "保持软件轻盈，长期使用不越用越大",
                    checked = state.autoCleanTemp,
                    onCheckedChange = coordinator::setAutoCleanTemp
                )

                LiuxiaSwitchRow(
                    title = "发送后删除本地原文件",
                    subtitle = "默认关闭，仅在对方完整性校验通过后才生效",
                    checked = state.deleteSourceAfterSend,
                    onCheckedChange = { want ->
                        if (want) confirmDeleteSourceDialog = true
                        else coordinator.setDeleteSourceAfterSend(false)
                    }
                )
            }
        }

        // Recent Transfer History with Optional Local File Deletion
        if (state.records.isNotEmpty()) {
            item {
                Text(
                    text = "最近传输记录（${state.records.size}）",
                    style = MaterialTheme.typography.titleMedium,
                    modifier = Modifier.padding(top = 4.dp, start = 4.dp)
                )
            }
            items(state.records, key = { it.id }) { rec ->
                LiuxiaSectionCard(modifier = Modifier.animateItem()) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(
                            modifier = Modifier
                                .weight(1f)
                                .padding(end = 8.dp),
                            verticalArrangement = Arrangement.spacedBy(3.dp)
                        ) {
                            Text(
                                text = "${rec.direction} · ${rec.name}",
                                style = MaterialTheme.typography.bodyMedium,
                                fontWeight = FontWeight.SemiBold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                            Text(
                                text = "${SafeFileNames.formatBytes(rec.sizeBytes)} · ${if (rec.verified) "校验通过" else "校验异常"} · ${rec.savedLocation}",
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            if (rec.verified && (rec.localFilePath != null || rec.documentUri != null)) {
                                TextButton(onClick = {
                                    val opened = openTransferRecord(context, rec.localFilePath, rec.documentUri, rec.name)
                                    if (!opened) {
                                        Toast.makeText(context, "未找到支持打开此文件的应用，请在系统下载/流匣目录查看", Toast.LENGTH_SHORT).show()
                                    }
                                }) {
                                    Text("打开", color = MaterialTheme.colorScheme.primary)
                                }
                            }
                            if (rec.localFilePath != null || rec.documentUri != null) {
                                IconButton(onClick = { coordinator.removeRecord(rec, deleteLocalFile = true) }) {
                                    Icon(
                                        imageVector = Icons.Rounded.DeleteOutline,
                                        contentDescription = "删除本地文件",
                                        tint = MaterialTheme.colorScheme.error
                                    )
                                }
                            }
                            TextButton(onClick = { coordinator.removeRecord(rec, deleteLocalFile = false) }) {
                                Text("移出", color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        }
                    }
                }
            }
        }
    }

    state.pendingIncomingOffer?.let { offer ->
        ConfirmSaveDialog(
            offer = offer,
            saveLocationLabel = state.saveLocationLabel,
            onChangeSaveLocation = { safTreeLauncher.launch(null) },
            onAccept = coordinator::acceptIncomingOffer,
            onReject = coordinator::rejectIncomingOffer
        )
    }

    if (confirmDeleteSourceDialog) {
        AlertDialog(
            onDismissRequest = { confirmDeleteSourceDialog = false },
            shape = LiuxiaCardDefaults.CardShape,
            containerColor = MaterialTheme.colorScheme.surface,
            title = { Text("确认开启发送后删除原文件？") },
            text = { Text("开启后，每当文件发送完成并通过对方完整性校验，系统将请求删除手机本地原文件（已装应用安装包除外）。") },
            dismissButton = {
                LiuxiaOutlineButton(text = "保持关闭", onClick = { confirmDeleteSourceDialog = false })
            },
            confirmButton = {
                LiuxiaPrimaryButton(
                    text = "确认开启",
                    onClick = {
                        confirmDeleteSourceDialog = false
                        coordinator.setDeleteSourceAfterSend(true)
                    }
                )
            }
        )
    }
}

private fun openTransferRecord(
    context: Context,
    localFilePath: String?,
    documentUri: String?,
    fileName: String
): Boolean = runCatching {
    val uri = when {
        !documentUri.isNullOrBlank() -> Uri.parse(documentUri)
        !localFilePath.isNullOrBlank() -> FileProvider.getUriForFile(
            context,
            "${context.packageName}.fileprovider",
            java.io.File(localFilePath)
        )
        else -> return false
    }
    val mime = LocalMediaSaver.inferMimeType(fileName)
    val intent = Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(uri, mime)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    context.startActivity(Intent.createChooser(intent, "打开文件"))
    true
}.getOrDefault(false)

private fun copyToClipboard(context: Context, label: String, text: String) {
    val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    cm.setPrimaryClip(ClipData.newPlainText(label, text))
}
