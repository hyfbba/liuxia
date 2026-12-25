package com.liuxia.app.profile

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import com.liuxia.core.common.CacheGovernance
import com.liuxia.core.common.SafeFileNames
import com.liuxia.core.common.StreamingHash
import com.liuxia.core.network.DownloadProgress
import com.liuxia.core.network.LiuxiaApiClient
import com.liuxia.core.network.ReleaseDto
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File

object AppUpdateIntegrityVerifier {
    fun verifyOrDelete(apkFile: File, expectedSha256: String): Boolean {
        if (!apkFile.exists() || !apkFile.isFile || expectedSha256.isBlank()) {
            apkFile.delete()
            return false
        }
        val actual = StreamingHash.sha256Hex(apkFile)
        if (!actual.equals(expectedSha256.trim(), ignoreCase = true)) {
            apkFile.delete()
            return false
        }
        return true
    }
}

class AppUpdater(
    private val context: Context,
    private val apiClient: LiuxiaApiClient,
    private val cacheGovernance: CacheGovernance
) {
    suspend fun downloadVerifyAndInstall(
        release: ReleaseDto,
        onProgress: (DownloadProgress) -> Unit
    ): Result<File> = updateMutex.withLock {
        val safeAbi = SafeFileNames.sanitize(release.abi).replace('.', '_')
        val dest = File(cacheGovernance.transferCacheDir, "liuxia-update-${release.versionCode}-$safeAbi.apk")
        withContext(Dispatchers.IO) {
            cacheGovernance.transferCacheDir.mkdirs()
            cacheGovernance.purgeUpdateApksExcept(keepFileName = dest.name)
        }

        val alreadyVerified = withContext(Dispatchers.IO) {
            dest.exists() && AppUpdateIntegrityVerifier.verifyOrDelete(dest, release.sha256)
        }

        val dl = if (alreadyVerified) {
            onProgress(
                DownloadProgress(
                    progress = 1f,
                    downloadedBytes = dest.length(),
                    totalBytes = dest.length(),
                    speedBytesPerSec = 0L
                )
            )
            Result.success(dest)
        } else {
            apiClient.downloadFileWithStats(release.downloadUrl, dest, onProgress)
        }

        dl.mapCatching { apk ->
            if (!alreadyVerified) {
                val ok = withContext(Dispatchers.IO) {
                    AppUpdateIntegrityVerifier.verifyOrDelete(apk, release.sha256)
                }
                check(ok) {
                    "安装包 SHA-256 校验未通过，已自动删除以防篡改"
                }
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !context.packageManager.canRequestPackageInstalls()) {
                val permIntent = Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:${context.packageName}")
                ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                runCatching { context.startActivity(permIntent) }
                error("安装包已校验就绪：请先开启「允许安装未知应用」权限，返回后再次点击立即安装")
            }
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", apk)
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            apk
        }
    }

    companion object {
        private val updateMutex = Mutex()
    }
}
