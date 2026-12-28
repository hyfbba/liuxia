package com.liuxia.app

import android.app.Application
import android.os.Build
import com.liuxia.core.common.CacheGovernance
import com.liuxia.core.common.CrashLogStore
import com.liuxia.core.network.EndpointStore
import com.liuxia.core.network.LiuxiaApiClient
import com.liuxia.feature.transfer.engine.TransferCoordinator
import com.tom_roush.pdfbox.android.PDFBoxResourceLoader
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import java.io.File

class LiuxiaApplication : Application() {
    lateinit var endpointStore: EndpointStore
        private set
    lateinit var cacheGovernance: CacheGovernance
        private set
    lateinit var apiClient: LiuxiaApiClient
        private set
    lateinit var transferCoordinator: TransferCoordinator
        private set

    lateinit var processingWorkDir: File
        private set
    lateinit var ocrRootDir: File
        private set

    private val appScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun onCreate() {
        super.onCreate()
        CrashLogStore.installGlobalHandler(this, BuildConfig.VERSION_NAME)
        runCatching { PDFBoxResourceLoader.init(applicationContext) }

        processingWorkDir = File(cacheDir, "processing_work").apply { mkdirs() }
        val transferTempDir = File(cacheDir, "transfer_temp").apply { mkdirs() }
        ocrRootDir = File(filesDir, "ocr_packs").apply { mkdirs() }

        endpointStore = EndpointStore(this, BuildConfig.DEFAULT_SERVER_ORIGIN)
        cacheGovernance = CacheGovernance(processingWorkDir, transferTempDir, File(ocrRootDir, "tessdata"))
        apiClient = LiuxiaApiClient { endpointStore.trustBoundary }
        // App-scoped coordinator survives configuration changes (rotation, dark-mode toggle, split-screen)
        transferCoordinator = TransferCoordinator(applicationContext, endpointStore, cacheGovernance)

        // Always purge already-installed update APKs, broken partials, and share copies on launch;
        // enforce 2h TTL + 64 MB auto-shrink cache ceiling when auto-clean is enabled.
        appScope.launch {
            cacheGovernance.purgeInstalledUpdateApks(BuildConfig.VERSION_CODE)
            if (endpointStore.isAutoCleanTempEnabled()) {
                cacheGovernance.sweepStaleFiles(currentVersionCode = BuildConfig.VERSION_CODE)
            }
            if (endpointStore.isTelemetryOptIn()) {
                val pendingCrash = CrashLogStore.readLastCrash(this@LiuxiaApplication)
                if (!pendingCrash.isNullOrBlank()) {
                    val bundle = CrashLogStore.buildDiagnosticBundle(this@LiuxiaApplication)
                    apiClient.submitOptInTelemetry(
                        appVersion = BuildConfig.VERSION_NAME,
                        versionCode = BuildConfig.VERSION_CODE,
                        brand = Build.BRAND,
                        model = Build.MODEL,
                        sdk = Build.VERSION.SDK_INT,
                        module = "crash",
                        errorType = "UncaughtCrash",
                        rawStackTrace = bundle,
                        durationMs = 0L,
                        severity = "fatal",
                        userNote = "应用上次异常退出后自动脱敏上报",
                        deviceHash = endpointStore.getDeviceHash()
                    ).onSuccess {
                        CrashLogStore.clear(this@LiuxiaApplication)
                    }
                }
            }
        }
    }
}
