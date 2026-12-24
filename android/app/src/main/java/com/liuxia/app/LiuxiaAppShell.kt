package com.liuxia.app

import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AutoFixHigh
import androidx.compose.material.icons.rounded.Build
import androidx.compose.material.icons.rounded.Person
import androidx.compose.material.icons.rounded.SwapHoriz
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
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
import com.liuxia.core.ui.liuxiaBackdropSource
import com.liuxia.core.ui.rememberLiuxiaBackdrop
import com.liuxia.feature.docscan.ui.DocScanHubScreen
import com.liuxia.feature.media.ui.MediaStudioScreen
import com.liuxia.feature.transfer.engine.TransferCoordinator
import com.liuxia.feature.transfer.ui.TransferScreen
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
    var processingSubTab by remember { mutableIntStateOf(0) } // 0 = 文档扫描/PDF/OCR, 1 = 音视频工坊
    var pendingShareUris by remember { mutableStateOf<List<Uri>>(emptyList()) }
    var lowPowerGlass by remember { mutableStateOf(endpointStore.isLowPowerGlassEnabled()) }

    val tabs = remember {
        listOf(
            LiquidNavTab("transfer", "互传", Icons.Rounded.SwapHoriz),
            LiquidNavTab("process", "处理", Icons.Rounded.AutoFixHigh),
            LiquidNavTab("tools", "工具", Icons.Rounded.Build),
            LiquidNavTab("profile", "我的", Icons.Rounded.Person)
        )
    }

    val statusBarTop = WindowInsets.statusBars.asPaddingValues().calculateTopPadding()
    val navBarBottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
    val contentPadding = PaddingValues(
        start = 16.dp,
        end = 16.dp,
        top = statusBarTop + 14.dp,
        bottom = navBarBottom + 104.dp // Clear floating Liquid Glass capsule bar while scrolling underneath it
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
        // Content layer marked with `liuxiaBackdropSource` so the floating iOS 26/27 Liquid Glass bar refracts live scrolled content
        Box(
            modifier = Modifier
                .fillMaxSize()
                .liuxiaBackdropSource(backdrop)
        ) {
            when (selectedTab) {
                0 -> TransferScreen(
                    coordinator = coordinator,
                    pendingShareUris = pendingShareUris,
                    onConsumePendingShares = { pendingShareUris = emptyList() },
                    onOpenQrScanner = { selectedTab = 2 },
                    contentPadding = contentPadding
                )
                1 -> Column(modifier = Modifier.fillMaxSize()) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(start = 16.dp, end = 16.dp, top = statusBarTop + 12.dp),
                        horizontalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        FilterChip(
                            selected = processingSubTab == 0,
                            onClick = { processingSubTab = 0 },
                            label = { Text("文档扫描 · PDF · OCR") }
                        )
                        FilterChip(
                            selected = processingSubTab == 1,
                            onClick = { processingSubTab = 1 },
                            label = { Text("音视频工坊") }
                        )
                    }
                    val subPadding = PaddingValues(
                        start = 16.dp,
                        end = 16.dp,
                        top = 8.dp,
                        bottom = navBarBottom + 104.dp
                    )
                    if (processingSubTab == 0) {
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
                2 -> VaultAndToolsScreen(
                    workDir = processingWorkDir,
                    onSendToComputer = sendToComputer,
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

        // CoolApk-origin Liquid Glass floating capsule bottom navigation bar (aligned to iOS 26/27 aesthetics)
        LiquidGlassBottomBar(
            tabs = tabs,
            selectedIndex = selectedTab,
            backdrop = backdrop,
            lowPowerMode = lowPowerGlass,
            onSelect = { selectedTab = it },
            modifier = Modifier.align(Alignment.BottomCenter)
        )
    }
}
