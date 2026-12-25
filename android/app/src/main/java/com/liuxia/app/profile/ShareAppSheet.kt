package com.liuxia.app.profile

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Send
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import com.liuxia.core.common.CacheGovernance
import com.liuxia.core.ui.LiuxiaCardDefaults
import com.liuxia.core.ui.LiuxiaColors
import com.liuxia.core.ui.LiuxiaOutlineButton
import com.liuxia.core.ui.LiuxiaPrimaryButton
import com.liuxia.feature.vault.QrToolEngine
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

data class ShareAppPayload(
    val downloadUrl: String,
    val shareText: String
)

object ShareAppLinkBuilder {
    fun buildSharePayload(officialOrigin: String, offlineLanUrl: String?): ShareAppPayload {
        val cleanOrigin = officialOrigin.trim().trimEnd('/')
        val url = when {
            cleanOrigin.isNotEmpty() -> "$cleanOrigin/dl/latest"
            !offlineLanUrl.isNullOrBlank() -> offlineLanUrl.trim()
            else -> "https://bbaai.top/dl/latest"
        }
        val text = "推荐你用「流匣」——纯净无广告的局域网高速互传与文档、音视频深度处理软件，电脑打开网页就能和手机零落盘直传。点击下载安卓版：$url"
        return ShareAppPayload(downloadUrl = url, shareText = text)
    }
}

@Composable
fun ShareAppDialog(
    officialOrigin: String,
    offlineLanUrl: String?,
    cacheGovernance: CacheGovernance,
    onDismiss: () -> Unit
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val payload = remember(officialOrigin, offlineLanUrl) {
        ShareAppLinkBuilder.buildSharePayload(officialOrigin, offlineLanUrl)
    }
    val qrBitmap = remember(payload.downloadUrl) {
        QrToolEngine.generateQrBitmap(payload.downloadUrl, 420)
    }
    var copiedTip by remember { mutableStateOf(false) }
    var copyingApk by remember { mutableStateOf(false) }

    AlertDialog(
        onDismissRequest = onDismiss,
        shape = LiuxiaCardDefaults.CardShape,
        containerColor = MaterialTheme.colorScheme.surface,
        title = { Text("分享流匣给好友", style = MaterialTheme.typography.titleLarge) },
        text = {
            Column(
                modifier = Modifier.fillMaxWidth(),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Image(
                    bitmap = qrBitmap.asImageBitmap(),
                    contentDescription = "官方下载二维码",
                    modifier = Modifier
                        .size(188.dp)
                        .clip(RoundedCornerShape(16.dp))
                        .background(Color.White)
                        .padding(8.dp)
                )
                Text(
                    text = payload.downloadUrl,
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.secondary
                )
                if (copiedTip) {
                    Text(
                        "已复制官方下载链接，发给好友即可打开下载",
                        style = MaterialTheme.typography.labelMedium,
                        color = LiuxiaColors.Success
                    )
                }
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    LiuxiaPrimaryButton(
                        text = "复制链接",
                        icon = Icons.Rounded.ContentCopy,
                        onClick = {
                            val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                            cm.setPrimaryClip(ClipData.newPlainText("流匣下载链接", payload.downloadUrl))
                            copiedTip = true
                        },
                        modifier = Modifier.weight(1f)
                    )
                    LiuxiaOutlineButton(
                        text = "系统分享",
                        icon = Icons.Rounded.Share,
                        onClick = {
                            val shareIntent = Intent(Intent.ACTION_SEND).apply {
                                type = "text/plain"
                                putExtra(Intent.EXTRA_TEXT, payload.shareText)
                            }
                            context.startActivity(Intent.createChooser(shareIntent, "分享流匣下载链接"))
                        },
                        modifier = Modifier.weight(1f)
                    )
                }
                LiuxiaOutlineButton(
                    text = if (copyingApk) "正在准备安装包..." else "直接发送本机安装包",
                    icon = Icons.AutoMirrored.Rounded.Send,
                    enabled = !copyingApk,
                    onClick = {
                        copyingApk = true
                        scope.launch {
                            val copied = withContext(Dispatchers.IO) {
                                runCatching {
                                    val apkFile = File(context.applicationInfo.sourceDir)
                                    val dest = File(cacheGovernance.tempWorkDir, "流匣_分享安装包.apk")
                                    apkFile.copyTo(dest, overwrite = true)
                                    dest
                                }.getOrNull()
                            }
                            copyingApk = false
                            if (copied != null) {
                                runCatching {
                                    val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", copied)
                                    val apkIntent = Intent(Intent.ACTION_SEND).apply {
                                        type = "application/vnd.android.package-archive"
                                        putExtra(Intent.EXTRA_STREAM, uri)
                                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                                    }
                                    context.startActivity(Intent.createChooser(apkIntent, "直接发送流匣安装包"))
                                }
                            }
                        }
                    },
                    modifier = Modifier.fillMaxWidth()
                )
            }
        },
        confirmButton = {
            TextButton(onClick = onDismiss) { Text("完成") }
        }
    )
}
