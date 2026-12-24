package com.liuxia.app.profile

import android.os.Build
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.CleaningServices
import androidx.compose.material.icons.rounded.CloudSync
import androidx.compose.material.icons.rounded.DeleteSweep
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material.icons.rounded.Storage
import androidx.compose.material.icons.rounded.SystemUpdate
import androidx.compose.material.icons.rounded.Tune
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.liuxia.app.BuildConfig
import com.liuxia.core.common.CacheGovernance
import com.liuxia.core.common.SafeFileNames
import com.liuxia.core.network.EndpointStore
import com.liuxia.core.network.LiuxiaApiClient
import com.liuxia.core.network.ReleaseDto
import com.liuxia.core.ui.LiuxiaColors
import com.liuxia.core.ui.LiuxiaKeyValueRow
import com.liuxia.core.ui.LiuxiaObsidianHeroCard
import com.liuxia.core.ui.LiuxiaOutlineButton
import com.liuxia.core.ui.LiuxiaPageHeader
import com.liuxia.core.ui.LiuxiaPrimaryButton
import com.liuxia.core.ui.LiuxiaSectionCard
import com.liuxia.core.ui.LiuxiaStatusPill
import com.liuxia.core.ui.LiuxiaSwitchRow
import com.liuxia.core.ui.LiuxiaTextField
import kotlinx.coroutines.launch

@Composable
fun ProfileScreen(
    endpointStore: EndpointStore,
    cacheGovernance: CacheGovernance,
    apiClient: LiuxiaApiClient,
    offlineLanUrl: String?,
    lowPowerGlass: Boolean,
    onToggleLowPowerGlass: (Boolean) -> Unit,
    onTransferServerSaved: () -> Unit,
    contentPadding: PaddingValues,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val updater = remember(context, cacheGovernance) { AppUpdater(context, apiClient, cacheGovernance) }

    var showShareDialog by remember { mutableStateOf(false) }
    var breakdown by remember { mutableStateOf(cacheGovernance.inspectBreakdown()) }
    var installedPacks by remember { mutableStateOf(cacheGovernance.listOcrPacks()) }
    var updateInfo by remember { mutableStateOf<ReleaseDto?>(null) }
    var updateStatus by remember { mutableStateOf("当前版本 ${BuildConfig.VERSION_NAME} 正式版") }
    var updateProgress by remember { mutableStateOf<Float?>(null) }

    var telemetryOptIn by remember { mutableStateOf(endpointStore.isTelemetryOptIn()) }
    var autoCheckUpdate by remember { mutableStateOf(endpointStore.isAutoCheckUpdateEnabled()) }
    var deviceHash by remember { mutableStateOf(endpointStore.getDeviceHash()) }
    var customTransferServer by remember { mutableStateOf(endpointStore.getCustomTransferOrigin().orEmpty()) }
    var serverTip by remember { mutableStateOf("") }

    fun refreshStorage() {
        breakdown = cacheGovernance.inspectBreakdown()
        installedPacks = cacheGovernance.listOcrPacks()
    }

    LazyColumn(
        modifier = modifier
            .fillMaxSize()
            .imePadding(),
        contentPadding = contentPadding,
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        item {
            LiuxiaPageHeader(
                title = "我的",
                subtitle = "空间治理、安全更新与外观偏好"
            )
        }

        // Obsidian Brand Hero + Share App CTA
        item {
            LiuxiaObsidianHeroCard {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp), modifier = Modifier.weight(1f)) {
                        Text("流匣", color = Color(0xFFFAF8F5), style = MaterialTheme.typography.headlineMedium)
                        Text(
                            "版本 ${BuildConfig.VERSION_NAME} · 零广告 · 服务端零落盘",
                            color = Color(0xFFFAF8F5).copy(alpha = 0.68f),
                            style = MaterialTheme.typography.bodyMedium
                        )
                    }
                    LiuxiaStatusPill(
                        text = "正式版",
                        containerColor = Color.White.copy(alpha = 0.12f),
                        contentColor = LiuxiaColors.SageLight
                    )
                }

                LiuxiaPrimaryButton(
                    text = "复制下载链接 / 分享给好友",
                    icon = Icons.Rounded.Share,
                    onDarkSurface = true,
                    onClick = { showShareDialog = true },
                    modifier = Modifier.fillMaxWidth()
                )
            }
        }

        // Visual Storage Governance Card ("软件不能越来越大")
        item {
            LiuxiaSectionCard(
                title = "存储空间治理",
                subtitle = "当前可清理空间：${SafeFileNames.formatBytes(breakdown.totalBytes)}",
                leadingIcon = Icons.Rounded.Storage
            ) {
                // Visual proportional usage bar
                val total = breakdown.totalBytes.coerceAtLeast(1L).toFloat()
                val procRatio = (breakdown.processingTempBytes / total).coerceIn(0f, 1f)
                val txRatio = (breakdown.transferTempBytes / total).coerceIn(0f, 1f)
                val ocrRatio = (breakdown.ocrPacksBytes / total).coerceIn(0f, 1f)

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(8.dp)
                        .clip(CircleShape)
                        .background(MaterialTheme.colorScheme.surfaceVariant)
                ) {
                    if (procRatio > 0.01f) {
                        Box(
                            modifier = Modifier
                                .weight(procRatio)
                                .height(8.dp)
                                .background(MaterialTheme.colorScheme.primary)
                        )
                    }
                    if (txRatio > 0.01f) {
                        Box(
                            modifier = Modifier
                                .weight(txRatio)
                                .height(8.dp)
                                .background(LiuxiaColors.Sage)
                        )
                    }
                    if (ocrRatio > 0.01f) {
                        Box(
                            modifier = Modifier
                                .weight(ocrRatio)
                                .height(8.dp)
                                .background(LiuxiaColors.Ember)
                        )
                    }
                }

                LiuxiaKeyValueRow("本地处理工作区", SafeFileNames.formatBytes(breakdown.processingTempBytes))
                LiuxiaKeyValueRow("跨端传输缓冲", SafeFileNames.formatBytes(breakdown.transferTempBytes))
                LiuxiaKeyValueRow("离线文字识别语言包", SafeFileNames.formatBytes(breakdown.ocrPacksBytes))

                installedPacks.forEach { pack ->
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = MaterialTheme.colorScheme.surfaceContainer
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 6.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                "${pack.fileName}（${SafeFileNames.formatBytes(pack.sizeBytes)}）",
                                style = MaterialTheme.typography.labelMedium,
                                modifier = Modifier.weight(1f)
                            )
                            TextButton(onClick = {
                                cacheGovernance.deleteOcrPack(pack.fileName)
                                refreshStorage()
                            }) { Text("卸载", color = LiuxiaColors.Danger) }
                        }
                    }
                }

                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    LiuxiaOutlineButton(
                        text = "清理临时缓存",
                        icon = Icons.Rounded.CleaningServices,
                        onClick = {
                            cacheGovernance.cleanTempCache()
                            refreshStorage()
                        },
                        modifier = Modifier.weight(1f)
                    )
                    LiuxiaPrimaryButton(
                        text = "一键彻底瘦身",
                        icon = Icons.Rounded.DeleteSweep,
                        onClick = {
                            cacheGovernance.cleanAll()
                            refreshStorage()
                        },
                        modifier = Modifier.weight(1f)
                    )
                }
            }
        }

        // Verified Self-Update Card
        item {
            LiuxiaSectionCard(
                title = "应用内安全更新",
                subtitle = updateStatus,
                leadingIcon = Icons.Rounded.SystemUpdate
            ) {
                updateProgress?.let { p ->
                    LinearProgressIndicator(
                        progress = { p },
                        color = LiuxiaColors.Sage,
                        trackColor = MaterialTheme.colorScheme.surfaceVariant,
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(CircleShape)
                    )
                }
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    LiuxiaOutlineButton(
                        text = "检查新版",
                        onClick = {
                            scope.launch {
                                updateStatus = "正在连接官方源检查更新..."
                                val primaryAbi = Build.SUPPORTED_ABIS.firstOrNull() ?: "arm64-v8a"
                                apiClient.checkUpdate(
                                    versionCode = BuildConfig.VERSION_CODE,
                                    deviceHash = deviceHash,
                                    model = Build.MODEL,
                                    sdk = Build.VERSION.SDK_INT,
                                    abi = primaryAbi
                                ).onSuccess { rel ->
                                    updateInfo = rel
                                    updateStatus = if (rel == null) {
                                        "当前已是最新版本（${BuildConfig.VERSION_NAME}）"
                                    } else {
                                        "发现新版 ${rel.versionName}（${SafeFileNames.formatBytes(rel.fileSize)}）"
                                    }
                                }.onFailure { err ->
                                    updateStatus = "检查失败：${err.message}"
                                }
                            }
                        },
                        modifier = Modifier.weight(1f)
                    )

                    if (updateInfo != null) {
                        LiuxiaPrimaryButton(
                            text = "下载并安装",
                            onClick = {
                                val rel = updateInfo ?: return@LiuxiaPrimaryButton
                                scope.launch {
                                    updateProgress = 0.05f
                                    updater.downloadVerifyAndInstall(rel) { updateProgress = it }
                                        .onSuccess { updateStatus = "完整性校验通过，已调起系统安装" }
                                        .onFailure { updateStatus = it.message ?: "更新失败" }
                                    updateProgress = null
                                }
                            },
                            modifier = Modifier.weight(1f)
                        )
                    }
                }
            }
        }

        // Appearance, Privacy & Custom Transfer Server
        item {
            LiuxiaSectionCard(
                title = "外观、隐私与自建服务",
                subtitle = "更新源与传输源严格隔离，扫码绝不劫持官方更新",
                leadingIcon = Icons.Rounded.Tune
            ) {
                LiuxiaSwitchRow(
                    title = "液态玻璃节能模式",
                    subtitle = "关闭实时光学折射，改用轻量磨砂胶囊底栏",
                    checked = lowPowerGlass,
                    onCheckedChange = onToggleLowPowerGlass
                )

                LiuxiaSwitchRow(
                    title = "启动时检查更新与机型适配",
                    subtitle = "仅使用可随时重置的匿名随机编号，不采集硬件码",
                    checked = autoCheckUpdate,
                    onCheckedChange = {
                        autoCheckUpdate = it
                        endpointStore.setAutoCheckUpdateEnabled(it)
                    }
                )

                LiuxiaSwitchRow(
                    title = "匿名崩溃与性能诊断",
                    subtitle = "默认关闭；开启后上报前自动抹除本地文件名与隐私",
                    checked = telemetryOptIn,
                    onCheckedChange = {
                        telemetryOptIn = it
                        endpointStore.setTelemetryOptIn(it)
                    }
                )

                LiuxiaKeyValueRow(
                    label = "匿名灰度编号",
                    value = deviceHash.take(10),
                    trailing = {
                        TextButton(onClick = { deviceHash = endpointStore.resetDeviceHash() }) {
                            Text("重置", fontWeight = FontWeight.Medium)
                        }
                    }
                )

                LiuxiaTextField(
                    value = customTransferServer,
                    onValueChange = { customTransferServer = it },
                    placeholder = "可选：自定义传输服务器地址（留空使用默认官方服）"
                )

                LiuxiaOutlineButton(
                    text = "保存并重新连接传输服务",
                    icon = Icons.Rounded.CloudSync,
                    onClick = {
                        runCatching {
                            if (customTransferServer.isNotBlank()) {
                                endpointStore.trustBoundary.resolveTransferOrigin(customTransferServer)
                            }
                            endpointStore.setCustomTransferOrigin(customTransferServer)
                            onTransferServerSaved()
                            serverTip = "传输服务器已更新并重新连接（官方更新源保持锁定）"
                        }.onFailure { err ->
                            serverTip = err.message ?: "地址格式无效"
                        }
                    },
                    modifier = Modifier.fillMaxWidth()
                )

                if (serverTip.isNotBlank()) {
                    Text(
                        text = serverTip,
                        style = MaterialTheme.typography.labelMedium,
                        color = LiuxiaColors.Sage
                    )
                }
            }
        }
    }

    if (showShareDialog) {
        ShareAppDialog(
            officialOrigin = endpointStore.trustBoundary.resolveUpdateOrigin(),
            offlineLanUrl = offlineLanUrl,
            cacheGovernance = cacheGovernance,
            onDismiss = { showShareDialog = false }
        )
    }
}
