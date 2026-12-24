package com.liuxia.app.profile

import android.os.Build
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.Button
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.liuxia.app.BuildConfig
import com.liuxia.core.common.CacheGovernance
import com.liuxia.core.common.SafeFileNames
import com.liuxia.core.network.EndpointStore
import com.liuxia.core.network.LiuxiaApiClient
import com.liuxia.core.network.ReleaseDto
import com.liuxia.core.ui.LiuxiaSectionCard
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
    var updateStatus by remember { mutableStateOf("当前版本 v${BuildConfig.VERSION_NAME}（${Build.SUPPORTED_ABIS.firstOrNull() ?: "arm64-v8a"}）") }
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
        modifier = modifier.fillMaxSize(),
        contentPadding = contentPadding,
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        item {
            Text("我的与空间治理", style = MaterialTheme.typography.headlineLarge)
            Text(
                "绝不越用越大 · 开源透明 · 严格隔离更新信任源",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }

        // 1. Share App Card
        item {
            LiuxiaSectionCard(
                title = "分享流匣给好友",
                subtitle = "一键复制官方下载链接、生成二维码卡片或直接发送本机 APK"
            ) {
                Button(onClick = { showShareDialog = true }, modifier = Modifier.fillMaxWidth()) {
                    Text("复制下载链接 / 分享本应用")
                }
            }
        }

        // 2. Storage Space Governance Card ("软件不能越来越大")
        item {
            LiuxiaSectionCard(
                title = "存储空间治理（绝不膨胀）",
                subtitle = "当前可清理空间总计：${SafeFileNames.formatBytes(breakdown.totalBytes)}"
            ) {
                Text("处理临时工作区：${SafeFileNames.formatBytes(breakdown.processingTempBytes)}", style = MaterialTheme.typography.bodyMedium)
                Text("跨端传输缓冲：${SafeFileNames.formatBytes(breakdown.transferTempBytes)}", style = MaterialTheme.typography.bodyMedium)
                Text("按需离线 OCR 语言包：${SafeFileNames.formatBytes(breakdown.ocrPacksBytes)}", style = MaterialTheme.typography.bodyMedium)

                installedPacks.forEach { pack ->
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("${pack.fileName}（${SafeFileNames.formatBytes(pack.sizeBytes)}）", style = MaterialTheme.typography.labelMedium)
                        TextButton(onClick = {
                            cacheGovernance.deleteOcrPack(pack.fileName)
                            refreshStorage()
                        }) { Text("卸载") }
                    }
                }

                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedButton(
                        onClick = {
                            cacheGovernance.cleanTempCache()
                            refreshStorage()
                        },
                        modifier = Modifier.weight(1f)
                    ) { Text("清理临时缓存") }
                    Button(
                        onClick = {
                            cacheGovernance.cleanAll()
                            refreshStorage()
                        },
                        modifier = Modifier.weight(1f)
                    ) { Text("一键彻底瘦身") }
                }
            }
        }

        // 3. In-App Verified Self-Update Card
        item {
            LiuxiaSectionCard(
                title = "应用内安全更新",
                subtitle = updateStatus
            ) {
                updateProgress?.let { p ->
                    LinearProgressIndicator(progress = { p }, modifier = Modifier.fillMaxWidth())
                }
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedButton(
                        onClick = {
                            scope.launch {
                                updateStatus = "正在从官方源检查灰度更新..."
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
                                        "当前已是最新版本 v${BuildConfig.VERSION_NAME}"
                                    } else {
                                        "发现新版 v${rel.versionName}（${rel.abi} · ${SafeFileNames.formatBytes(rel.fileSize)}）"
                                    }
                                }.onFailure { err ->
                                    updateStatus = "检查失败：${err.message}"
                                }
                            }
                        },
                        modifier = Modifier.weight(1f)
                    ) { Text("检查更新") }

                    if (updateInfo != null) {
                        Button(
                            onClick = {
                                val rel = updateInfo ?: return@Button
                                scope.launch {
                                    updateProgress = 0.05f
                                    updater.downloadVerifyAndInstall(rel) { updateProgress = it }
                                        .onSuccess { updateStatus = "校验 SHA-256 通过，已调起系统安装" }
                                        .onFailure { updateStatus = it.message ?: "更新失败" }
                                    updateProgress = null
                                }
                            },
                            modifier = Modifier.weight(1f)
                        ) { Text("下载并安装") }
                    }
                }
            }
        }

        // 4. Liquid Glass & Privacy / Self-Hosted Transfer Server Settings
        item {
            LiuxiaSectionCard(
                title = "外观、隐私与自建服务器",
                subtitle = "更新源与传输源严格隔离，扫码绝不劫持更新"
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("液态玻璃节能模式", fontWeight = FontWeight.Medium)
                        Text("关闭实时光学折射，改为轻量磨砂底栏", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    Switch(checked = lowPowerGlass, onCheckedChange = onToggleLowPowerGlass)
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("启动时匿名检查更新与云控", fontWeight = FontWeight.Medium)
                        Text("仅使用下方可重置随机 ID，不采集硬件码", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    Switch(
                        checked = autoCheckUpdate,
                        onCheckedChange = {
                            autoCheckUpdate = it
                            endpointStore.setAutoCheckUpdateEnabled(it)
                        }
                    )
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("匿名崩溃与性能反馈（默认关闭）", fontWeight = FontWeight.Medium)
                        Text("上报前自动脱敏本地路径与敏感信息", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    Switch(
                        checked = telemetryOptIn,
                        onCheckedChange = {
                            telemetryOptIn = it
                            endpointStore.setTelemetryOptIn(it)
                        }
                    )
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text("匿名灰度 ID：${deviceHash.take(12)}...", style = MaterialTheme.typography.labelMedium)
                    TextButton(onClick = { deviceHash = endpointStore.resetDeviceHash() }) { Text("重置 ID") }
                }

                OutlinedTextField(
                    value = customTransferServer,
                    onValueChange = { customTransferServer = it },
                    label = { Text("自定义传输信令服务器（仅影响互传，不改更新源）") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                OutlinedButton(
                    onClick = {
                        runCatching {
                            if (customTransferServer.isNotBlank()) {
                                endpointStore.trustBoundary.resolveTransferOrigin(customTransferServer)
                            }
                            endpointStore.setCustomTransferOrigin(customTransferServer)
                            onTransferServerSaved()
                            serverTip = "传输服务器已保存并重新连接（官方更新源保持锁定）"
                        }.onFailure { err ->
                            serverTip = err.message ?: "地址无效"
                        }
                    },
                    modifier = Modifier.fillMaxWidth()
                ) { Text("保存传输服务器地址") }

                if (serverTip.isNotBlank()) {
                    Text(serverTip, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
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
