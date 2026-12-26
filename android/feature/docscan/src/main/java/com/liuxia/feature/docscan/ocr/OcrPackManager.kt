package com.liuxia.feature.docscan.ocr

import android.graphics.Bitmap
import com.googlecode.tesseract.android.TessBaseAPI
import com.liuxia.core.common.StreamingHash
import com.liuxia.core.network.LiuxiaApiClient
import com.liuxia.core.network.ResourcePackDto
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File

class OcrPackManager(
    private val tessRootDir: File,
    private val apiClient: LiuxiaApiClient
) {
    private val tessDataDir: File = File(tessRootDir, "tessdata").apply { mkdirs() }

    fun isLanguageInstalled(langCode: String): Boolean {
        val f = File(tessDataDir, "$langCode.traineddata")
        return f.exists() && f.length() > 1024L
    }

    fun listInstalledLanguages(): List<String> {
        return tessDataDir.listFiles()
            ?.filter { it.isFile && it.name.endsWith(".traineddata") && it.length() > 1024L }
            ?.map { it.name.removeSuffix(".traineddata") }
            ?.sorted()
            .orEmpty()
    }

    fun getTessRootDir(): File = tessRootDir

    suspend fun fetchAvailablePacks(): Result<List<ResourcePackDto>> =
        apiClient.listResources().map { list -> list.filter { it.category == "ocr" } }

    suspend fun downloadAndVerifyPack(
        pack: ResourcePackDto,
        langCode: String,
        onProgress: (Float) -> Unit
    ): Result<File> = withContext(Dispatchers.IO) {
        tessDataDir.mkdirs()
        val staging = File(tessDataDir, "$langCode.traineddata.verifying")
        val dest = File(tessDataDir, "$langCode.traineddata")
        val dl = apiClient.downloadFileWithProgress(pack.downloadUrl, staging, onProgress)
        dl.mapCatching { downloaded ->
            require(pack.sha256.isNotBlank()) {
                downloaded.delete()
                "服务端资源包缺少 SHA-256 校验值，已拒绝安装以防篡改"
            }
            val actualHash = StreamingHash.sha256Hex(downloaded)
            if (!actualHash.equals(pack.sha256.trim(), ignoreCase = true) || downloaded.length() <= 1024L) {
                downloaded.delete()
                error("语言包 SHA-256 校验失败或文件无效，已自动删除")
            }
            if (dest.exists()) dest.delete()
            if (!downloaded.renameTo(dest)) {
                downloaded.copyTo(dest, overwrite = true)
                downloaded.delete()
            }
            dest
        }
    }

    fun uninstallLanguage(langCode: String): Boolean = File(tessDataDir, "$langCode.traineddata").delete()
}

class OfflineOcrEngine(private val packManager: OcrPackManager) {

    suspend fun recognizeText(bitmap: Bitmap, langCode: String = "chi_sim"): Result<String> =
        withContext(Dispatchers.IO) {
            runCatching {
                require(packManager.isLanguageInstalled(langCode)) {
                    "尚未下载 $langCode 离线语言包，请先按需下载（不占基础安装包体积）"
                }
                val argbBitmap = if (bitmap.config == Bitmap.Config.ARGB_8888) {
                    bitmap
                } else {
                    bitmap.copy(Bitmap.Config.ARGB_8888, false) ?: error("内存不足，无法转换图片格式")
                }
                val tess = TessBaseAPI()
                try {
                    val ok = tess.init(packManager.getTessRootDir().absolutePath, langCode)
                    check(ok) { "离线文字识别引擎初始化失败" }
                    tess.setImage(argbBitmap)
                    tess.utF8Text.orEmpty().trim()
                } finally {
                    tess.recycle()
                    if (argbBitmap !== bitmap) argbBitmap.recycle()
                }
            }
        }
}
