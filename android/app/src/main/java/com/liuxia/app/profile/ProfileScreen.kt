package com.liuxia.app.profile

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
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
import androidx.compose.material.icons.rounded.AutoFixHigh
import androidx.compose.material.icons.rounded.BugReport
import androidx.compose.material.icons.rounded.CleaningServices
import androidx.compose.material.icons.rounded.CloudSync
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.DeleteSweep
import androidx.compose.material.icons.rounded.FolderOpen
import androidx.compose.material.icons.rounded.HelpOutline
import androidx.compose.material.icons.rounded.Info
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.Movie
import androidx.compose.material.icons.rounded.Palette
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material.icons.rounded.Shield
import androidx.compose.material.icons.rounded.Storage
import androidx.compose.material.icons.rounded.SwapVert
import androidx.compose.material.icons.rounded.SystemUpdate
import androidx.compose.material.icons.rounded.Tune
import androidx.compose.material3.AlertDialog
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
import com.liuxia.core.common.CrashLogStore
import com.liuxia.core.common.SafeFileNames
import com.liuxia.core.network.EndpointStore
import com.liuxia.core.network.LiuxiaApiClient
import com.liuxia.core.network.ReleaseDto
import com.liuxia.core.ui.LiuxiaCardDefaults
import com.liuxia.core.ui.LiuxiaColors
import com.liuxia.core.ui.LiuxiaExpandableRow
import com.liuxia.core.ui.LiuxiaKeyValueRow
import com.liuxia.core.ui.LiuxiaObsidianHeroCard
import com.liuxia.core.ui.LiuxiaOutlineButton
import com.liuxia.core.ui.LiuxiaPageHeader
import com.liuxia.core.ui.LiuxiaPrimaryButton
import com.liuxia.core.ui.LiuxiaSectionCard
import com.liuxia.core.ui.LiuxiaSegmentedTabs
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
    strictLanOnly: Boolean,
    saveLocationLabel: String,
    autoCleanTemp: Boolean,
    deleteSourceAfterSend: Boolean,
    lowPowerGlass: Boolean,
    hapticsEnabled: Boolean,
    themeMode: String,
    onToggleStrictLanOnly: (Boolean) -> Unit,
    onUpdateSaveTreeUri: (Uri?) -> Unit,
    onToggleAutoCleanTemp: (Boolean) -> Unit,
    onToggleDeleteSourceAfterSend: (Boolean) -> Unit,
    onToggleLowPowerGlass: (Boolean) -> Unit,
    onToggleHaptics: (Boolean) -> Unit,
    onThemeModeChanged: (String) -> Unit,
    onTransferServerSaved: () -> Unit,
    onNavigateTab: (Int) -> Unit,
    contentPadding: PaddingValues,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val updater = remember(context, cacheGovernance) { AppUpdater(context, apiClient, cacheGovernance) }

    var showShareDialog by remember { mutableStateOf(false) }
    var showCrashDialog by remember { mutableStateOf(false) }
    var expandedGuideId by remember { mutableStateOf<String?>("guide_transfer") }
    var feedbackBanner by remember { mutableStateOf<String?>(null) }

    var breakdown by remember { mutableStateOf(cacheGovernance.inspectBreakdown()) }
    var installedPacks by remember { mutableStateOf(cacheGovernance.listOcrPacks()) }
    var lastCrashLog by remember { mutableStateOf(CrashLogStore.readLastCrash(context)) }

    var updateInfo by remember { mutableStateOf<ReleaseDto?>(null) }
    var updateStatus by remember { mutableStateOf("当前版本 ${BuildConfig.VERSION_NAME} 正式版") }
    var updateProgress by remember { mutableStateOf<Float?>(null) }

    var telemetryOptIn by remember { mutableStateOf(endpointStore.isTelemetryOptIn()) }
    var autoCheckUpdate by remember { mutableStateOf(endpointStore.isAutoCheckUpdateEnabled()) }
    var deviceHash by remember { mutableStateOf(endpointStore.getDeviceHash()) }
    var customDeviceName by remember {
        mutableStateOf(
            endpointStore.getCustomDeviceName().ifBlank { "${Build.BRAND} ${Build.MODEL}".trim() }
        )
    }
    var customTransferServer by remember { mutableStateOf(endpointStore.getCustomTransferOrigin().orEmpty()) }
    var serverTip by remember { mutableStateOf("") }

    val safTreeLauncher = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
        if (uri != null) {
            runCatching {
                context.contentResolver.takePersistableUriPermission(
                    uri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                )
            }
            onUpdateSaveTreeUri(uri)
            feedbackBanner = "默认接收目录已更新"
        }
    }

    fun refreshStorage() {
        breakdown = cacheGovernance.inspectBreakdown()
        installedPacks = cacheGovernance.listOcrPacks()
    }

    val themeIndex = when (themeMode) {
        "light" -> 1
        "dark" -> 2
        else -> 0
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
                subtitle = "功能使用说明、核心偏好设置与空间治理"
            )
        }

        if (!feedbackBanner.isNullOrBlank()) {
            item {
                Surface(
                    shape = RoundedCornerShape(16.dp),
                    color = MaterialTheme.colorScheme.secondaryContainer
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 14.dp, vertical = 10.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = feedbackBanner.orEmpty(),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSecondaryContainer,
                            modifier = Modifier.weight(1f)
                        )
                        TextButton(onClick = { feedbackBanner = null }) { Text("好") }
                    }
                }
            }
        }

        // 1. Obsidian Brand Card + Share App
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
                            "版本 ${BuildConfig.VERSION_NAME} · 纯净无广告 · 局域网 0 服务器流量",
                            color = Color(0xFFFAF8F5).copy(alpha = 0.72f),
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

        // 2. Interactive Feature Guide Encyclopedia (explains every feature clearly!)
        item {
            LiuxiaSectionCard(
                title = "功能使用指南",
                subtitle = "轻点下方条目展开查看每个模块的详细用法与技巧",
                leadingIcon = Icons.Rounded.HelpOutline
            ) {
                LiuxiaExpandableRow(
                    title = "一、跨端局域网零流量互传",
                    summary = "电脑开网页、手机扫码，或直接开纯内网双向传输",
                    leadingIcon = Icons.Rounded.SwapVert,
                    expanded = expandedGuideId == "guide_transfer",
                    onToggle = { expandedGuideId = if (expandedGuideId == "guide_transfer") null else "guide_transfer" }
                ) {
                    Text(
                        "1. 网页直连：电脑浏览器打开官网「网页互传」，手机与电脑连同一个 Wi-Fi 后，点「扫码连电脑」或输入 6 位配对码即可点对点直传，全程 0 字节经过云服务器。\n" +
                            "2. 纯内网双向传：如果路由器隔离或没有外网，直接在手机点「纯内网双向传」，把手机上的内网地址输入电脑浏览器，即可电脑下载手机文件、也能直接拖拽电脑文件传给手机。\n" +
                            "3. 确认保存与防膨胀：收到文件前必先弹窗确认，支持指定保存文件夹；下方「我的」与「互传」均内置传完自动释放缓存开关。",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    LiuxiaOutlineButton(text = "前往跨端快传", onClick = { onNavigateTab(0) })
                }

                LiuxiaExpandableRow(
                    title = "二、证件水印模板与隐私脱敏",
                    summary = "6 套常用水印模板、实时预览、不传输直接保存到相册",
                    leadingIcon = Icons.Rounded.Shield,
                    expanded = expandedGuideId == "guide_watermark",
                    onToggle = { expandedGuideId = if (expandedGuideId == "guide_watermark") null else "guide_watermark" }
                ) {
                    Text(
                        "1. 进入底部「工坊 → 文档与水印」，找到「证件水印模板与隐私脱敏」。\n" +
                            "2. 先选一张证件或资料照片，随后点选「证件专用·斜铺」「合同审阅·印章」「原创图·角标」等模板，或自由调整文案、颜色、透明度、字号、角度及局部打码。\n" +
                            "3. 导出时自动抹除拍摄地点与相机信息，点「存到本地相册」即可直接存入手机系统相册（Pictures/流匣），无需传给别人也能独立使用。",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    LiuxiaOutlineButton(text = "前往工坊加水印", onClick = { onNavigateTab(1) })
                }

                LiuxiaExpandableRow(
                    title = "三、智能文档扫描、签章与双层识别",
                    summary = "拍照自动裁边去阴影、手写签章、合并拆分与按页提取",
                    leadingIcon = Icons.Rounded.AutoFixHigh,
                    expanded = expandedGuideId == "guide_docscan",
                    onToggle = { expandedGuideId = if (expandedGuideId == "guide_docscan") null else "guide_docscan" }
                ) {
                    Text(
                        "1. 点击「拍照扫描」或「相册选图」，软件会自动寻边、透视拉正并去除桌面阴影，输出高清文档。\n" +
                            "2. 可在签章画板手写透明签名并叠加入合同，支持多份文档合并、设密码加密及按页码范围拆分。\n" +
                            "3. 离线文字识别语言包采用按需下载机制，下载后支持全离线识字并封装可复制搜索的双层文档；所有成果都可一键「不传输，直接保存到本地」。",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    LiuxiaOutlineButton(text = "前往文档扫描", onClick = { onNavigateTab(1) })
                }

                LiuxiaExpandableRow(
                    title = "四、硬件音视频压缩、裁剪与转动图",
                    summary = "指定压到多少兆以内、提取纯音频、消除原声与动态图",
                    leadingIcon = Icons.Rounded.Movie,
                    expanded = expandedGuideId == "guide_media",
                    onToggle = { expandedGuideId = if (expandedGuideId == "guide_media") null else "guide_media" }
                ) {
                    Text(
                        "1. 进入「工坊 → 视频工坊」，从相册选择视频素材即可看到封面与原始体积。\n" +
                            "2. 选择「按体积压缩」可一键压至 10/20/50 兆以内（方便发微信或传邮件）；也支持时间轴裁剪、提取纯音频、消除原声与视频转动态图。\n" +
                            "3. 全部直接调用手机系统硬件编解码器，处理完成后可点「不传输，直接保存到本地相册/音乐」永久留存。",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    LiuxiaOutlineButton(text = "前往视频工坊", onClick = { onNavigateTab(1) })
                }

                LiuxiaExpandableRow(
                    title = "五、离线端到端加密箱与安全工具箱",
                    summary = "大文件分块加密（手机网页互通）、安全解压与指纹校验",
                    leadingIcon = Icons.Rounded.Lock,
                    expanded = expandedGuideId == "guide_vault",
                    onToggle = { expandedGuideId = if (expandedGuideId == "guide_vault") null else "guide_vault" }
                ) {
                    Text(
                        "1. 进入底部「工具」页，输入口令即可对任意重要文件流式封装为加密包，生成后既可直接「保存到本地」，也能发给电脑在流匣网页端纯离线解密。\n" +
                            "2. 同时内置防恶意路径/炸弹的安全压缩解压、大文件完整性校验指纹计算，以及相机实时扫码与离线二维码生成（支持直接存相册）。",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    LiuxiaOutlineButton(text = "前往安全工具箱", onClick = { onNavigateTab(2) })
                }
            }
        }

        // 3. Appearance, Liquid Glass & Motion Settings
        item {
            LiuxiaSectionCard(
                title = "外观、液态玻璃与交互设置",
                subtitle = "自定义深浅色主题、底部液态玻璃折射模式与触觉回弹",
                leadingIcon = Icons.Rounded.Palette
            ) {
                Text("应用主题外观", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                LiuxiaSegmentedTabs(
                    labels = listOf("跟随系统", "浅色暖白", "深色曜石"),
                    selectedIndex = themeIndex,
                    onSelect = { idx ->
                        val next = when (idx) {
                            1 -> "light"
                            2 -> "dark"
                            else -> "system"
                        }
                        onThemeModeChanged(next)
                    }
                )

                LiuxiaSwitchRow(
                    title = "液态玻璃节能模式",
                    subtitle = "关闭底部水滴实时光学折射与色散，改用轻量磨砂底栏（省电）",
                    checked = lowPowerGlass,
                    onCheckedChange = onToggleLowPowerGlass
                )

                LiuxiaSwitchRow(
                    title = "导航栏拖拽与按键震动反馈",
                    subtitle = "在底栏拖动切换页面时提供细腻触觉刻度感",
                    checked = hapticsEnabled,
                    onCheckedChange = onToggleHaptics
                )
            }
        }

        // 4. Transfer & File Core Settings
        item {
            LiuxiaSectionCard(
                title = "传输与文件核心设置",
                subtitle = "掌控设备名、保存路径、零流量直连策略与自建服务地址",
                leadingIcon = Icons.Rounded.Tune
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    LiuxiaTextField(
                        value = customDeviceName,
                        onValueChange = { customDeviceName = it },
                        placeholder = "本机在局域网显示的名称",
                        modifier = Modifier.weight(1f)
                    )
                    LiuxiaOutlineButton(
                        text = "保存名",
                        onClick = {
                            endpointStore.setCustomDeviceName(customDeviceName)
                            onTransferServerSaved()
                            feedbackBanner = "设备显示名已更新并同步到局域网"
                        }
                    )
                }

                LiuxiaKeyValueRow(
                    label = "默认接收目录",
                    value = saveLocationLabel.take(18),
                    trailing = {
                        LiuxiaOutlineButton(
                            text = "更改",
                            icon = Icons.Rounded.FolderOpen,
                            onClick = { safTreeLauncher.launch(null) }
                        )
                    }
                )

                LiuxiaSwitchRow(
                    title = "严格仅局域网直连（0 服务器流量）",
                    subtitle = "默认开启；未在同一 Wi-Fi 时不会偷偷消耗云服务器流量",
                    checked = strictLanOnly,
                    onCheckedChange = onToggleStrictLanOnly
                )

                LiuxiaSwitchRow(
                    title = "传完自动释放临时缓存",
                    subtitle = "长期使用保持轻盈，不留冗余临时文件",
                    checked = autoCleanTemp,
                    onCheckedChange = onToggleAutoCleanTemp
                )

                LiuxiaSwitchRow(
                    title = "发送后删除本地原文件",
                    subtitle = "默认关闭，仅对方完整性校验通过后才删除",
                    checked = deleteSourceAfterSend,
                    onCheckedChange = onToggleDeleteSourceAfterSend
                )

                LiuxiaTextField(
                    value = customTransferServer,
                    onValueChange = { customTransferServer = it },
                    placeholder = "可选：自建传输服务器地址（留空用官方服）"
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
                            serverTip = "传输服务器已更新并重新连接（官方更新源保持独立锁定）"
                        }.onFailure { err ->
                            serverTip = err.message ?: "地址格式无效"
                        }
                    },
                    modifier = Modifier.fillMaxWidth()
                )

                if (serverTip.isNotBlank()) {
                    Text(serverTip, style = MaterialTheme.typography.labelMedium, color = LiuxiaColors.Sage)
                }
            }
        }

        // 5. Visual Storage Governance Card ("软件不能越来越大")
        item {
            LiuxiaSectionCard(
                title = "存储空间治理",
                subtitle = "当前可清理缓存占用：${SafeFileNames.formatBytes(breakdown.totalBytes)}（不影响已保存到相册/下载的正式文件）",
                leadingIcon = Icons.Rounded.Storage
            ) {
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
                        Box(modifier = Modifier.weight(procRatio).height(8.dp).background(MaterialTheme.colorScheme.primary))
                    }
                    if (txRatio > 0.01f) {
                        Box(modifier = Modifier.weight(txRatio).height(8.dp).background(LiuxiaColors.Sage))
                    }
                    if (ocrRatio > 0.01f) {
                        Box(modifier = Modifier.weight(ocrRatio).height(8.dp).background(LiuxiaColors.Ember))
                    }
                }

                LiuxiaKeyValueRow("本地处理工作区缓存", SafeFileNames.formatBytes(breakdown.processingTempBytes))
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
                            feedbackBanner = "临时缓存已释放完成"
                        },
                        modifier = Modifier.weight(1f)
                    )
                    LiuxiaPrimaryButton(
                        text = "一键彻底瘦身",
                        icon = Icons.Rounded.DeleteSweep,
                        onClick = {
                            cacheGovernance.cleanAll()
                            refreshStorage()
                            feedbackBanner = "已完成全部缓存与语言包瘦身"
                        },
                        modifier = Modifier.weight(1f)
                    )
                }
            }
        }

        // 6. Verified Self-Update, Privacy, Local Crash Diagnostics & About
        item {
            LiuxiaSectionCard(
                title = "应用安全更新与本地诊断",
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

                LiuxiaSwitchRow(
                    title = "启动时检查更新与机型适配",
                    subtitle = "仅使用可随时重置的匿名随机编号，不采集任何硬件码",
                    checked = autoCheckUpdate,
                    onCheckedChange = {
                        autoCheckUpdate = it
                        endpointStore.setAutoCheckUpdateEnabled(it)
                    }
                )

                LiuxiaSwitchRow(
                    title = "匿名崩溃与性能诊断",
                    subtitle = "默认关闭；仅你主动开启时才上报已脱敏堆栈",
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

                LiuxiaOutlineButton(
                    text = if (lastCrashLog != null) "查看最近本地异常诊断记录" else "本地异常诊断（运行良好，无崩溃记录）",
                    icon = Icons.Rounded.BugReport,
                    onClick = {
                        lastCrashLog = CrashLogStore.readLastCrash(context)
                        showCrashDialog = true
                    },
                    modifier = Modifier.fillMaxWidth()
                )
            }
        }

        // 7. About LiuXia
        item {
            LiuxiaSectionCard(
                title = "关于流匣",
                subtitle = "克制、透明、值得托付的跨端文件与本地处理工作台",
                leadingIcon = Icons.Rounded.Info
            ) {
                LiuxiaKeyValueRow("当前版本号", "${BuildConfig.VERSION_NAME}（${BuildConfig.VERSION_CODE}）")
                LiuxiaKeyValueRow("服务端文件留存", "0 字节（严禁保存用户文件）", valueColor = LiuxiaColors.Success)
                LiuxiaKeyValueRow("默认传输通道", "局域网点对点直连 · 0 云端流量", valueColor = LiuxiaColors.Sage)
                LiuxiaKeyValueRow("更新安全校验", "下载后强制核验完整摘要指纹")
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

    if (showCrashDialog) {
        AlertDialog(
            onDismissRequest = { showCrashDialog = false },
            shape = LiuxiaCardDefaults.CardShape,
            containerColor = MaterialTheme.colorScheme.surface,
            title = { Text("本地异常诊断记录") },
            text = {
                Text(
                    text = lastCrashLog ?: "近期未检测到任何闪退或未捕获异常，当前运行状态良好。",
                    style = MaterialTheme.typography.bodyMedium
                )
            },
            dismissButton = {
                if (lastCrashLog != null) {
                    TextButton(
                        onClick = {
                            CrashLogStore.clear(context)
                            lastCrashLog = null
                            showCrashDialog = false
                        }
                    ) { Text("清空记录", color = LiuxiaColors.Danger) }
                }
            },
            confirmButton = {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (lastCrashLog != null) {
                        LiuxiaOutlineButton(
                            text = "复制日志",
                            icon = Icons.Rounded.ContentCopy,
                            onClick = {
                                val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                                cm.setPrimaryClip(ClipData.newPlainText("流匣诊断日志", lastCrashLog))
                                feedbackBanner = "已复制本地诊断日志"
                                showCrashDialog = false
                            }
                        )
                    }
                    LiuxiaPrimaryButton(text = "关闭", onClick = { showCrashDialog = false })
                }
            }
        )
    }
}
