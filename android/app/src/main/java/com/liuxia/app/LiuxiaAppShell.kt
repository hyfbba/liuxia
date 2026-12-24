package com.liuxia.app

import android.net.Uri
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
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
import java.io.File

@Composable
fun LiuxiaAppShell(
    endpointStore: EndpointStore,
    cacheGovernance: CacheGovernance,
    apiClient: LiuxiaApiClient,
    processingWorkDir: File,
    ocrRootDir: File
) {
    val context = LocalContext.current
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

    var selectedTab by remember { mutableIntStateOf(0) }
    var processingSubTab by remember { mutableIntStateOf(0) } // 0 = 文档与图像, 1 = 视频工坊
    var pendingShareUris by remember { mutableStateOf<List<Uri>>(emptyList()) }
    var lowPowerGlass by remember { mutableStateOf(endpointStore.isLowPowerGlassEnabled()) }
    var showLiveQrScanner by remember { mutableStateOf(false) }
    var scannedNonTransferQr by remember { mutableStateOf<String?>(null) }

    val tabs = remember {
        listOf(
            LiquidNavTab("transfer", "互传", Icons.Rounded.SwapVert),
            LiquidNavTab("process", "处理", Icons.Rounded.AutoFixHigh),
            LiquidNavTab("tools", "工具", Icons.Rounded.GridView),
            LiquidNavTab("profile", "我的", Icons.Rounded.Person)
        )
    }

    val statusBarTop = WindowInsets.statusBars.asPaddingValues().calculateTopPadding()
    val navBarBottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
    val contentPadding = PaddingValues(
        start = 18.dp,
        end = 18.dp,
        top = statusBarTop + 16.dp,
        bottom = navBarBottom + 108.dp
    )

    val sendToComputer: (List<Uri>) -> Unit = { uris ->
        pendingShareUris = uris
        selectedTab = 0
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
    ) {
        // Content layer marked with `liuxiaBackdropSource` so the crystal Liquid Glass bar refracts live content
        Box(
            modifier = Modifier
                .fillMaxSize()
                .liuxiaBackdropSource(backdrop)
        ) {
            AnimatedContent(
                targetState = selectedTab,
                transitionSpec = {
                    (fadeIn(tween(220)) + slideInVertically(tween(260)) { it / 28 })
                        .togetherWith(fadeOut(tween(150)))
                },
                label = "main_tab_transition"
            ) { targetTab ->
                when (targetTab) {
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
                                subtitle = "全离线文档扫描、隐私脱敏与硬件视频处理"
                            )
                            LiuxiaSegmentedTabs(
                                labels = listOf("文档与图像", "视频工坊"),
                                selectedIndex = processingSubTab,
                                onSelect = { processingSubTab = it }
                            )
                        }
                        val subPadding = PaddingValues(
                            start = 18.dp,
                            end = 18.dp,
                            top = 6.dp,
                            bottom = navBarBottom + 108.dp
                        )
                        AnimatedContent(
                            targetState = processingSubTab,
                            transitionSpec = { fadeIn(tween(200)).togetherWith(fadeOut(tween(140))) },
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
                            selectedTab = 0
                        },
                        contentPadding = contentPadding
                    )
                    else -> ProfileScreen(
                        endpointStore = endpointStore,
                        cacheGovernance = cacheGovernance,
                        apiClient = apiClient,
                        offlineLanUrl = transferState.offlineLanUrl,
                        lowPowerGlass = lowPowerGlass,
                        onToggleLowPowerGlass = { enabled ->
                            lowPowerGlass = enabled
                            endpointStore.setLowPowerGlassEnabled(enabled)
                        },
                        onTransferServerSaved = {
                            coordinator.connectSignaling()
                        },
                        contentPadding = contentPadding
                    )
                }
            }
        }

        // Top subtle status-bar gradient scrim per edge-to-edge guidelines
        LiuxiaStatusBarProtection(modifier = Modifier.align(Alignment.TopCenter))

        // Crystal iOS 26/27-aligned Liquid Glass floating capsule bottom bar (zero blue tint)
        LiquidGlassBottomBar(
            tabs = tabs,
            selectedIndex = selectedTab,
            backdrop = backdrop,
            lowPowerMode = lowPowerGlass,
            onSelect = { selectedTab = it },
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
                        selectedTab = 0
                    } else {
                        scannedNonTransferQr = trimmed
                        selectedTab = 2
                    }
                },
                onPickFromGallery = {
                    selectedTab = 2
                },
                onDismiss = { showLiveQrScanner = false }
            )
        }
    }
}
