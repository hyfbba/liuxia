package com.liuxia.app

import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AutoFixHigh
import androidx.compose.material.icons.rounded.GridView
import androidx.compose.material.icons.rounded.Person
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.rounded.SwapVert
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import com.liuxia.app.profile.AppUpdater
import com.liuxia.app.profile.ProfileScreen
import com.liuxia.core.common.CacheGovernance
import com.liuxia.core.common.SafeFileNames
import com.liuxia.core.network.EndpointStore
import com.liuxia.core.network.LiuxiaApiClient
import com.liuxia.core.network.ReleaseDto
import com.liuxia.core.ui.LiquidGlassBottomBar
import com.liuxia.core.ui.LiquidNavTab
import com.liuxia.core.ui.LiuxiaCardDefaults
import com.liuxia.core.ui.LiuxiaColors
import com.liuxia.core.ui.LiuxiaPageHeader
import com.liuxia.core.ui.LiuxiaPrimaryButton
import com.liuxia.core.ui.LiuxiaSegmentedTabs
import com.liuxia.core.ui.LiuxiaStatusBarProtection
import com.liuxia.core.ui.liuxiaBackdropSource
import com.liuxia.core.ui.rememberLiuxiaBackdrop
import com.liuxia.feature.docscan.ui.DocScanHubScreen
import com.liuxia.feature.media.ui.MediaStudioScreen
import com.liuxia.feature.transfer.engine.TransferCoordinator
import com.liuxia.feature.transfer.ui.TransferScreen
import com.liuxia.feature.vault.ui.QrCameraScannerDialog
import com.liuxia.feature.vault.ui.VaultAndToolsScreen
import kotlinx.coroutines.launch
import java.io.File
import kotlin.math.abs

@Composable
fun LiuxiaAppShell(
    endpointStore: EndpointStore,
    cacheGovernance: CacheGovernance,
    apiClient: LiuxiaApiClient,
    processingWorkDir: File,
    ocrRootDir: File,
    themeMode: String = "system",
    resolvedDarkTheme: Boolean = false,
    hapticsEnabled: Boolean = true,
    onHapticsChanged: (Boolean) -> Unit = {},
    onThemeModeChanged: (String) -> Unit = {}
) {
    val context = LocalContext.current
    val density = LocalDensity.current
    val scope = rememberCoroutineScope()
    val backdrop = rememberLiuxiaBackdrop()
    val coordinator = remember(context) {
        TransferCoordinator(context.applicationContext, endpointStore, cacheGovernance)
    }
    val transferState by coordinator.uiState.collectAsState()

    DisposableEffect(coordinator) {
        onDispose { coordinator.close() }
    }

    var startupUpdate by remember { mutableStateOf<ReleaseDto?>(null) }
    var startupUpdateProgress by remember { mutableStateOf<Float?>(null) }
    var startupUpdateError by remember { mutableStateOf<String?>(null) }
    val startupUpdater = remember(context, cacheGovernance) { AppUpdater(context, apiClient, cacheGovernance) }

    LaunchedEffect(Unit) {
        if (endpointStore.isAutoCheckUpdateEnabled()) {
            runCatching {
                apiClient.fetchCloudConfig(
                    brand = android.os.Build.BRAND,
                    model = android.os.Build.MODEL,
                    sdk = android.os.Build.VERSION.SDK_INT
                )
            }
            val primaryAbi = android.os.Build.SUPPORTED_ABIS.firstOrNull() ?: "arm64-v8a"
            apiClient.checkUpdate(
                versionCode = BuildConfig.VERSION_CODE,
                deviceHash = endpointStore.getDeviceHash(),
                model = android.os.Build.MODEL,
                sdk = android.os.Build.VERSION.SDK_INT,
                abi = primaryAbi
            ).onSuccess { rel ->
                if (rel != null) {
                    startupUpdate = rel
                }
            }
        }
    }

    val tabs = remember {
        listOf(
            LiquidNavTab("transfer", "互传", Icons.Rounded.SwapVert),
            LiquidNavTab("process", "工坊", Icons.Rounded.AutoFixHigh),
            LiquidNavTab("tools", "工具", Icons.Rounded.GridView),
            LiquidNavTab("profile", "我的", Icons.Rounded.Person)
        )
    }

    val pagerState = rememberPagerState(initialPage = 0, pageCount = { tabs.size })
    var processingSubTab by remember { mutableIntStateOf(0) } // 0 = 文档与水印, 1 = 视频工坊
    var pendingShareUris by remember { mutableStateOf<List<Uri>>(emptyList()) }
    var lowPowerGlass by remember { mutableStateOf(endpointStore.isLowPowerGlassEnabled()) }
    var showLiveQrScanner by remember { mutableStateOf(false) }
    var scannedNonTransferQr by remember { mutableStateOf<String?>(null) }

    val statusBarTop = WindowInsets.statusBars.asPaddingValues().calculateTopPadding()
    val navBarBottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
    val imeVisible = WindowInsets.ime.getBottom(density) > 0

    val contentPadding = PaddingValues(
        start = 18.dp,
        end = 18.dp,
        top = statusBarTop + 16.dp,
        bottom = if (imeVisible) 24.dp else navBarBottom + 108.dp
    )

    fun switchToTab(index: Int) {
        val clamped = index.coerceIn(0, tabs.lastIndex)
        if (clamped == pagerState.currentPage && abs(pagerState.currentPageOffsetFraction) < 0.01f) return
        scope.launch {
            pagerState.animateScrollToPage(
                page = clamped,
                animationSpec = spring(dampingRatio = 0.78f, stiffness = 380f)
            )
        }
    }

    // Standard Android back behavior: return to home tab before exiting app
    BackHandler(enabled = pagerState.currentPage != 0 && !showLiveQrScanner) {
        switchToTab(0)
    }

    val sendToComputer: (List<Uri>) -> Unit = { uris ->
        pendingShareUris = uris
        switchToTab(0)
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
    ) {
        // IMPORTANT: `liuxiaBackdropSource(backdrop)` MUST wrap `.background(...)` so the
        // captured backdrop layer includes the solid warm-alabaster/obsidian ground without holes.
        Box(
            modifier = Modifier
                .fillMaxSize()
                .liuxiaBackdropSource(backdrop)
                .background(MaterialTheme.colorScheme.background)
        ) {
            HorizontalPager(
                state = pagerState,
                beyondViewportPageCount = 1,
                modifier = Modifier.fillMaxSize()
            ) { page ->
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .graphicsLayer {
                            val pageOffset = abs(pagerState.getOffsetDistanceInPages(page)).coerceIn(0f, 1f)
                            val scale = 1f - 0.022f * pageOffset
                            scaleX = scale
                            scaleY = scale
                            alpha = 1f - 0.14f * pageOffset
                        }
                ) {
                    when (page) {
                        0 -> TransferScreen(
                            coordinator = coordinator,
                            pendingShareUris = pendingShareUris,
                            onConsumePendingShares = { pendingShareUris = emptyList() },
                            onOpenQrScanner = { showLiveQrScanner = true },
                            contentPadding = contentPadding
                        )
                        1 -> Column(modifier = Modifier.fillMaxSize()) {
                            Column(
                                modifier = Modifier.padding(
                                    start = 18.dp,
                                    end = 18.dp,
                                    top = statusBarTop + 16.dp,
                                    bottom = 10.dp
                                ),
                                verticalArrangement = Arrangement.spacedBy(14.dp)
                            ) {
                                LiuxiaPageHeader(
                                    title = "本地工坊",
                                    subtitle = "全离线文档扫描、模板水印脱敏与硬件视频处理"
                                )
                                LiuxiaSegmentedTabs(
                                    labels = listOf("文档与水印", "视频工坊"),
                                    selectedIndex = processingSubTab,
                                    onSelect = { processingSubTab = it }
                                )
                            }
                            val subPadding = PaddingValues(
                                start = 18.dp,
                                end = 18.dp,
                                top = 6.dp,
                                bottom = if (imeVisible) 24.dp else navBarBottom + 108.dp
                            )
                            AnimatedContent(
                                targetState = processingSubTab,
                                transitionSpec = {
                                    val dir = if (targetState > initialState) 1 else -1
                                    val slideSpring = spring<IntOffset>(dampingRatio = 0.86f, stiffness = 420f)
                                    (slideInHorizontally(slideSpring) { it / 7 * dir } + fadeIn(tween(200)))
                                        .togetherWith(slideOutHorizontally(slideSpring) { -it / 7 * dir } + fadeOut(tween(140)))
                                },
                                label = "processing_subtab_transition"
                            ) { sub ->
                                if (sub == 0) {
                                    DocScanHubScreen(
                                        workDir = processingWorkDir,
                                        ocrRootDir = ocrRootDir,
                                        apiClient = apiClient,
                                        onSendToComputer = sendToComputer,
                                        contentPadding = subPadding
                                    )
                                } else {
                                    MediaStudioScreen(
                                        workDir = processingWorkDir,
                                        apiClient = apiClient,
                                        onSendToComputer = sendToComputer,
                                        contentPadding = subPadding
                                    )
                                }
                            }
                        }
                        2 -> VaultAndToolsScreen(
                            workDir = processingWorkDir,
                            externalScannedQrText = scannedNonTransferQr,
                            onConsumeExternalScannedQr = { scannedNonTransferQr = null },
                            onSendToComputer = sendToComputer,
                            onOpenLiveQrScanner = { showLiveQrScanner = true },
                            onTransferQrScanned = { rawQr ->
                                coordinator.handleScannedQr(rawQr)
                                switchToTab(0)
                            },
                            contentPadding = contentPadding
                        )
                        else -> ProfileScreen(
                            endpointStore = endpointStore,
                            cacheGovernance = cacheGovernance,
                            apiClient = apiClient,
                            offlineLanUrl = transferState.offlineLanUrl,
                            strictLanOnly = transferState.strictLanOnly,
                            saveLocationLabel = transferState.saveLocationLabel,
                            autoCleanTemp = transferState.autoCleanTemp,
                            deleteSourceAfterSend = transferState.deleteSourceAfterSend,
                            lowPowerGlass = lowPowerGlass,
                            hapticsEnabled = hapticsEnabled,
                            themeMode = themeMode,
                            isVisible = pagerState.currentPage == 3,
                            onToggleStrictLanOnly = coordinator::setStrictLanOnly,
                            onUpdateSaveTreeUri = coordinator::updateSaveTreeUri,
                            onToggleAutoCleanTemp = coordinator::setAutoCleanTemp,
                            onToggleDeleteSourceAfterSend = coordinator::setDeleteSourceAfterSend,
                            onToggleLowPowerGlass = { enabled ->
                                lowPowerGlass = enabled
                                endpointStore.setLowPowerGlassEnabled(enabled)
                            },
                            onToggleHaptics = onHapticsChanged,
                            onThemeModeChanged = onThemeModeChanged,
                            onTransferServerSaved = {
                                coordinator.connectSignaling()
                            },
                            onNavigateTab = ::switchToTab,
                            contentPadding = contentPadding
                        )
                    }
                }
            }
        }

        // Top subtle status-bar gradient scrim per edge-to-edge guidelines
        LiuxiaStatusBarProtection(modifier = Modifier.align(Alignment.TopCenter))

        // Floating Liquid Glass / Low-Power Capsule Bar — glides down automatically when keyboard opens
        AnimatedVisibility(
            visible = !imeVisible,
            enter = slideInVertically(spring(dampingRatio = 0.84f, stiffness = 420f)) { it } + fadeIn(tween(180)),
            exit = slideOutVertically(spring(dampingRatio = 0.90f, stiffness = 480f)) { it } + fadeOut(tween(130)),
            modifier = Modifier.align(Alignment.BottomCenter)
        ) {
            LiquidGlassBottomBar(
                tabs = tabs,
                selectedIndex = pagerState.currentPage,
                pageOffsetFraction = pagerState.currentPageOffsetFraction,
                backdrop = backdrop,
                hapticsEnabled = hapticsEnabled,
                lowPowerMode = lowPowerGlass,
                darkThemeOverride = resolvedDarkTheme,
                onSelect = ::switchToTab
            )
        }

        // Real Live CameraX + ZXing QR Scanner Overlay (reachable from both Transfer & Tools)
        if (showLiveQrScanner) {
            QrCameraScannerDialog(
                onResult = { rawQr ->
                    showLiveQrScanner = false
                    val trimmed = rawQr.trim()
                    if (trimmed.startsWith("{") && trimmed.contains("\"code\"")) {
                        coordinator.handleScannedQr(trimmed)
                        switchToTab(0)
                    } else {
                        scannedNonTransferQr = trimmed
                        switchToTab(2)
                    }
                },
                onPickFromGallery = {
                    switchToTab(2)
                },
                onDismiss = { showLiveQrScanner = false }
            )
        }

        // Automatic Startup Update Dialog (triggered when Admin Console publishes a newer versionCode)
        startupUpdate?.let { rel ->
            AlertDialog(
                onDismissRequest = {
                    if (!rel.forceUpdate && startupUpdateProgress == null) startupUpdate = null
                },
                shape = LiuxiaCardDefaults.CardShape,
                containerColor = MaterialTheme.colorScheme.surface,
                title = { Text("发现新版流匣 v${rel.versionName}") },
                text = {
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text(
                            text = "安装包体积 ${SafeFileNames.formatBytes(rel.fileSize)}（${rel.abi}），下载后自动校验 SHA-256 完整性。",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                        if (rel.changelog.isNotBlank()) {
                            Text(
                                text = rel.changelog,
                                style = MaterialTheme.typography.bodyMedium
                            )
                        }
                        startupUpdateProgress?.let { p ->
                            LinearProgressIndicator(
                                progress = { p },
                                color = LiuxiaColors.Azure,
                                trackColor = MaterialTheme.colorScheme.surfaceVariant,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(CircleShape)
                            )
                        }
                        startupUpdateError?.let { err ->
                            Text(err, style = MaterialTheme.typography.labelMedium, color = LiuxiaColors.Danger)
                        }
                    }
                },
                dismissButton = {
                    if (!rel.forceUpdate) {
                        TextButton(
                            enabled = startupUpdateProgress == null,
                            onClick = { startupUpdate = null }
                        ) { Text("稍后更新") }
                    }
                },
                confirmButton = {
                    LiuxiaPrimaryButton(
                        text = if (startupUpdateProgress != null) "正在下载校验..." else "立即更新",
                        enabled = startupUpdateProgress == null,
                        onClick = {
                            startupUpdateError = null
                            startupUpdateProgress = 0.05f
                            scope.launch {
                                startupUpdater.downloadVerifyAndInstall(rel) { startupUpdateProgress = it }
                                    .onSuccess {
                                        startupUpdateProgress = null
                                        startupUpdate = null
                                    }
                                    .onFailure { err ->
                                        startupUpdateProgress = null
                                        startupUpdateError = err.message ?: "更新失败"
                                    }
                            }
                        }
                    )
                }
            )
        }
    }
}
