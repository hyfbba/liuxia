package com.liuxia.app

import android.net.Uri
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AutoFixHigh
import androidx.compose.material.icons.rounded.GridView
import androidx.compose.material.icons.rounded.Person
import androidx.compose.material.icons.rounded.SwapVert
import androidx.compose.material3.MaterialTheme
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.liuxia.app.profile.ProfileScreen
import com.liuxia.core.common.CacheGovernance
import com.liuxia.core.network.EndpointStore
import com.liuxia.core.network.LiuxiaApiClient
import com.liuxia.core.ui.LiquidGlassBottomBar
import com.liuxia.core.ui.LiquidNavTab
import com.liuxia.core.ui.LiuxiaPageHeader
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

@Composable
fun LiuxiaAppShell(
    endpointStore: EndpointStore,
    cacheGovernance: CacheGovernance,
    apiClient: LiuxiaApiClient,
    processingWorkDir: File,
    ocrRootDir: File,
    themeMode: String = "system",
    resolvedDarkTheme: Boolean = false,
    onThemeModeChanged: (String) -> Unit = {}
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val backdrop = rememberLiuxiaBackdrop()
    val coordinator = remember(context) {
        TransferCoordinator(context.applicationContext, endpointStore, cacheGovernance)
    }
    val transferState by coordinator.uiState.collectAsState()

    DisposableEffect(coordinator) {
        onDispose { coordinator.close() }
    }

    LaunchedEffect(Unit) {
        if (endpointStore.isAutoCheckUpdateEnabled()) {
            runCatching {
                apiClient.fetchCloudConfig(
                    brand = android.os.Build.BRAND,
                    model = android.os.Build.MODEL,
                    sdk = android.os.Build.VERSION.SDK_INT
                )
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
    var hapticsEnabled by remember { mutableStateOf(endpointStore.isHapticsEnabled()) }
    var showLiveQrScanner by remember { mutableStateOf(false) }
    var scannedNonTransferQr by remember { mutableStateOf<String?>(null) }

    val statusBarTop = WindowInsets.statusBars.asPaddingValues().calculateTopPadding()
    val navBarBottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
    val contentPadding = PaddingValues(
        start = 18.dp,
        end = 18.dp,
        top = statusBarTop + 16.dp,
        bottom = navBarBottom + 110.dp
    )

    fun switchToTab(index: Int) {
        scope.launch {
            pagerState.animateScrollToPage(
                page = index.coerceIn(0, tabs.lastIndex),
                animationSpec = spring(dampingRatio = 0.86f, stiffness = 360f)
            )
        }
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
        // HorizontalPager wrapped in `liuxiaBackdropSource` so the Liquid Glass bar refracts live scrolling content
        HorizontalPager(
            state = pagerState,
            beyondViewportPageCount = 1,
            modifier = Modifier
                .fillMaxSize()
                .liuxiaBackdropSource(backdrop)
        ) { page ->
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
                        bottom = navBarBottom + 110.dp
                    )
                    AnimatedContent(
                        targetState = processingSubTab,
                        transitionSpec = {
                            val dir = if (targetState > initialState) 1 else -1
                            (slideInHorizontally(tween(240)) { it / 6 * dir } + fadeIn(tween(220)))
                                .togetherWith(slideOutHorizontally(tween(180)) { -it / 6 * dir } + fadeOut(tween(140)))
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
                    onToggleStrictLanOnly = coordinator::setStrictLanOnly,
                    onUpdateSaveTreeUri = coordinator::updateSaveTreeUri,
                    onToggleAutoCleanTemp = coordinator::setAutoCleanTemp,
                    onToggleDeleteSourceAfterSend = coordinator::setDeleteSourceAfterSend,
                    onToggleLowPowerGlass = { enabled ->
                        lowPowerGlass = enabled
                        endpointStore.setLowPowerGlassEnabled(enabled)
                    },
                    onToggleHaptics = { enabled ->
                        hapticsEnabled = enabled
                        endpointStore.setHapticsEnabled(enabled)
                    },
                    onThemeModeChanged = onThemeModeChanged,
                    onTransferServerSaved = {
                        coordinator.connectSignaling()
                    },
                    onNavigateTab = ::switchToTab,
                    contentPadding = contentPadding
                )
            }
        }

        // Top subtle status-bar gradient scrim per edge-to-edge guidelines
        LiuxiaStatusBarProtection(modifier = Modifier.align(Alignment.TopCenter))

        // True Kyant0/AndroidLiquidGlass floating refraction droplet bar synced 1:1 with HorizontalPager
        LiquidGlassBottomBar(
            tabs = tabs,
            selectedIndex = pagerState.currentPage,
            pageOffsetFraction = pagerState.currentPageOffsetFraction,
            backdrop = backdrop,
            hapticsEnabled = hapticsEnabled,
            lowPowerMode = lowPowerGlass,
            darkThemeOverride = resolvedDarkTheme,
            onSelect = ::switchToTab,
            modifier = Modifier.align(Alignment.BottomCenter)
        )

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
    }
}
