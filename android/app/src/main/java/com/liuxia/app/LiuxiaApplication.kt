package com.liuxia.app

import android.app.Application
import com.liuxia.core.common.CacheGovernance
import com.liuxia.core.common.CrashLogStore
import com.liuxia.core.network.EndpointStore
import com.liuxia.core.network.LiuxiaApiClient
import com.tom_roush.pdfbox.android.PDFBoxResourceLoader
import java.io.File

class LiuxiaApplication : Application() {
    lateinit var endpointStore: EndpointStore
        private set
    lateinit var cacheGovernance: CacheGovernance
        private set
    lateinit var apiClient: LiuxiaApiClient
        private set

    lateinit var processingWorkDir: File
        private set
    lateinit var ocrRootDir: File
        private set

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

        if (endpointStore.isAutoCleanTempEnabled()) {
            cacheGovernance.sweepStaleFiles()
        }
    }
}
