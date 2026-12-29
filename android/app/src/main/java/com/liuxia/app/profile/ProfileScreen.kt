package com.liuxia.app.profile

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.HelpOutline
import androidx.compose.material.icons.rounded.AutoFixHigh
import androidx.compose.material.icons.rounded.BugReport
import androidx.compose.material.icons.rounded.Campaign
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.CleaningServices
import androidx.compose.material.icons.rounded.CloudSync
import androidx.compose.material.icons.rounded.CloudUpload
import androidx.compose.material.icons.rounded.ColorLens
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.DeleteSweep
import androidx.compose.material.icons.rounded.FolderOpen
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
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.liuxia.app.BuildConfig
import com.liuxia.core.common.CacheGovernance
import com.liuxia.core.common.CrashLogStore
import com.liuxia.core.common.SafeFileNames
import com.liuxia.core.network.AnnouncementDto
import com.liuxia.core.network.DiagnosticUploadResult
import com.liuxia.core.network.DownloadProgress
import com.liuxia.core.network.EndpointStore
import com.liuxia.core.network.LiuxiaApiClient
import com.liuxia.core.network.PiiScrubber
import com.liuxia.core.network.ReleaseDto
import com.liuxia.core.ui.LiuxiaAnnouncementBanner
import com.liuxia.core.ui.LiuxiaAnnouncementItem
import com.liuxia.core.ui.LiuxiaCardDefaults
import com.liuxia.core.ui.LiuxiaChoicePill
import com.liuxia.core.ui.LiuxiaColors
import com.liuxia.core.ui.LiuxiaExpandableRow
import com.liuxia.core.ui.LiuxiaFeedbackBanner
import com.liuxia.core.ui.LiuxiaHaptics
import com.liuxia.core.ui.LiuxiaHeroCard
import com.liuxia.core.ui.LiuxiaHeroTone
import com.liuxia.core.ui.LiuxiaKeyValueRow
import com.liuxia.core.ui.LiuxiaOutlineButton
import com.liuxia.core.ui.LiuxiaPageHeader
import com.liuxia.core.ui.LiuxiaPrimaryButton
import com.liuxia.core.ui.LiuxiaSectionCard
import com.liuxia.core.ui.LiuxiaSegmentedTabs
import com.liuxia.core.ui.LiuxiaStatusPill
import com.liuxia.core.ui.LiuxiaSwitchRow
import com.liuxia.core.ui.LiuxiaTextField
import com.liuxia.core.ui.LiuxiaThemePreset
import com.liuxia.core.ui.colorToHsl
import com.liuxia.core.ui.hslToArgb
import com.liuxia.core.ui.hslToColor
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.concurrent.atomic.AtomicBoolean

private data class DiagnosticIssueCategory(val module: String, val label: String, val errorType: String)

private val DIAGNOSTIC_CATEGORIES = listOf(
    DiagnosticIssueCategory("crash", "闪退崩溃", "CrashReport"),
    DiagnosticIssueCategory("transfer", "局域网互传", "LanTransferIssue"),
    DiagnosticIssueCategory("docscan", "文档与水印", "DocScanIssue"),
    DiagnosticIssueCategory("media", "视频处理", "MediaStudioIssue"),
    DiagnosticIssueCategory("ui", "界面与动效", "UiMotionIssue"),
    DiagnosticIssueCategory("feedback", "其他反馈", "USER_FEEDBACK")
)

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
    themePreset: String = "obsidian",
    customAccentArgb: Int = 0xFF1A5D47.toInt(),
    isVisible: Boolean = true,
    announcements: List<AnnouncementDto> = emptyList(),
    onOpenAnnouncements: () -> Unit = {},
    onRefreshAnnouncements: () -> Unit = {},
    onToggleStrictLanOnly: (Boolean) -> Unit,
    onUpdateSaveTreeUri: (Uri?) -> Unit,
    onToggleAutoCleanTemp: (Boolean) -> Unit,
    onToggleDeleteSourceAfterSend: (Boolean) -> Unit,
    onToggleLowPowerGlass: (Boolean) -> Unit,
    onToggleHaptics: (Boolean) -> Unit,
    onThemeModeChanged: (String) -> Unit,
    onThemePresetChanged: (String) -> Unit = {},
    onCustomAccentChanged: (Int) -> Unit = {},
    onTransferServerSaved: () -> Unit,
    onNavigateTab: (Int) -> Unit,
    contentPadding: PaddingValues,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val updater = remember(context, cacheGovernance) { AppUpdater(context, apiClient, cacheGovernance) }

    var showShareDialog by remember { mutableStateOf(false) }
    var showUploadDialog by remember { mutableStateOf(false) }
    var showUserFeedbackDialog by remember { mutableStateOf(false) }
    var feedbackCategory by remember { mutableStateOf("feature") }
    var feedbackContent by remember { mutableStateOf("") }
    var feedbackContact by remember { mutableStateOf("") }
    var sendingFeedback by remember { mutableStateOf(false) }
    var feedbackSubmitError by remember { mutableStateOf<String?>(null) }
    var confirmDeleteSourceDialog by remember { mutableStateOf(false) }
    var expandedGuideId by remember { mutableStateOf<String?>("guide_transfer") }
    var feedbackBanner by remember { mutableStateOf<String?>(null) }

    var breakdown by remember { mutableStateOf(com.liuxia.core.common.StorageBreakdown(0L, 0L, 0L)) }
    var installedPacks by remember { mutableStateOf<List<com.liuxia.core.common.InstalledPackEntry>>(emptyList()) }
    var lastCrashLog by remember { mutableStateOf<String?>(null) }

    // Diagnostic log upload state
    var selectedCategory by remember { mutableStateOf(DIAGNOSTIC_CATEGORIES.first()) }
    var issueNote by remember { mutableStateOf("") }
    var uploadingLog by remember { mutableStateOf(false) }
    var uploadResult by remember { mutableStateOf<DiagnosticUploadResult?>(null) }
    var uploadError by remember { mutableStateOf<String?>(null) }

    var updateInfo by remember { mutableStateOf<ReleaseDto?>(null) }
    var checkingUpdate by remember { mutableStateOf(false) }
    var updateStatus by remember { mutableStateOf("当前版本 ${BuildConfig.VERSION_NAME} 正式版") }
    var updateProgress by remember { mutableStateOf<DownloadProgress?>(null) }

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
    var serverTipIsError by remember { mutableStateOf(false) }

    val safTreeLauncher = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
        if (uri != null) {
            val ok = runCatching {
                context.contentResolver.takePersistableUriPermission(
                    uri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                )
                true
            }.getOrDefault(false)
            if (ok) {
                onUpdateSaveTreeUri(uri)
                feedbackBanner = "默认接收目录已更新"
                Toast.makeText(context, "默认接收目录已更新", Toast.LENGTH_SHORT).show()
            } else {
                feedbackBanner = "该目录不支持长期写入授权，已保留原保存目录"
                Toast.makeText(context, "该目录不支持长期写入授权", Toast.LENGTH_SHORT).show()
            }
        }
    }

    fun refreshStorageAsync() {
        scope.launch {
            val (nextBreakdown, nextPacks) = withContext(Dispatchers.IO) {
                cacheGovernance.inspectBreakdown() to cacheGovernance.listOcrPacks()
            }
            breakdown = nextBreakdown
            installedPacks = nextPacks
        }
    }

    LaunchedEffect(isVisible) {
        if (isVisible) {
            refreshStorageAsync()
            lastCrashLog = withContext(Dispatchers.IO) { CrashLogStore.readLastCrash(context) }
            onRefreshAnnouncements()
        }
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
        verticalArrangement = Arrangement.spacedBy(15.dp)
    ) {
        item {
            LiuxiaPageHeader(
                title = "我的",
                subtitle = "个性化设置、智能日志上传诊断与使用指南"
            )
        }

        item {
            LiuxiaFeedbackBanner(
                text = feedbackBanner,
                onDismiss = { feedbackBanner = null }
            )
        }

        // Redesigned Editorial Official Announcement Banner (real-time WS synced, tap to open full reader)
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

        // 1. Luminous TG-Ocean Brand Header Card + Share & Quick Log Upload
        item {
            LiuxiaHeroCard(tone = LiuxiaHeroTone.OCEAN) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp), modifier = Modifier.weight(1f)) {
                        Text("流匣", color = Color.White, style = MaterialTheme.typography.headlineMedium)
                        Text(
                            "版本 ${BuildConfig.VERSION_NAME} · 局域网零服务器流量 · 清透动效",
                            color = Color.White.copy(alpha = 0.82f),
                            style = MaterialTheme.typography.bodyMedium
                        )
                    }
                    LiuxiaStatusPill(
                        text = "正式版",
                        containerColor = Color.White.copy(alpha = 0.20f),
                        contentColor = Color.White
                    )
                }

                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    LiuxiaPrimaryButton(
                        text = "分享下载链接",
                        icon = Icons.Rounded.Share,
                        onDarkSurface = true,
                        onClick = { showShareDialog = true },
                        modifier = Modifier.weight(1f)
                    )
                    LiuxiaOutlineButton(
                        text = "上传诊断日志",
                        icon = Icons.Rounded.CloudUpload,
                        onDarkSurface = true,
                        onClick = {
                            uploadResult = null
                            uploadError = null
                            showUploadDialog = true
                            scope.launch {
                                lastCrashLog = withContext(Dispatchers.IO) { CrashLogStore.readLastCrash(context) }
                            }
                        },
                        modifier = Modifier.weight(1f)
                    )
                }
            }
        }

        // 2. Designer Theme Presets (10 Curated Non-AI Themes + Live Custom Color Studio), Liquid Glass & Haptics
        item {
            val view = LocalView.current
            val activePreset = remember(themePreset) { LiuxiaThemePreset.fromKey(themePreset) }
            val curatedPresets = remember { LiuxiaThemePreset.entries.filter { it != LiuxiaThemePreset.CUSTOM } }
            val initialHsl = remember(customAccentArgb) { colorToHsl(Color(customAccentArgb)) }
            var customHue by remember { mutableFloatStateOf(initialHsl.first) }
            var customSat by remember { mutableFloatStateOf(initialHsl.second.coerceIn(0.18f, 0.78f)) }
            var lastHueStep by remember { mutableIntStateOf((customHue / 12f).toInt()) }
            val quickSwatches = remember {
                listOf(
                    0xFF1A5D47.toInt(), // 松烟黛绿
                    0xFFB34D29.toInt(), // 赤陶暖铜
                    0xFF8F6008.toInt(), // 琥珀流金
                    0xFF9F2436.toInt(), // 朱砂墨韵
                    0xFF3B6E75.toInt(), // 天青汝窑
                    0xFF5C3D2E.toInt(), // 焙咖胡桃
                    0xFF4A5D23.toInt(), // 苔藓橄榄
                    0xFF6B2D5C.toInt()  // 暮梅绛紫
                )
            }

            LiuxiaSectionCard(
                title = "外观主题、自由调色盘与液态玻璃",
                subtitle = "10 套建筑美学非 AI 预设配色 + 自定义色相调色盘，全端与液态玻璃实时联动",
                leadingIcon = Icons.Rounded.Palette
            ) {
                Text("浅色 / 深色模式", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                LiuxiaSegmentedTabs(
                    labels = listOf("跟随系统", "清透浅色", "深空夜幕"),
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

                Text("10 套精选非 AI 主题色板（点选即刻切换）", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    curatedPresets.chunked(2).forEach { pair ->
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            pair.forEach { preset ->
                                val selected = activePreset == preset
                                Surface(
                                    modifier = Modifier
                                        .weight(1f)
                                        .clip(LiuxiaCardDefaults.InnerTileShape)
                                        .clickable {
                                            LiuxiaHaptics.tabTick(view, hapticsEnabled)
                                            onThemePresetChanged(preset.key)
                                        },
                                    shape = LiuxiaCardDefaults.InnerTileShape,
                                    color = if (selected) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainer,
                                    border = BorderStroke(
                                        width = if (selected) 1.35.dp else 0.75.dp,
                                        color = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline
                                    )
                                ) {
                                    Row(
                                        modifier = Modifier.fillMaxWidth().padding(horizontal = 11.dp, vertical = 10.dp),
                                        horizontalArrangement = Arrangement.spacedBy(9.dp),
                                        verticalAlignment = Alignment.CenterVertically
                                    ) {
                                        Box(
                                            modifier = Modifier
                                                .size(22.dp)
                                                .clip(CircleShape)
                                                .background(preset.swatchColor)
                                                .border(1.4.dp, Color.White.copy(alpha = 0.60f), CircleShape),
                                            contentAlignment = Alignment.Center
                                        ) {
                                            if (selected) {
                                                Icon(
                                                    imageVector = Icons.Rounded.Check,
                                                    contentDescription = "已选中",
                                                    tint = Color.White,
                                                    modifier = Modifier.size(13.dp)
                                                )
                                            }
                                        }
                                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                                            Text(
                                                text = preset.label,
                                                style = MaterialTheme.typography.titleMedium,
                                                fontSize = 13.5.sp,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                                color = if (selected) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurface
                                            )
                                            Text(
                                                text = preset.tagline,
                                                style = MaterialTheme.typography.labelMedium,
                                                fontSize = 10.5.sp,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                                color = MaterialTheme.colorScheme.onSurfaceVariant
                                            )
                                        }
                                    }
                                }
                            }
                            if (pair.size == 1) Spacer(Modifier.weight(1f))
                        }
                    }
                }

                // Full-width Custom Color Studio Toggle
                val customSelected = activePreset == LiuxiaThemePreset.CUSTOM
                val previewCustomColor = remember(customHue, customSat) { hslToColor(customHue, customSat, 0.38f) }
                Surface(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(LiuxiaCardDefaults.InnerTileShape)
                        .clickable {
                            LiuxiaHaptics.tabTick(view, hapticsEnabled)
                            onThemePresetChanged(LiuxiaThemePreset.CUSTOM.key)
                            onCustomAccentChanged(hslToArgb(customHue, customSat, 0.38f))
                        },
                    shape = LiuxiaCardDefaults.InnerTileShape,
                    color = if (customSelected) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainer,
                    border = BorderStroke(
                        width = if (customSelected) 1.35.dp else 0.75.dp,
                        color = if (customSelected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline
                    )
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 13.dp, vertical = 11.dp),
                        horizontalArrangement = Arrangement.spacedBy(11.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Box(
                            modifier = Modifier
                                .size(24.dp)
                                .clip(CircleShape)
                                .background(previewCustomColor)
                                .border(1.5.dp, Color.White.copy(alpha = 0.65f), CircleShape)
                        )
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                            Text("自定义专属调色盘", style = MaterialTheme.typography.titleMedium, fontSize = 14.sp)
                            Text("拖动色相与饱和度滑条，实时定制流匣主色调", style = MaterialTheme.typography.labelMedium, fontSize = 11.5.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        Icon(
                            imageVector = if (customSelected) Icons.Rounded.Check else Icons.Rounded.ColorLens,
                            contentDescription = null,
                            tint = if (customSelected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.size(18.dp)
                        )
                    }
                }

                AnimatedVisibility(
                    visible = customSelected,
                    enter = fadeIn(tween(180)) + expandVertically(spring(dampingRatio = 0.76f, stiffness = 440f)),
                    exit = fadeOut(tween(130)) + shrinkVertically(spring(dampingRatio = 0.84f, stiffness = 480f))
                ) {
                    Surface(
                        shape = RoundedCornerShape(16.dp),
                        color = MaterialTheme.colorScheme.surfaceContainer,
                        border = BorderStroke(0.75.dp, MaterialTheme.colorScheme.outline)
                    ) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(14.dp),
                            verticalArrangement = Arrangement.spacedBy(10.dp)
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text("自定义主题色工作台", style = MaterialTheme.typography.labelLarge)
                                Box(
                                    modifier = Modifier
                                        .size(22.dp)
                                        .clip(CircleShape)
                                        .background(previewCustomColor)
                                        .border(1.5.dp, MaterialTheme.colorScheme.outline, CircleShape)
                                )
                            }

                            // Quick curated swatches
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                quickSwatches.forEach { argb ->
                                    Box(
                                        modifier = Modifier
                                            .size(28.dp)
                                            .clip(CircleShape)
                                            .background(Color(argb))
                                            .border(
                                                width = if (customAccentArgb == argb) 2.dp else 1.dp,
                                                color = if (customAccentArgb == argb) MaterialTheme.colorScheme.onSurface else Color.White.copy(alpha = 0.6f),
                                                shape = CircleShape
                                            )
                                            .clickable {
                                                LiuxiaHaptics.tabTick(view, hapticsEnabled)
                                                val (nh, ns, _) = colorToHsl(Color(argb))
                                                customHue = nh
                                                customSat = ns.coerceIn(0.18f, 0.78f)
                                                onCustomAccentChanged(argb)
                                            }
                                    )
                                }
                            }

                            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                    Text("色相角度", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    Text("${customHue.toInt()}°", style = MaterialTheme.typography.labelMedium)
                                }
                                Box(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .height(9.dp)
                                        .clip(CircleShape)
                                        .background(
                                            Brush.horizontalGradient(
                                                (0..6).map { i -> hslToColor(i * 60f, customSat, 0.42f) }
                                            )
                                        )
                                )
                                Slider(
                                    value = customHue,
                                    onValueChange = { next ->
                                        customHue = next
                                        val step = (next / 12f).toInt()
                                        if (step != lastHueStep) {
                                            lastHueStep = step
                                            LiuxiaHaptics.scrubTick(view, hapticsEnabled)
                                        }
                                        onCustomAccentChanged(hslToArgb(customHue, customSat, 0.38f))
                                    },
                                    valueRange = 0f..359f,
                                    colors = SliderDefaults.colors(
                                        thumbColor = previewCustomColor,
                                        activeTrackColor = previewCustomColor
                                    )
                                )
                            }

                            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                    Text("高级灰饱和度（自动保持护眼对比度）", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    Text("${(customSat * 100).toInt()}%", style = MaterialTheme.typography.labelMedium)
                                }
                                Slider(
                                    value = customSat,
                                    onValueChange = { next ->
                                        customSat = next
                                        onCustomAccentChanged(hslToArgb(customHue, customSat, 0.38f))
                                    },
                                    valueRange = 0.18f..0.78f,
                                    colors = SliderDefaults.colors(
                                        thumbColor = previewCustomColor,
                                        activeTrackColor = previewCustomColor
                                    )
                                )
                            }
                        }
                    }
                }

                LiuxiaSwitchRow(
                    title = "液态玻璃水滴导航",
                    subtitle = if (!lowPowerGlass) {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                            "已开启 · GPU 实时光学水滴折射（防透底无黑圈），想关随时关"
                        } else {
                            "当前系统版本低于安卓 13，已自动启用精工实色浮雕悬浮底栏"
                        }
                    } else {
                        "已关闭 · 已切换为纯矢量精工悬浮底栏，零 GPU 着色器负担且更省电"
                    },
                    checked = !lowPowerGlass,
                    onCheckedChange = { glassEnabled -> onToggleLowPowerGlass(!glassEnabled) }
                )

                LiuxiaSwitchRow(
                    title = "细腻微震触感反馈",
                    subtitle = "切换底栏标签、分段控件与开关时提供轻快微震刻度（可随时关闭）",
                    checked = hapticsEnabled,
                    onCheckedChange = onToggleHaptics
                )
            }
        }

        // 3. One-Click Diagnostic Log Upload & Auto-Parser Center
        item {
            LiuxiaSectionCard(
                title = "诊断日志上传与后台自动解析",
                subtitle = if (lastCrashLog != null) {
                    "检测到一条本地异常记录，支持一键脱敏上传并立即获取根因诊断"
                } else {
                    "遇到传输、闪退或兼容问题时，可一键上传已脱敏运行轨迹到后台智能解析"
                },
                leadingIcon = Icons.Rounded.BugReport,
                iconTint = LiuxiaColors.Coral
            ) {
                LiuxiaPrimaryButton(
                    text = "一键上传诊断日志并智能解析",
                    icon = Icons.Rounded.CloudUpload,
                    onClick = {
                        uploadResult = null
                        uploadError = null
                        showUploadDialog = true
                        scope.launch {
                            lastCrashLog = withContext(Dispatchers.IO) { CrashLogStore.readLastCrash(context) }
                        }
                    },
                    modifier = Modifier.fillMaxWidth()
                )

                LiuxiaOutlineButton(
                    text = "提交产品建议或问题反馈",
                    icon = Icons.Rounded.Campaign,
                    onClick = {
                        feedbackSubmitError = null
                        showUserFeedbackDialog = true
                    },
                    modifier = Modifier.fillMaxWidth()
                )

                LiuxiaSwitchRow(
                    title = "闪退后自动脱敏上报诊断",
                    subtitle = "自动清除手机路径、手机号与邮箱后再上报，便于后台快速聚类修复",
                    checked = telemetryOptIn,
                    onCheckedChange = {
                        telemetryOptIn = it
                        endpointStore.setTelemetryOptIn(it)
                    }
                )
            }
        }

        // 4. Interactive Feature Guide Encyclopedia
        item {
            LiuxiaSectionCard(
                title = "功能使用指南",
                subtitle = "轻点下方条目展开查看每个模块的详细用法与技巧",
                leadingIcon = Icons.AutoMirrored.Rounded.HelpOutline,
                iconTint = LiuxiaColors.Amber
            ) {
                LiuxiaExpandableRow(
                    title = "一、跨端局域网零流量互传",
                    summary = "电脑开网页、手机扫码，或直接开纯内网双向传输",
                    leadingIcon = Icons.Rounded.SwapVert,
                    iconTint = LiuxiaColors.Azure,
                    expanded = expandedGuideId == "guide_transfer",
                    onToggle = { expandedGuideId = if (expandedGuideId == "guide_transfer") null else "guide_transfer" }
                ) {
                    Text(
                        "1. 网页直连：电脑浏览器打开官网「网页互传」，手机与电脑连同一个 Wi-Fi 后，点「扫码连电脑」或输入 6 位配对码即可点对点直传，全程 0 字节经过云服务器。\n" +
                            "2. 纯内网双向传：如果路由器隔离或没有外网，直接在手机点「纯内网双向传」，把手机上的内网地址输入电脑浏览器，即可电脑下载手机文件、也能直接拖拽电脑文件传给手机。\n" +
                            "3. 确认保存与防膨胀：收到文件前必先弹窗确认，支持指定保存文件夹；传完自动释放缓存。",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    LiuxiaOutlineButton(text = "前往跨端快传", onClick = { onNavigateTab(0) })
                }

                LiuxiaExpandableRow(
                    title = "二、证件水印模板与隐私脱敏",
                    summary = "6 套常用水印模板、实时预览、不传输直接保存到相册",
                    leadingIcon = Icons.Rounded.Shield,
                    iconTint = LiuxiaColors.Amber,
                    expanded = expandedGuideId == "guide_watermark",
                    onToggle = { expandedGuideId = if (expandedGuideId == "guide_watermark") null else "guide_watermark" }
                ) {
                    Text(
                        "1. 进入底部「工坊 → 文档与水印」，找到「证件水印模板与隐私脱敏」。\n" +
                            "2. 先选一张照片，点选「证件专用·斜铺」「合同审阅·印章」「原创图·角标」等模板，或自由调整文案、颜色、透明度、字号、角度与打码。\n" +
                            "3. 导出时自动清除定位与相机参数，点「存到本地相册」即可直接存入手机相册，无需传输也能独立使用。",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    LiuxiaOutlineButton(text = "前往工坊加水印", onClick = { onNavigateTab(1) })
                }

                LiuxiaExpandableRow(
                    title = "三、智能文档扫描、签章与双层识别",
                    summary = "拍照自动裁边去阴影、手写签章、合并拆分与按页提取",
                    leadingIcon = Icons.Rounded.AutoFixHigh,
                    iconTint = LiuxiaColors.Indigo,
                    expanded = expandedGuideId == "guide_docscan",
                    onToggle = { expandedGuideId = if (expandedGuideId == "guide_docscan") null else "guide_docscan" }
                ) {
                    Text(
                        "1. 点击「拍照扫描」或「相册选图」，软件自动寻边、透视拉正并去阴影输出高清文档。\n" +
                            "2. 在签章画板手写透明签名叠加进合同（手写时不会误触发左右切页），支持合并、加密与按页拆分。\n" +
                            "3. 离线识别包按需下载，支持生成可复制搜索的双层文档并一键保存本地。",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    LiuxiaOutlineButton(text = "前往文档扫描", onClick = { onNavigateTab(1) })
                }

                LiuxiaExpandableRow(
                    title = "四、硬件音视频压缩、裁剪与转动图",
                    summary = "指定压到多少兆以内、提取纯音频、消除原声与动态图",
                    leadingIcon = Icons.Rounded.Movie,
                    iconTint = LiuxiaColors.Coral,
                    expanded = expandedGuideId == "guide_media",
                    onToggle = { expandedGuideId = if (expandedGuideId == "guide_media") null else "guide_media" }
                ) {
                    Text(
                        "1. 进入「工坊 → 视频工坊」，选择相册视频即可看到封面与原始大小。\n" +
                            "2. 一键压至 10/20/50 兆以内，支持时间轴裁剪、提取纯音频、消除原声与转动图。\n" +
                            "3. 全部走手机系统硬件加速，完成后可直接保存到本地相册或音乐文件夹。",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    LiuxiaOutlineButton(text = "前往视频工坊", onClick = { onNavigateTab(1) })
                }

                LiuxiaExpandableRow(
                    title = "五、离线端到端加密箱与安全工具箱",
                    summary = "大文件分块加密（手机网页互通）、安全解压与指纹校验",
                    leadingIcon = Icons.Rounded.Lock,
                    iconTint = LiuxiaColors.Violet,
                    expanded = expandedGuideId == "guide_vault",
                    onToggle = { expandedGuideId = if (expandedGuideId == "guide_vault") null else "guide_vault" }
                ) {
                    Text(
                        "1. 进入底部「工具」页，输入口令即可对大文件流式加密，手机与流匣网页端纯离线互通解密。\n" +
                            "2. 内置防路径穿越与防压缩炸弹的安全解压、大文件完整性校验指纹、相机实时扫码与离线二维码生成。",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    LiuxiaOutlineButton(text = "前往安全工具箱", onClick = { onNavigateTab(2) })
                }
            }
        }

        // 5. Transfer & File Core Settings
        item {
            LiuxiaSectionCard(
                title = "传输与文件核心设置",
                subtitle = "掌控设备名、保存路径、零流量直连策略与自建服务地址",
                leadingIcon = Icons.Rounded.Tune,
                iconTint = LiuxiaColors.Azure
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
                            Toast.makeText(context, "设备显示名已保存", Toast.LENGTH_SHORT).show()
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
                    onCheckedChange = { want ->
                        if (want) confirmDeleteSourceDialog = true
                        else onToggleDeleteSourceAfterSend(false)
                    }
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
                            val normalized = if (customTransferServer.isNotBlank()) {
                                endpointStore.trustBoundary.resolveTransferOrigin(customTransferServer)
                            } else {
                                ""
                            }
                            endpointStore.setCustomTransferOrigin(normalized.ifBlank { null })
                            customTransferServer = normalized
                            onTransferServerSaved()
                            serverTipIsError = false
                            serverTip = if (normalized.isNotBlank()) {
                                "已保存传输服务器 $normalized 并重新连接（官方更新源保持独立锁定）"
                            } else {
                                "已恢复官方默认传输服务器并重新连接"
                            }
                        }.onFailure { err ->
                            serverTipIsError = true
                            serverTip = err.message ?: "地址格式无效"
                        }
                    },
                    modifier = Modifier.fillMaxWidth()
                )

                if (serverTip.isNotBlank()) {
                    Text(
                        text = serverTip,
                        style = MaterialTheme.typography.labelMedium,
                        color = if (serverTipIsError) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary
                    )
                }
            }
        }

        // 6. Visual Storage Governance Card ("软件不能越来越大")
        item {
                LiuxiaSectionCard(
                title = "存储空间治理",
                subtitle = "当前临时缓存：${SafeFileNames.formatBytes(breakdown.totalBytes)} · 更新包安装后自动清理，接收文件直存系统公共目录不膨胀",
                leadingIcon = Icons.Rounded.Storage,
                iconTint = LiuxiaColors.Success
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
                        Box(modifier = Modifier.weight(txRatio).height(8.dp).background(LiuxiaColors.Success))
                    }
                    if (ocrRatio > 0.01f) {
                        Box(modifier = Modifier.weight(ocrRatio).height(8.dp).background(LiuxiaColors.Amber))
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
                                scope.launch {
                                    withContext(Dispatchers.IO) { cacheGovernance.deleteOcrPack(pack.fileName) }
                                    refreshStorageAsync()
                                }
                            }) { Text("卸载", color = MaterialTheme.colorScheme.error) }
                        }
                    }
                }

                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    LiuxiaOutlineButton(
                        text = "清理临时缓存",
                        icon = Icons.Rounded.CleaningServices,
                        onClick = {
                            scope.launch {
                                withContext(Dispatchers.IO) { cacheGovernance.cleanTempCache() }
                                refreshStorageAsync()
                                feedbackBanner = "临时缓存已释放完成"
                                Toast.makeText(context, "临时缓存已清理完成", Toast.LENGTH_SHORT).show()
                            }
                        },
                        modifier = Modifier.weight(1f)
                    )
                    LiuxiaPrimaryButton(
                        text = "一键彻底瘦身",
                        icon = Icons.Rounded.DeleteSweep,
                        onClick = {
                            scope.launch {
                                withContext(Dispatchers.IO) { cacheGovernance.cleanAll() }
                                refreshStorageAsync()
                                feedbackBanner = "已完成全部缓存与语言包瘦身"
                                Toast.makeText(context, "全部缓存与语言包已瘦身完成", Toast.LENGTH_SHORT).show()
                            }
                        },
                        modifier = Modifier.weight(1f)
                    )
                }
            }
        }

        // 7. Verified Self-Update & About
        item {
            LiuxiaSectionCard(
                title = "应用安全更新与关于",
                subtitle = updateStatus,
                leadingIcon = Icons.Rounded.SystemUpdate,
                iconTint = LiuxiaColors.Violet
            ) {
                updateProgress?.let { p ->
                    LinearProgressIndicator(
                        progress = { p.progress },
                        color = MaterialTheme.colorScheme.primary,
                        trackColor = MaterialTheme.colorScheme.surfaceVariant,
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(CircleShape)
                    )
                    val speedText = if (p.speedBytesPerSec > 0L) {
                        " · ${SafeFileNames.formatBytes(p.speedBytesPerSec)}/s"
                    } else {
                        ""
                    }
                    val modeText = if (p.activeThreads > 1) {
                        "自动识别 ${p.cpuCores} 核 · ${p.activeThreads} 线程并发下载"
                    } else {
                        "自动识别 ${p.cpuCores} 核 · 高速下载"
                    }
                    Text(
                        text = "$modeText ${(p.progress * 100).toInt()}%（${SafeFileNames.formatBytes(p.downloadedBytes)} / ${SafeFileNames.formatBytes(p.totalBytes.coerceAtLeast(updateInfo?.fileSize ?: 0L))}$speedText）",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }

                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    LiuxiaOutlineButton(
                        text = if (checkingUpdate) "检查中..." else "检查新版",
                        enabled = updateProgress == null && !checkingUpdate,
                        onClick = {
                            checkingUpdate = true
                            scope.launch {
                                try {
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
                                } finally {
                                    checkingUpdate = false
                                }
                            }
                        },
                        modifier = Modifier.weight(1f)
                    )

                    if (updateInfo != null) {
                        LiuxiaPrimaryButton(
                            text = if (updateProgress != null) "高速下载中..." else "下载并安装",
                            enabled = updateProgress == null,
                            onClick = {
                                val rel = updateInfo ?: return@LiuxiaPrimaryButton
                                scope.launch {
                                    val finished = AtomicBoolean(false)
                                    val cores = Runtime.getRuntime().availableProcessors().coerceAtLeast(1)
                                    val initialThreads = LiuxiaApiClient.resolveAutoDownloadThreads(rel.fileSize, cores)
                                    updateProgress = DownloadProgress(0.02f, 0L, rel.fileSize, 0L, initialThreads, cores)
                                    try {
                                        updater.downloadVerifyAndInstall(rel) { p ->
                                            scope.launch(Dispatchers.Main.immediate) {
                                                if (!finished.get()) updateProgress = p
                                            }
                                        }
                                            .onSuccess { updateStatus = "校验通过并已调起安装，升级后安装包将自动清理" }
                                            .onFailure { updateStatus = it.message ?: "更新失败" }
                                    } finally {
                                        finished.set(true)
                                        updateProgress = null
                                    }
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

                LiuxiaKeyValueRow(
                    label = "匿名灰度编号",
                    value = deviceHash.take(10),
                    trailing = {
                        TextButton(onClick = { deviceHash = endpointStore.resetDeviceHash() }) {
                            Text("重置", fontWeight = FontWeight.Medium)
                        }
                    }
                )
                LiuxiaKeyValueRow("当前版本号", "${BuildConfig.VERSION_NAME}（${BuildConfig.VERSION_CODE}）")
                LiuxiaKeyValueRow("服务端文件留存", "0 字节（严禁保存用户文件）", valueColor = MaterialTheme.colorScheme.secondary)
                LiuxiaKeyValueRow("默认传输通道", "局域网点对点直连 · 0 云端流量", valueColor = MaterialTheme.colorScheme.primary)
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
                        onToggleDeleteSourceAfterSend(true)
                    }
                )
            }
        )
    }

    // Smart Diagnostic Log Upload & Live Auto-Parser Modal
    if (showUploadDialog) {
        AlertDialog(
            onDismissRequest = { if (!uploadingLog) showUploadDialog = false },
            shape = LiuxiaCardDefaults.CardShape,
            containerColor = MaterialTheme.colorScheme.surface,
            title = { Text("上传诊断日志（自动脱敏解析）") },
            text = {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(11.dp)
                ) {
                    Text(
                        text = if (lastCrashLog != null) {
                            "已自动捕获最近一次异常堆栈与运行轨迹，上传前会自动脱敏路径、手机号与邮箱。"
                        } else {
                            "将打包最近运行轨迹与设备环境上传至后台智能解析中心，帮助精准定位问题。"
                        },
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )

                    LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        items(DIAGNOSTIC_CATEGORIES) { cat ->
                            LiuxiaChoicePill(
                                label = cat.label,
                                selected = selectedCategory == cat,
                                onClick = { selectedCategory = cat }
                            )
                        }
                    }

                    LiuxiaTextField(
                        value = issueNote,
                        onValueChange = { issueNote = it.take(400) },
                        placeholder = "可选：简要描述您遇到的问题（如“局域网连不上”）",
                        singleLine = false
                    )

                    LiuxiaOutlineButton(
                        text = "复制已脱敏本地日志",
                        onClick = {
                            scope.launch {
                                val scrubbed = withContext(Dispatchers.IO) {
                                    PiiScrubber.scrubStackTrace(CrashLogStore.buildDiagnosticBundle(context))
                                }
                                val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                                cm.setPrimaryClip(ClipData.newPlainText("流匣诊断日志", scrubbed))
                                feedbackBanner = "已复制脱敏后的运行诊断日志"
                                Toast.makeText(context, "已复制脱敏后的运行诊断日志", Toast.LENGTH_SHORT).show()
                            }
                        },
                        modifier = Modifier.fillMaxWidth()
                    )

                    uploadResult?.let { res ->
                        Surface(
                            shape = RoundedCornerShape(14.dp),
                            color = MaterialTheme.colorScheme.secondaryContainer
                        ) {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(12.dp),
                                verticalArrangement = Arrangement.spacedBy(5.dp)
                            ) {
                                Text(
                                    text = "已上传并自动解析 · 工单 #${res.reportId}（${res.category}）",
                                    style = MaterialTheme.typography.labelLarge,
                                    color = MaterialTheme.colorScheme.onSecondaryContainer
                                )
                                Text(
                                    text = res.diagnosisSummary,
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = MaterialTheme.colorScheme.onSecondaryContainer
                                )
                                if (res.suggestedFix.isNotBlank()) {
                                    Text(
                                        text = "建议：${res.suggestedFix}",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = MaterialTheme.colorScheme.onSecondaryContainer.copy(alpha = 0.85f)
                                    )
                                }
                            }
                        }
                    }

                    uploadError?.let { err ->
                        Text(err, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.error)
                    }
                }
            },
            dismissButton = {
                TextButton(
                    enabled = !uploadingLog,
                    onClick = { showUploadDialog = false }
                ) { Text("关闭") }
            },
            confirmButton = {
                LiuxiaPrimaryButton(
                    text = if (uploadingLog) "正在上传解析..." else "上传并解析",
                    icon = Icons.Rounded.CloudUpload,
                    enabled = !uploadingLog,
                    onClick = {
                        uploadingLog = true
                        uploadError = null
                        scope.launch {
                            try {
                                val bundle = withContext(Dispatchers.IO) {
                                    CrashLogStore.buildDiagnosticBundle(context)
                                }
                                val sev = if (lastCrashLog != null && selectedCategory.module == "crash") "fatal"
                                else if (selectedCategory.module == "feedback") "info" else "error"
                                apiClient.submitOptInTelemetry(
                                    appVersion = BuildConfig.VERSION_NAME,
                                    versionCode = BuildConfig.VERSION_CODE,
                                    brand = Build.BRAND,
                                    model = Build.MODEL,
                                    sdk = Build.VERSION.SDK_INT,
                                    module = selectedCategory.module,
                                    errorType = selectedCategory.errorType,
                                    rawStackTrace = bundle,
                                    durationMs = 0L,
                                    severity = sev,
                                    userNote = issueNote.trim(),
                                    deviceHash = endpointStore.getDeviceHash()
                                ).onSuccess { res ->
                                    uploadResult = res
                                    feedbackBanner = "诊断日志 #${res.reportId} 已上传并完成智能解析"
                                    if (lastCrashLog != null) {
                                        withContext(Dispatchers.IO) { CrashLogStore.clear(context) }
                                        lastCrashLog = null
                                    }
                                }.onFailure { err ->
                                    uploadError = err.message ?: "上传失败，请检查网络连接"
                                }
                            } finally {
                                uploadingLog = false
                            }
                        }
                    }
                )
            }
        )
    }

    if (showUserFeedbackDialog) {
        AlertDialog(
            onDismissRequest = { if (!sendingFeedback) showUserFeedbackDialog = false },
            shape = LiuxiaCardDefaults.CardShape,
            containerColor = MaterialTheme.colorScheme.surface,
            title = { Text("提交产品建议与问题反馈") },
            text = {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Text(
                        "直达开发者管理控制台工单系统，帮助流匣持续打磨细节。",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        listOf("bug" to "问题反馈", "feature" to "功能建议", "experience" to "体验优化").forEach { (id, label) ->
                            LiuxiaChoicePill(
                                label = label,
                                selected = feedbackCategory == id,
                                onClick = { feedbackCategory = id }
                            )
                        }
                    }
                    LiuxiaTextField(
                        value = feedbackContent,
                        onValueChange = { feedbackContent = it.take(1000) },
                        placeholder = "请描述遇到的问题或想要的新功能...",
                        singleLine = false
                    )
                    LiuxiaTextField(
                        value = feedbackContact,
                        onValueChange = { feedbackContact = it.take(120) },
                        placeholder = "联系方式（选填：邮箱 / QQ / 微信）"
                    )
                    feedbackSubmitError?.let { err ->
                        Text(err, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.error)
                    }
                }
            },
            dismissButton = {
                TextButton(enabled = !sendingFeedback, onClick = { showUserFeedbackDialog = false }) {
                    Text("取消")
                }
            },
            confirmButton = {
                LiuxiaPrimaryButton(
                    text = if (sendingFeedback) "提交中..." else "提交反馈",
                    enabled = !sendingFeedback && feedbackContent.trim().length >= 2,
                    onClick = {
                        sendingFeedback = true
                        feedbackSubmitError = null
                        scope.launch {
                            apiClient.submitUserFeedback(
                                category = feedbackCategory,
                                content = feedbackContent.trim(),
                                contact = feedbackContact.trim(),
                                appVersion = BuildConfig.VERSION_NAME,
                                deviceModel = "${Build.BRAND} ${Build.MODEL}".trim()
                            ).onSuccess { ticketId ->
                                showUserFeedbackDialog = false
                                feedbackContent = ""
                                feedbackContact = ""
                                feedbackBanner = "感谢反馈！已生成工单 #$ticketId 并推送至开发者后台"
                            }.onFailure { err ->
                                feedbackSubmitError = err.message ?: "提交失败，请检查网络连接"
                            }
                            sendingFeedback = false
                        }
                    }
                )
            }
        )
    }
}
