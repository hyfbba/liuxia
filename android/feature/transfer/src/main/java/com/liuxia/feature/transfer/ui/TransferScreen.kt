package com.liuxia.feature.transfer.ui

import android.Manifest
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.liuxia.core.common.SafeFileNames
import com.liuxia.core.ui.LiuxiaColors
import com.liuxia.core.ui.LiuxiaSectionCard
import com.liuxia.core.ui.LiuxiaStatusPill
import com.liuxia.feature.transfer.engine.AndroidChannelMode
import com.liuxia.feature.transfer.engine.TransferCoordinator

@Composable
fun TransferScreen(
    coordinator: TransferCoordinator,
    pendingShareUris: List<Uri>,
    onConsumePendingShares: () -> Unit,
    onOpenQrScanner: () -> Unit,
    contentPadding: PaddingValues,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val state by coordinator.uiState.collectAsState()
    var pairCodeInput by remember { mutableStateOf("") }
    var textDraft by remember { mutableStateOf("") }
    var confirmDeleteSourceDialog by remember { mutableStateOf(false) }

    val safTreeLauncher = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
        if (uri != null) {
            runCatching {
                context.contentResolver.takePersistableUriPermission(
                    uri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                )
            }
            coordinator.updateSaveTreeUri(uri)
        }
    }

    val multiFileLauncher = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (uris.isNotEmpty()) coordinator.sendExternalUris(uris)
    }

    val offlineSharePicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) coordinator.shareUriOverOfflineLan(uri)
    }

    val mediaPermissionLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { _ -> }

    val mediaDeleteLauncher = rememberLauncherForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { _ ->
        coordinator.consumePendingMediaDeleteIntent()
    }

    LaunchedEffect(Unit) {
        val perms = buildList {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                add(Manifest.permission.READ_MEDIA_IMAGES)
                add(Manifest.permission.READ_MEDIA_VIDEO)
                add(Manifest.permission.READ_MEDIA_AUDIO)
                add(Manifest.permission.POST_NOTIFICATIONS)
            } else {
                add(Manifest.permission.READ_EXTERNAL_STORAGE)
            }
        }
        mediaPermissionLauncher.launch(perms.toTypedArray())
        coordinator.connectSignaling()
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

    LazyColumn(
        modifier = modifier
            .fillMaxSize()
            .imePadding(),
        contentPadding = contentPadding,
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column {
                    Text("跨端快传", style = MaterialTheme.typography.headlineLarge)
                    Text(
                        "电脑打开官网，手机打开流匣即可局域网满速互传",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
                LiuxiaStatusPill(
                    text = if (state.channelMode == AndroidChannelMode.LAN_WEBRTC) "局域网直连"
                    else if (state.channelMode == AndroidChannelMode.RELAY_ZERO_DISK) "零落盘转发"
                    else "待配对",
                    containerColor = when (state.channelMode) {
                        AndroidChannelMode.LAN_WEBRTC -> LiuxiaColors.Success.copy(alpha = 0.12f)
                        AndroidChannelMode.RELAY_ZERO_DISK -> LiuxiaColors.BrandBlue.copy(alpha = 0.12f)
                        else -> MaterialTheme.colorScheme.surfaceVariant
                    },
                    contentColor = when (state.channelMode) {
                        AndroidChannelMode.LAN_WEBRTC -> LiuxiaColors.Success
                        AndroidChannelMode.RELAY_ZERO_DISK -> MaterialTheme.colorScheme.primary
                        else -> MaterialTheme.colorScheme.onSurfaceVariant
                    }
                )
            }
        }

        if (state.statusMessage != null) {
            item {
                LiuxiaSectionCard {
                    Text(state.statusMessage.orEmpty(), style = MaterialTheme.typography.bodyMedium)
                }
            }
        }

        if (state.incomingPairRequest != null) {
            val req = state.incomingPairRequest!!
            item {
                LiuxiaSectionCard(title = "收到设备配对请求", subtitle = "「${req.fromName}」请求建立加密互传连接") {
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        OutlinedButton(onClick = coordinator::rejectPairRequest, modifier = Modifier.weight(1f)) {
                            Text("拒绝")
                        }
                        Button(onClick = coordinator::acceptPairRequest, modifier = Modifier.weight(1f)) {
                            Text("确认连接")
                        }
                    }
                }
            }
        }

        item {
            LiuxiaSectionCard(
                title = if (state.remotePeerName.isNotBlank()) "已连接：${state.remotePeerName}" else "配对电脑或附近设备",
                subtitle = state.channelMode.label,
                trailing = {
                    if (state.remotePeerName.isNotBlank()) {
                        TextButton(onClick = coordinator::disconnectSession) { Text("断开") }
                    }
                }
            ) {
                if (state.myPairCode.isNotBlank()) {
                    Text(
                        "本机临时配对码：${state.myPairCode}",
                        style = MaterialTheme.typography.titleMedium,
                        color = MaterialTheme.colorScheme.primary
                    )
                }

                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    OutlinedTextField(
                        value = pairCodeInput,
                        onValueChange = { pairCodeInput = it.filter(Char::isDigit).take(6) },
                        label = { Text("输入电脑官网 6 位配对码") },
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                    Button(onClick = { coordinator.requestPairByCode(pairCodeInput) }) {
                        Text("配对")
                    }
                }

                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Button(onClick = onOpenQrScanner, modifier = Modifier.weight(1f)) {
                        Text("扫码连电脑官网")
                    }
                    OutlinedButton(
                        onClick = { coordinator.toggleOfflineLanServer() },
                        modifier = Modifier.weight(1f)
                    ) {
                        Text(if (state.offlineLanUrl != null) "关闭断网直连" else "纯内网直连兜底")
                    }
                }

                if (state.offlineLanUrl != null) {
                    Text(
                        "断网时电脑浏览器打开：${state.offlineLanUrl}",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.primary
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            text = state.offlineSharedName?.let { "当前挂载：$it" } ?: "尚未选择离线分享文件",
                            style = MaterialTheme.typography.labelMedium,
                            modifier = Modifier.weight(1f)
                        )
                        OutlinedButton(onClick = { offlineSharePicker.launch(arrayOf("*/*")) }) {
                            Text("选择分享文件")
                        }
                    }
                }

                if (state.peers.isNotEmpty()) {
                    Text("同局域网在线设备", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    state.peers.forEach { peer ->
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(peer.name, fontWeight = FontWeight.Medium)
                            OutlinedButton(onClick = { coordinator.requestPairByPeer(peer.peerId) }) {
                                Text("点击连接")
                            }
                        }
                    }
                }
            }
        }

        item {
            LiuxiaSectionCard(
                title = "发送手机自带内容与文件",
                subtitle = "支持相册、视频、音频、文档、已安装 APK 与任意目录文件"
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
                                context.startActivity(intent)
                            }
                        }
                    }
                )

                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    OutlinedTextField(
                        value = textDraft,
                        onValueChange = { textDraft = it },
                        label = { Text("秒发剪贴板文字/链接给电脑") },
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                    Button(
                        onClick = {
                            coordinator.sendTextMessage(textDraft)
                            textDraft = ""
                        },
                        enabled = textDraft.isNotBlank()
                    ) {
                        Text("发送")
                    }
                }
            }
        }

        if (state.activeLabel.isNotBlank()) {
            item {
                LiuxiaSectionCard(title = state.activeLabel) {
                    LinearProgressIndicator(
                        progress = { state.activeProgress },
                        modifier = Modifier.fillMaxWidth()
                    )
                }
            }
        }

        item {
            LiuxiaSectionCard(
                title = "保存位置与删除开关",
                subtitle = state.saveLocationLabel,
                trailing = {
                    OutlinedButton(onClick = { safTreeLauncher.launch(null) }) {
                        Text("更改位置")
                    }
                }
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("传完自动清理临时缓存", fontWeight = FontWeight.Medium)
                        Text("确保软件长期使用不膨胀", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    Switch(checked = state.autoCleanTemp, onCheckedChange = coordinator::setAutoCleanTemp)
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("发送完成后删除本地原文件", fontWeight = FontWeight.Medium)
                        Text("默认关闭，开启后仅在对方校验通过后生效", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    Switch(
                        checked = state.deleteSourceAfterSend,
                        onCheckedChange = { want ->
                            if (want) confirmDeleteSourceDialog = true
                            else coordinator.setDeleteSourceAfterSend(false)
                        }
                    )
                }
            }
        }

        if (state.records.isNotEmpty()) {
            item {
                Text("最近传输记录", style = MaterialTheme.typography.titleMedium)
            }
            items(state.records, key = { it.id }) { rec ->
                LiuxiaSectionCard {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("${rec.direction} · ${rec.name}", fontWeight = FontWeight.Medium)
                            Text(
                                "${SafeFileNames.formatBytes(rec.sizeBytes)} · ${if (rec.verified) "校验通过" else "校验异常"} · ${rec.savedLocation}",
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                        TextButton(onClick = { coordinator.removeRecord(rec, deleteLocalFile = false) }) {
                            Text("移除")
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
            title = { Text("确认开启发送后删除原文件？") },
            text = { Text("开启后，每当文件发送完成并通过对方 SHA-256 校验，系统将请求删除手机本地原文件（已安装应用 APK 除外）。") },
            dismissButton = {
                TextButton(onClick = { confirmDeleteSourceDialog = false }) { Text("保持关闭") }
            },
            confirmButton = {
                Button(onClick = {
                    confirmDeleteSourceDialog = false
                    coordinator.setDeleteSourceAfterSend(true)
                }) { Text("确认开启") }
            }
        )
    }
}
