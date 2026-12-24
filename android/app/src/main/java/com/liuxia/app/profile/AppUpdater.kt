package com.liuxia.app.profile

import android.content.Context
import android.content.Intent
import androidx.core.content.FileProvider
import com.liuxia.core.common.CacheGovernance
import com.liuxia.core.common.StreamingHash
import com.liuxia.core.network.LiuxiaApiClient
import com.liuxia.core.network.ReleaseDto
import kotlinx.coroutines.Dispatchers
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
        onProgress: (Float) -> Unit
    ): Result<File> {
        val dest = File(cacheGovernance.transferCacheDir, "liuxia-update-${release.versionCode}-${release.abi}.apk")
        val dl = apiClient.downloadFileWithProgress(release.downloadUrl, dest, onProgress)
        return dl.mapCatching { apk ->
            val ok = withContext(Dispatchers.IO) {
                AppUpdateIntegrityVerifier.verifyOrDelete(apk, release.sha256)
            }
            check(ok) {
                "安装包 SHA-256 校验未通过，已自动删除以防篡改"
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
}
