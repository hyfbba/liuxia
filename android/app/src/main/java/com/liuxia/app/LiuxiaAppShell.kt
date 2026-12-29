package com.liuxia.app

import android.graphics.BitmapFactory
import android.net.Uri
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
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
import androidx.compose.foundation.interaction.collectIsDraggedAsState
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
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
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.liuxia.app.profile.AppUpdater
import com.liuxia.app.profile.ProfileScreen
import com.liuxia.core.common.CacheGovernance
import com.liuxia.core.common.CrashLogStore
import com.liuxia.core.common.SafeFileNames
import com.liuxia.core.network.AnnouncementDto
import com.liuxia.core.network.DownloadProgress
import com.liuxia.core.network.EndpointStore
import com.liuxia.core.network.LiuxiaApiClient
import com.liuxia.core.network.ReleaseDto
import com.liuxia.core.network.RemoteDeviceCommand
import com.liuxia.core.ui.LiquidGlassBottomBar
import com.liuxia.core.ui.LiquidNavTab
import com.liuxia.core.ui.LiuxiaAnnouncementItem
import com.liuxia.core.ui.LiuxiaAnnouncementSheetDialog
import com.liuxia.core.ui.LiuxiaCardDefaults
import com.liuxia.core.ui.LiuxiaColors
import com.liuxia.core.ui.LiuxiaHaptics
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
import com.liuxia.feature.vault.QrToolEngine
import com.liuxia.feature.vault.ui.QrCameraScannerDialog
import com.liuxia.feature.vault.ui.VaultAndToolsScreen
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs

@Composable
fun LiuxiaAppShell(
    coordinator: TransferCoordinator,
    endpointStore: EndpointStore,
    cacheGovernance: CacheGovernance,
    apiClient: LiuxiaApiClient,
    processingWorkDir: File,
    ocrRootDir: File,
    externalIncomingUris: List<Uri> = emptyList(),
    onConsumeExternalIncomingUris: () -> Unit = {},
    externalIncomingText: String? = null,
    onConsumeExternalIncomingText: () -> Unit = {},
    shortcutAction: String? = null,
    onConsumeShortcutAction: () -> Unit = {},
    themeMode: String = "system",
    themePreset: String = "obsidian",
    customAccentArgb: Int = 0xFF1A5D47.toInt(),
    resolvedDarkTheme: Boolean = false,
    hapticsEnabled: Boolean = true,
    onHapticsChanged: (Boolean) -> Unit = {},
    onThemeModeChanged: (String) -> Unit = {},
    onThemePresetChanged: (String) -> Unit = {},
    onCustomAccentChanged: (Int) -> Unit = {}
) {
    val context = LocalContext.current
    val view = androidx.compose.ui.platform.LocalView.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val density = LocalDensity.current
    val scope = rememberCoroutineScope()
    val backdrop = rememberLiuxiaBackdrop()
    val transferState by coordinator.uiState.collectAsState()
    val cacheRevision by cacheGovernance.cacheRevision.collectAsState()
    val pushedAnnouncements by coordinator.liveAnnouncements.collectAsState()
    val wsConnectedTick by coordinator.wsConnectedTick.collectAsState()
    val releaseUpdateTick by coordinator.releaseUpdateTick.collectAsState()

    var startupUpdate by remember { mutableStateOf<ReleaseDto?>(null) }
    var startupUpdateProgress by remember { mutableStateOf<DownloadProgress?>(null) }
    var startupUpdateError by remember { mutableStateOf<String?>(null) }
    val startupUpdater = remember(context, cacheGovernance) { AppUpdater(context, apiClient, cacheGovernance) }

    // Global live announcements pushed in sub-second latency over WebSocket (plus HTTP fallback on cold start)
    var activeAnnouncements by remember { mutableStateOf<List<AnnouncementDto>>(emptyList()) }
    var popupAnnouncement by remember { mutableStateOf<AnnouncementDto?>(null) }
    var manualAnnouncementSheetOpen by remember { mutableStateOf(false) }

    fun applyAnnouncementsList(list: List<AnnouncementDto>, playHapticOnNew: Boolean) {
        val matched = list.filter { ann ->
            ann.targetVersion.isBlank() ||
                ann.targetVersion.equals(BuildConfig.VERSION_NAME, ignoreCase = true) ||
                ann.targetVersion.equals("v${BuildConfig.VERSION_NAME}", ignoreCase = true)
        }
        activeAnnouncements = matched
        val top = matched.firstOrNull()
        if (top == null) {
            // Admin deleted or disabled all notices -> dismiss open popup immediately!
            popupAnnouncement = null
            manualAnnouncementSheetOpen = false
            return
        }
        val currentPopup = popupAnnouncement
        if (currentPopup != null && matched.none { it.id == currentPopup.id }) {
            popupAnnouncement = null
        }
        if (top.signature != endpointStore.getLastDismissedAnnouncementSig()) {
            val isFreshArrival = popupAnnouncement?.signature != top.signature
            popupAnnouncement = top
            if (playHapticOnNew && isFreshArrival) {
                LiuxiaHaptics.tabTick(view, hapticsEnabled)
            }
        }
    }

    suspend fun refreshAnnouncements() {
        apiClient.fetchActiveAnnouncements(BuildConfig.VERSION_NAME).onSuccess { list ->
            applyAnnouncementsList(list, playHapticOnNew = false)
        }
    }

    // Real-time sub-second WebSocket announcement push consumer (zero 35s polling delay, zero app restart!)
    LaunchedEffect(pushedAnnouncements) {
        val liveList = pushedAnnouncements ?: return@LaunchedEffect
        applyAnnouncementsList(liveList, playHapticOnNew = true)
    }

    // Real-time release update push consumer (when Admin publishes a new APK while app is open)
    LaunchedEffect(releaseUpdateTick) {
        if (releaseUpdateTick <= 0L || !endpointStore.isAutoCheckUpdateEnabled()) return@LaunchedEffect
        val primaryAbi = android.os.Build.SUPPORTED_ABIS.firstOrNull() ?: "arm64-v8a"
        apiClient.checkUpdate(
            versionCode = BuildConfig.VERSION_CODE,
            deviceHash = endpointStore.getDeviceHash(),
            model = android.os.Build.MODEL,
            sdk = android.os.Build.VERSION.SDK_INT,
            abi = primaryAbi
        ).onSuccess { rel ->
            if (rel != null) startupUpdate = rel
        }
    }

    var lowPowerGlass by remember { mutableStateOf(endpointStore.isLowPowerGlassEnabled()) }

    LaunchedEffect(Unit) {
        coordinator.connectSignalingIfNeeded()
        if (endpointStore.isAutoCheckUpdateEnabled()) {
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
            apiClient.fetchCloudConfig(android.os.Build.BRAND, android.os.Build.MODEL, android.os.Build.VERSION.SDK_INT)
                .onSuccess { cfg ->
                    if (cfg.lowPowerGlass && !lowPowerGlass && !endpointStore.hasUserLowPowerGlassPreference()) {
                        lowPowerGlass = true
                    }
                }
        }
    }

    // Lifecycle-aware foreground signaling connection & fallback announcement sync (primary push is sub-second WS!)
    LaunchedEffect(lifecycleOwner) {
        lifecycleOwner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            coordinator.setForegroundActive(true)
            coordinator.ensureSignalingConnected()
            // Immediate HTTP fetch on resume as belt-and-suspenders while WS handshake completes
            refreshAnnouncements()
            try {
                while (isActive) {
                    delay(60_000L)
                    coordinator.ensureSignalingConnected()
                    refreshAnnouncements()
                }
            } finally {
                coordinator.setForegroundActive(false)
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
    val isPagerDragged by pagerState.interactionSource.collectIsDraggedAsState()
    var pagerSwipeActive by remember { mutableStateOf(false) }
    var requestedTab by rememberSaveable { mutableIntStateOf(0) }
    var pagerScrollJob by remember { mutableStateOf<Job?>(null) }
    var processingSubTab by rememberSaveable { mutableIntStateOf(0) } // 0 = 文档与水印, 1 = 视频工坊

    val activeModuleLabel = when (requestedTab) {
        0 -> "局域网互传"
        1 -> if (processingSubTab == 0) "文档与水印工坊" else "硬件视频工坊"
        2 -> "保险箱与工具"
        else -> "我的与设置"
    }

    val presenceGen = remember { java.util.concurrent.atomic.AtomicLong(0L) }
    val bgPresenceJob = remember { mutableStateOf<Job?>(null) }
    var pendingRemoteDiagCmd by remember { mutableStateOf<RemoteDeviceCommand?>(null) }

    suspend fun uploadRemoteDiagnosticBundle(cmd: RemoteDeviceCommand) {
        val bundle = withContext(Dispatchers.IO) {
            CrashLogStore.buildDiagnosticBundle(context, includeBreadcrumbs = true)
        }
        apiClient.submitOptInTelemetry(
            appVersion = BuildConfig.VERSION_NAME,
            versionCode = BuildConfig.VERSION_CODE,
            brand = android.os.Build.BRAND,
            model = android.os.Build.MODEL,
            sdk = android.os.Build.VERSION.SDK_INT,
            module = "remote_diag",
            errorType = "AdminRequestedDiag",
            rawStackTrace = bundle,
            durationMs = 0L,
            severity = "info",
            userNote = cmd.message.ifBlank { "响应管理控制台远程诊断拉取" },
            deviceHash = endpointStore.getDeviceHash()
        )
    }

    suspend fun handleRemoteCommands(commands: List<RemoteDeviceCommand>) {
        for (cmd in commands) {
            when (cmd.type) {
                "request_diag" -> {
                    if (endpointStore.isTelemetryOptIn()) {
                        uploadRemoteDiagnosticBundle(cmd)
                    } else {
                        withContext(Dispatchers.Main) {
                            pendingRemoteDiagCmd = cmd
                        }
                    }
                }
                "toast_notice" -> {
                    if (cmd.message.isNotBlank()) {
                        withContext(Dispatchers.Main) {
                            Toast.makeText(context, "站长提醒：${cmd.message}", Toast.LENGTH_LONG).show()
                        }
                    }
                }
            }
        }
    }

    // Real-time sub-second WebSocket remote command executor (instant toast_notice / request_diag!)
    LaunchedEffect(coordinator) {
        coordinator.remoteCommands.collect { cmd ->
            handleRemoteCommands(listOf(cmd))
        }
    }

    // Lifecycle-aware foreground device presence driven over live WebSocket (with HTTP fallback if WS connecting)
    LaunchedEffect(lifecycleOwner, activeModuleLabel, wsConnectedTick) {
        lifecycleOwner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            bgPresenceJob.value?.cancel()
            val myGen = presenceGen.incrementAndGet()
            while (isActive) {
                val payload = DevicePresenceCollector.collect(
                    context = context,
                    endpointStore = endpointStore,
                    currentView = activeModuleLabel,
                    status = "online"
                )
                val sentOverWs = coordinator.sendPresenceOverWs(payload)
                if (sentOverWs) {
                    delay(20_000L)
                } else {
                    val res = apiClient.sendDevicePresence(payload)
                    if (res.isSuccess) {
                        val cmds = res.getOrDefault(emptyList())
                        if (cmds.isNotEmpty() && presenceGen.get() == myGen) {
                            handleRemoteCommands(cmds)
                        }
                        delay(15_000L)
                    } else {
                        delay(3_000L)
                    }
                }
            }
        }
    }

    // CRITICAL: Instant offline when user exits/closes/backgrounds the app (zero 120s ghost device!)
    // Uses application-scoped coroutine so Activity ON_DESTROY never cancels the outgoing HTTP offline beacon,
    // and skips teardown during configuration changes (rotation / theme switch).
    DisposableEffect(lifecycleOwner) {
        val appScope = (context.applicationContext as? LiuxiaApplication)?.appScope
            ?: kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.SupervisorJob() + Dispatchers.IO)
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_STOP) {
                if ((context as? android.app.Activity)?.isChangingConfigurations == true) {
                    return@LifecycleEventObserver
                }
                val stopGen = presenceGen.incrementAndGet()
                bgPresenceJob.value?.cancel()
                val disconnected = coordinator.sendOfflineAndPauseSignaling()
                bgPresenceJob.value = appScope.launch {
                    if (presenceGen.get() != stopGen) return@launch
                    if (disconnected) {
                        val offPayload = DevicePresenceCollector.collect(
                            context = context,
                            endpointStore = endpointStore,
                            currentView = "已退出",
                            status = "offline"
                        )
                        apiClient.sendDevicePresence(offPayload)
                    } else {
                        val txPayload = DevicePresenceCollector.collect(
                            context = context,
                            endpointStore = endpointStore,
                            currentView = "后台传输中",
                            status = "online"
                        )
                        if (!coordinator.sendPresenceOverWs(txPayload)) {
                            apiClient.sendDevicePresence(txPayload)
                        }
                    }
                }
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            // Do NOT cancel bgPresenceJob here — Activity finish/destroy fires onDispose immediately after ON_STOP!
            lifecycleOwner.lifecycle.removeObserver(observer)
        }
    }
    var pendingShareUris by remember { mutableStateOf<List<Uri>>(emptyList()) }
    var pendingWatermarkUri by remember { mutableStateOf<Uri?>(null) }
    var pendingEncryptUri by remember { mutableStateOf<Uri?>(null) }
    var showLiveQrScanner by remember { mutableStateOf(false) }
    var scannedNonTransferQr by remember { mutableStateOf<String?>(null) }

    val galleryQrLauncher = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        uri ?: return@rememberLauncherForActivityResult
        scope.launch {
            val decoded = withContext(Dispatchers.IO) {
                runCatching {
                    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                    context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
                    var sample = 1
                    while (bounds.outWidth / sample > 1600 || bounds.outHeight / sample > 1600) sample *= 2
                    val opts = BitmapFactory.Options().apply { inSampleSize = sample }
                    val bmp = context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, opts) }
                        ?: return@runCatching null
                    try {
                        QrToolEngine.decodeFromBitmap(bmp).getOrNull()
                    } finally {
                        bmp.recycle()
                    }
                }.getOrNull()
            }
            if (!decoded.isNullOrBlank()) {
                val trimmed = decoded.trim()
                val isTransferQr = (trimmed.startsWith("{") && trimmed.contains("\"code\"")) ||
                    trimmed.startsWith("liuxia://lan2", ignoreCase = true)
                if (isTransferQr) {
                    coordinator.handleScannedQr(trimmed)
                    requestedTab = 0
                    pagerScrollJob?.cancel()
                    pagerScrollJob = scope.launch {
                        pagerState.animateScrollToPage(0, animationSpec = spring(dampingRatio = 1f, stiffness = 480f))
                    }
                } else {
                    scannedNonTransferQr = trimmed
                    requestedTab = 2
                    pagerScrollJob?.cancel()
                    pagerScrollJob = scope.launch {
                        pagerState.animateScrollToPage(2, animationSpec = spring(dampingRatio = 1f, stiffness = 480f))
                    }
                }
            } else {
                Toast.makeText(context, "未在选中图片中识别到有效二维码", Toast.LENGTH_SHORT).show()
            }
        }
    }

    LaunchedEffect(isPagerDragged, pagerState.isScrollInProgress, pagerState.settledPage) {
        if (isPagerDragged) {
            pagerSwipeActive = true
        } else if (!pagerState.isScrollInProgress) {
            if (pagerScrollJob?.isActive != true) {
                requestedTab = pagerState.settledPage
            }
            if (pagerSwipeActive) {
                pagerSwipeActive = false
            }
        }
    }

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
        requestedTab = clamped
        pagerSwipeActive = false
        if (clamped == pagerState.currentPage && abs(pagerState.currentPageOffsetFraction) < 0.01f) return
        pagerScrollJob?.cancel()
        pagerScrollJob = scope.launch {
            pagerState.animateScrollToPage(
                page = clamped,
                animationSpec = spring(dampingRatio = 0.92f, stiffness = 560f)
            )
        }
    }

    // Standard Android back behavior: return to home tab before exiting app
    LaunchedEffect(shortcutAction) {
        when (shortcutAction) {
            MainActivity.ACTION_SCAN_TRANSFER -> {
                switchToTab(0)
                showLiveQrScanner = true
                onConsumeShortcutAction()
            }
            MainActivity.ACTION_DOC_STUDIO -> {
                processingSubTab = 0
                switchToTab(1)
                onConsumeShortcutAction()
            }
            MainActivity.ACTION_TRANSFER -> {
                switchToTab(0)
                onConsumeShortcutAction()
            }
        }
    }

    BackHandler(
        enabled = (requestedTab != 0 || pagerState.currentPage != 0 || pagerState.targetPage != 0) &&
            !showLiveQrScanner
    ) {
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
                beyondViewportPageCount = tabs.size - 1,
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
                            contentPadding = contentPadding,
                            announcements = activeAnnouncements,
                            onOpenAnnouncements = { manualAnnouncementSheetOpen = true },
                            isActiveTab = pagerState.settledPage == 0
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
                                        contentPadding = subPadding,
                                        cacheRevision = cacheRevision,
                                        incomingWatermarkUri = pendingWatermarkUri,
                                        onConsumeIncomingWatermarkUri = { pendingWatermarkUri = null }
                                    )
                                } else {
                                    MediaStudioScreen(
                                        workDir = processingWorkDir,
                                        apiClient = apiClient,
                                        onSendToComputer = sendToComputer,
                                        contentPadding = subPadding,
                                        cacheRevision = cacheRevision
                                    )
                                }
                            }
                        }
                        2 -> VaultAndToolsScreen(
                            workDir = processingWorkDir,
                            cacheRevision = cacheRevision,
                            externalScannedQrText = scannedNonTransferQr,
                            onConsumeExternalScannedQr = { scannedNonTransferQr = null },
                            incomingEncryptUri = pendingEncryptUri,
                            onConsumeIncomingEncryptUri = { pendingEncryptUri = null },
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
                            themePreset = themePreset,
                            customAccentArgb = customAccentArgb,
                            isVisible = pagerState.settledPage == 3,
                            announcements = activeAnnouncements,
                            onOpenAnnouncements = { manualAnnouncementSheetOpen = true },
                            onRefreshAnnouncements = { scope.launch { refreshAnnouncements() } },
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
                            onThemePresetChanged = onThemePresetChanged,
                            onCustomAccentChanged = onCustomAccentChanged,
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
                selectedIndex = requestedTab,
                pagerPositionProvider = { pagerState.currentPage.toFloat() + pagerState.currentPageOffsetFraction },
                pageOffsetFractionProvider = { pagerState.currentPageOffsetFraction },
                isPagerSwipingProvider = { pagerSwipeActive },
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
                    val isTransferQr = (trimmed.startsWith("{") && trimmed.contains("\"code\"")) ||
                        trimmed.startsWith("liuxia://lan2", ignoreCase = true)
                    if (isTransferQr) {
                        coordinator.handleScannedQr(trimmed)
                        switchToTab(0)
                    } else {
                        scannedNonTransferQr = trimmed
                        switchToTab(2)
                    }
                },
                onPickFromGallery = {
                    galleryQrLauncher.launch("image/*")
                },
                onDismiss = { showLiveQrScanner = false }
            )
        }

        // System Share Sheet Quick Router Dialog (when user shares files from WeChat/QQ/Gallery into LiuXia)
        if (externalIncomingUris.isNotEmpty()) {
            val firstUri = externalIncomingUris.first()
            val isSingleImage = externalIncomingUris.size == 1 &&
                (context.contentResolver.getType(firstUri)?.startsWith("image/") == true)
            AlertDialog(
                onDismissRequest = onConsumeExternalIncomingUris,
                shape = LiuxiaCardDefaults.CardShape,
                containerColor = MaterialTheme.colorScheme.surface,
                title = { Text("已收到系统分享（${externalIncomingUris.size} 项）") },
                text = {
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text(
                            text = "请选择要在流匣中执行的操作（全程本机处理，0 服务器落盘）：",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                        LiuxiaPrimaryButton(
                            text = "直接局域网传给电脑",
                            onClick = {
                                val uris = externalIncomingUris
                                onConsumeExternalIncomingUris()
                                sendToComputer(uris)
                            },
                            modifier = Modifier.fillMaxWidth()
                        )
                        if (isSingleImage) {
                            com.liuxia.core.ui.LiuxiaOutlineButton(
                                text = "加证件水印 / 去拍摄定位",
                                onClick = {
                                    pendingWatermarkUri = firstUri
                                    onConsumeExternalIncomingUris()
                                    processingSubTab = 0
                                    switchToTab(1)
                                },
                                modifier = Modifier.fillMaxWidth()
                            )
                        }
                        if (externalIncomingUris.size == 1) {
                            com.liuxia.core.ui.LiuxiaOutlineButton(
                                text = "离线加密成 .lxvault 加密包",
                                onClick = {
                                    pendingEncryptUri = firstUri
                                    onConsumeExternalIncomingUris()
                                    switchToTab(2)
                                },
                                modifier = Modifier.fillMaxWidth()
                            )
                        }
                    }
                },
                confirmButton = {
                    TextButton(onClick = onConsumeExternalIncomingUris) { Text("取消") }
                }
            )
        }

        // System Share Sheet Quick Router Dialog for shared text / links (ACTION_SEND text/plain)
        externalIncomingText?.takeIf { it.isNotBlank() }?.let { sharedText ->
            AlertDialog(
                onDismissRequest = onConsumeExternalIncomingText,
                shape = LiuxiaCardDefaults.CardShape,
                containerColor = MaterialTheme.colorScheme.surface,
                title = { Text("已收到系统分享文字") },
                text = {
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text(
                            text = sharedText.take(240),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                        LiuxiaPrimaryButton(
                            text = "发往已连接电脑 / 纯内网剪贴板",
                            onClick = {
                                onConsumeExternalIncomingText()
                                if (!coordinator.sendTextMessage(sharedText)) {
                                    Toast.makeText(context, "请先配对电脑或开启纯内网双向传", Toast.LENGTH_SHORT).show()
                                }
                                switchToTab(0)
                            },
                            modifier = Modifier.fillMaxWidth()
                        )
                        com.liuxia.core.ui.LiuxiaOutlineButton(
                            text = "在工具箱中生成离线二维码",
                            onClick = {
                                scannedNonTransferQr = sharedText
                                onConsumeExternalIncomingText()
                                switchToTab(2)
                            },
                            modifier = Modifier.fillMaxWidth()
                        )
                    }
                },
                confirmButton = {
                    TextButton(onClick = onConsumeExternalIncomingText) { Text("取消") }
                }
            )
        }

        // Redesigned Editorial Official Announcement Sheet (triggers instantly via WS push or banner tap)
        if ((popupAnnouncement != null || manualAnnouncementSheetOpen) && activeAnnouncements.isNotEmpty()) {
            val orderedNotices = remember(activeAnnouncements, popupAnnouncement) {
                val focus = popupAnnouncement
                val sorted = if (focus != null) {
                    listOf(focus) + activeAnnouncements.filter { it.id != focus.id }
                } else {
                    activeAnnouncements
                }
                sorted.map { ann ->
                    LiuxiaAnnouncementItem(
                        id = ann.id,
                        title = ann.title,
                        content = ann.content,
                        level = ann.level,
                        targetVersion = ann.targetVersion,
                        updatedAt = ann.updatedAt
                    )
                }
            }
            LiuxiaAnnouncementSheetDialog(
                announcements = orderedNotices,
                onDismiss = {
                    activeAnnouncements.firstOrNull()?.let { top ->
                        endpointStore.setLastDismissedAnnouncementSig(top.signature)
                    }
                    popupAnnouncement?.let { cur ->
                        endpointStore.setLastDismissedAnnouncementSig(cur.signature)
                    }
                    popupAnnouncement = null
                    manualAnnouncementSheetOpen = false
                }
            )
        }

        // Explicit user consent dialog when Admin requests remote diagnostic log while opt-in is off
        pendingRemoteDiagCmd?.let { cmd ->
            AlertDialog(
                onDismissRequest = { pendingRemoteDiagCmd = null },
                shape = LiuxiaCardDefaults.CardShape,
                containerColor = MaterialTheme.colorScheme.surface,
                title = { Text("收到诊断日志协助请求") },
                text = {
                    Text(
                        text = "站点管理员请求拉取本机脱敏运行日志（仅含异常轨迹与设备型号，绝不含任何本地文件或隐私内容）。是否同意上传本次诊断日志？",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                },
                dismissButton = {
                    TextButton(onClick = { pendingRemoteDiagCmd = null }) { Text("拒绝") }
                },
                confirmButton = {
                    LiuxiaPrimaryButton(
                        text = "同意上传",
                        onClick = {
                            val target = cmd
                            pendingRemoteDiagCmd = null
                            scope.launch {
                                uploadRemoteDiagnosticBundle(target)
                                Toast.makeText(context, "已上传脱敏诊断日志", Toast.LENGTH_SHORT).show()
                            }
                        }
                    )
                }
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
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .verticalScroll(rememberScrollState()),
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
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
                                progress = { p.progress },
                                color = MaterialTheme.colorScheme.primary,
                                trackColor = MaterialTheme.colorScheme.surfaceVariant,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(CircleShape)
                            )
                            val speedLabel = if (p.speedBytesPerSec > 0L) {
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
                                text = "$modeText ${(p.progress * 100).toInt()}%（${SafeFileNames.formatBytes(p.downloadedBytes)} / ${SafeFileNames.formatBytes(p.totalBytes.coerceAtLeast(rel.fileSize))}$speedLabel）",
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                        startupUpdateError?.let { err ->
                            Text(err, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.error)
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
                            val finished = AtomicBoolean(false)
                            val cores = Runtime.getRuntime().availableProcessors().coerceAtLeast(1)
                            val initialThreads = LiuxiaApiClient.resolveAutoDownloadThreads(rel.fileSize, cores)
                            startupUpdateProgress = DownloadProgress(0.02f, 0L, rel.fileSize, 0L, initialThreads, cores)
                            scope.launch {
                                try {
                                    startupUpdater.downloadVerifyAndInstall(rel) { p ->
                                        scope.launch(Dispatchers.Main.immediate) {
                                            if (!finished.get()) startupUpdateProgress = p
                                        }
                                    }
                                        .onSuccess {
                                            if (!rel.forceUpdate) {
                                                startupUpdate = null
                                            }
                                        }
                                        .onFailure { err ->
                                            startupUpdateError = err.message ?: "更新失败"
                                        }
                                } finally {
                                    finished.set(true)
                                    startupUpdateProgress = null
                                }
                            }
                        }
                    )
                }
            )
        }
    }
}
