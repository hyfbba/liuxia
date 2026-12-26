package com.liuxia.feature.media.ui

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Send
import androidx.compose.material.icons.rounded.Movie
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.SaveAlt
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material.icons.rounded.Tune
import androidx.compose.material.icons.rounded.VideoLibrary
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RangeSlider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import com.liuxia.core.common.LocalMediaSaver
import com.liuxia.core.common.SafeFileNames
import com.liuxia.core.network.CloudConfigDto
import com.liuxia.core.network.LiuxiaApiClient
import com.liuxia.core.ui.LiuxiaChoicePill
import com.liuxia.core.ui.LiuxiaColors
import com.liuxia.core.ui.LiuxiaFeedbackBanner
import com.liuxia.core.ui.LiuxiaHeroCard
import com.liuxia.core.ui.LiuxiaHeroTone
import com.liuxia.core.ui.LiuxiaKeyValueRow
import com.liuxia.core.ui.LiuxiaOutlineButton
import com.liuxia.core.ui.LiuxiaPrimaryButton
import com.liuxia.core.ui.LiuxiaSectionCard
import com.liuxia.core.ui.LiuxiaStatusPill
import com.liuxia.core.ui.LiuxiaTextField
import com.liuxia.feature.media.MediaOperationMode
import com.liuxia.feature.media.MediaTransformRequest
import com.liuxia.feature.media.MediaTransformerEngine
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean

@Composable
fun MediaStudioScreen(
    workDir: File,
    apiClient: LiuxiaApiClient,
    onSendToComputer: (List<Uri>) -> Unit,
    contentPadding: PaddingValues,
    cacheRevision: Int = 0,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val engine = remember(context) { MediaTransformerEngine(context) }

    var selectedUriStr by rememberSaveable { mutableStateOf<String?>(null) }
    val selectedUri = remember(selectedUriStr) { selectedUriStr?.let(Uri::parse) }
    var videoCover by remember { mutableStateOf<Bitmap?>(null) }
    var sourceSizeBytes by rememberSaveable { mutableStateOf(0L) }
    var durationMs by rememberSaveable { mutableStateOf(0L) }
    var modeName by rememberSaveable { mutableStateOf(MediaOperationMode.COMPRESS.name) }
    val mode = remember(modeName) {
        MediaOperationMode.entries.firstOrNull { it.name == modeName } ?: MediaOperationMode.COMPRESS
    }
    var targetMbInput by rememberSaveable { mutableStateOf("20") }
    var trimRange by remember { mutableStateOf(0f..1f) }
    var progress by remember { mutableStateOf<Float?>(null) }
    var isSavingLocal by remember { mutableStateOf(false) }
    var savedLocalInfo by rememberSaveable { mutableStateOf<String?>(null) }
    var savedLocalUriStr by rememberSaveable { mutableStateOf<String?>(null) }
    var activeJob by remember { mutableStateOf<Job?>(null) }
    var statusText by rememberSaveable { mutableStateOf("直调系统硬件编解码器，高速按体积压缩、裁剪、提音频与转动态图") }
    var outputFilePath by rememberSaveable { mutableStateOf<String?>(null) }
    val outputFile = remember(outputFilePath) { outputFilePath?.let(::File) }
    var cloudConfig by remember { mutableStateOf<CloudConfigDto?>(null) }

    DisposableEffect(Unit) {
        onDispose {
            activeJob?.cancel()
            // Do NOT manually recycle UI-bound videoCover here; HWUI RenderThread may still draw the exiting AnimatedContent frame.
        }
    }

    LaunchedEffect(cacheRevision) {
        if (outputFile?.exists() != true) {
            outputFilePath = null
        }
    }

    LaunchedEffect(Unit) {
        apiClient.fetchCloudConfig(Build.BRAND, Build.MODEL, Build.VERSION.SDK_INT)
            .onSuccess { cloudConfig = it }
    }

    val videoPicker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        uri ?: return@rememberLauncherForActivityResult
        selectedUriStr = uri.toString()
        outputFilePath = null
        savedLocalInfo = null
        savedLocalUriStr = null
        scope.launch {
            val info = withContext(Dispatchers.IO) {
                val (dur, _) = engine.probeDurationAndHeight(uri)
                val size = queryUriSize(context, uri)
                val thumb = extractVideoCover(context, uri)
                Triple(dur, size, thumb)
            }
            durationMs = info.first
            sourceSizeBytes = info.second
            videoCover = info.third
            trimRange = 0f..1f
            statusText = "已载入视频（时长 ${formatDuration(durationMs)} · ${SafeFileNames.formatBytes(sourceSizeBytes)}）"
        }
    }

    LazyColumn(
        modifier = modifier
            .fillMaxSize()
            .imePadding(),
        contentPadding = contentPadding,
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        item {
            LiuxiaFeedbackBanner(text = statusText)
        }

        // Luminous Cyan-Slate Hero Video Picker & Cover Preview
        item {
            LiuxiaHeroCard(tone = LiuxiaHeroTone.CYAN) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                        Text("硬件音视频工坊", color = Color(0xFFFAF8F5), style = MaterialTheme.typography.titleLarge)
                        Text(
                            "无需云端上传，省电流畅完成转码与压缩",
                            color = Color(0xFFFAF8F5).copy(alpha = 0.68f),
                            style = MaterialTheme.typography.bodyMedium
                        )
                    }
                    LiuxiaStatusPill(
                        text = "硬件加速",
                        containerColor = Color.White.copy(alpha = 0.12f),
                        contentColor = LiuxiaColors.SageLight
                    )
                }

                videoCover?.let { bmp ->
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(168.dp)
                            .clip(RoundedCornerShape(16.dp))
                            .background(Color.Black)
                    ) {
                        Image(
                            bitmap = bmp.asImageBitmap(),
                            contentDescription = "视频封面预览",
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.fillMaxSize()
                        )
                        Surface(
                            shape = CircleShape,
                            color = Color.Black.copy(alpha = 0.64f),
                            modifier = Modifier
                                .align(Alignment.BottomEnd)
                                .padding(10.dp)
                        ) {
                            Text(
                                text = "${formatDuration(durationMs)} · ${SafeFileNames.formatBytes(sourceSizeBytes)}",
                                color = Color.White,
                                style = MaterialTheme.typography.labelMedium,
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp)
                            )
                        }
                    }
                }

                LiuxiaPrimaryButton(
                    text = if (selectedUri == null) "从手机相册选择视频" else "更换视频素材",
                    icon = Icons.Rounded.VideoLibrary,
                    onDarkSurface = true,
                    onClick = { videoPicker.launch("video/*") },
                    modifier = Modifier.fillMaxWidth()
                )
            }
        }

        if (cloudConfig != null && cloudConfig!!.matchedRules.isNotEmpty()) {
            item {
                LiuxiaSectionCard(
                    title = "已应用本机型兼容策略",
                    subtitle = cloudConfig!!.matchedRules.joinToString("、"),
                    leadingIcon = Icons.Rounded.Tune
                ) {}
            }
        }

        // Mode Selection & Parameters
        item {
            LiuxiaSectionCard(
                title = "处理模式与参数设定",
                leadingIcon = Icons.Rounded.Movie,
                iconTint = LiuxiaColors.Coral
            ) {
                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(MediaOperationMode.entries) { m ->
                        LiuxiaChoicePill(
                            label = if (m == MediaOperationMode.TO_GIF) "视频转动图" else m.label,
                            selected = mode == m,
                            onClick = { modeName = m.name }
                        )
                    }
                }

                if (mode == MediaOperationMode.COMPRESS) {
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        items(listOf("10", "20", "50")) { preset ->
                            LiuxiaChoicePill(
                                label = "压至 ${preset} 兆内",
                                selected = targetMbInput == preset,
                                onClick = { targetMbInput = preset }
                            )
                        }
                    }
                    LiuxiaTextField(
                        value = targetMbInput,
                        onValueChange = { targetMbInput = it.filter(Char::isDigit).take(4) },
                        placeholder = "自定义目标体积上限（单位 MB）"
                    )
                }

                if ((mode == MediaOperationMode.TRIM || mode == MediaOperationMode.TO_GIF) && durationMs > 0L) {
                    val startMs = (durationMs * trimRange.start).toLong()
                    val endMs = (durationMs * trimRange.endInclusive).toLong()
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Text("截取区间", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            Text(
                                "${formatDuration(startMs)} ~ ${formatDuration(endMs)}",
                                style = MaterialTheme.typography.labelMedium,
                                fontWeight = FontWeight.SemiBold,
                                color = MaterialTheme.colorScheme.onSurface
                            )
                        }
                        if (mode == MediaOperationMode.TO_GIF && (endMs - startMs) > 10_000L) {
                            Text(
                                "提示：动态图最长截取 10 秒以控制体积，超出部分将自动截断为前 10 秒",
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.tertiary
                            )
                        }
                        RangeSlider(
                            value = trimRange,
                            onValueChange = { trimRange = it },
                            valueRange = 0f..1f,
                            colors = SliderDefaults.colors(
                                thumbColor = MaterialTheme.colorScheme.primary,
                                activeTrackColor = MaterialTheme.colorScheme.primary,
                                inactiveTrackColor = MaterialTheme.colorScheme.surfaceVariant
                            )
                        )
                    }
                }

                progress?.let { p ->
                    val smoothP by animateFloatAsState(
                        targetValue = p.coerceIn(0f, 1f),
                        animationSpec = tween(durationMillis = 180),
                        label = "media_progress_anim"
                    )
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        LinearProgressIndicator(
                            progress = { smoothP },
                            color = MaterialTheme.colorScheme.primary,
                            trackColor = MaterialTheme.colorScheme.surfaceVariant,
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(CircleShape)
                        )
                        Text(
                            text = "处理进度：${(smoothP * 100).toInt()}%",
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }

                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    LiuxiaPrimaryButton(
                        text = if (progress != null) "正在硬件处理..." else "开始本地处理",
                        icon = Icons.Rounded.PlayArrow,
                        enabled = selectedUri != null && progress == null,
                        onClick = {
                            val src = selectedUri ?: return@LiuxiaPrimaryButton
                            activeJob = scope.launch {
                                val finished = AtomicBoolean(false)
                                progress = 0.02f
                                statusText = "正在调用系统硬件管线执行「${mode.label}」..."
                                val ext = when (mode) {
                                    MediaOperationMode.EXTRACT_AUDIO -> "m4a"
                                    MediaOperationMode.TO_GIF -> "gif"
                                    else -> "mp4"
                                }
                                val out = File(workDir, "流匣_${mode.name.lowercase()}_${System.currentTimeMillis()}.$ext")
                                val useTrim = mode == MediaOperationMode.TRIM || mode == MediaOperationMode.TO_GIF
                                val trimStart = if (useTrim) (durationMs * trimRange.start).toLong() else 0L
                                val trimEnd = if (useTrim) (durationMs * trimRange.endInclusive).toLong() else 0L
                                try {
                                    val resultFile = engine.execute(
                                        MediaTransformRequest(
                                            sourceUri = src,
                                            outputFile = out,
                                            mode = mode,
                                            targetBytes = (targetMbInput.toLongOrNull() ?: 20L).coerceAtLeast(1L) * 1024L * 1024L,
                                            sourceBytes = sourceSizeBytes,
                                            trimStartMs = trimStart,
                                            trimEndMs = trimEnd,
                                            cloudConfig = cloudConfig
                                        )
                                    ) { p ->
                                        scope.launch(Dispatchers.Main.immediate) {
                                            if (!finished.get()) progress = p
                                        }
                                    }
                                    outputFilePath = resultFile.absolutePath
                                    savedLocalInfo = null
                                    savedLocalUriStr = null
                                    statusText = "处理完成：${resultFile.name}（${SafeFileNames.formatBytes(resultFile.length())}）"
                                    Toast.makeText(context, "音视频处理完成，可在下方保存到相册/音乐", Toast.LENGTH_SHORT).show()
                                } catch (ce: CancellationException) {
                                    statusText = "已取消当前音视频处理任务"
                                    throw ce
                                } catch (err: Throwable) {
                                    val msg = "处理失败：${err.message ?: "请更换视频或参数重试"}"
                                    statusText = msg
                                    Toast.makeText(context, msg, Toast.LENGTH_LONG).show()
                                } finally {
                                    finished.set(true)
                                    progress = null
                                    activeJob = null
                                }
                            }
                        },
                        modifier = Modifier.weight(1f)
                    )
                    if (progress != null) {
                        LiuxiaOutlineButton(
                            text = "取消处理",
                            onClick = { activeJob?.cancel() }
                        )
                    }
                }
            }
        }

        // Result card with compression stats + Send to PC + Share
        outputFile?.takeIf { it.exists() }?.let { file ->
            item {
                val savedPct = if (sourceSizeBytes > 0L && file.length() < sourceSizeBytes) {
                    (((sourceSizeBytes - file.length()).toDouble() / sourceSizeBytes) * 100.0).toInt()
                } else null
                LiuxiaSectionCard(
                    title = "导出结果已就绪",
                    subtitle = file.name
                ) {
                    LiuxiaKeyValueRow(
                        label = "导出体积",
                        value = SafeFileNames.formatBytes(file.length()),
                        valueColor = MaterialTheme.colorScheme.primary
                    )
                    if (savedPct != null && savedPct > 0) {
                        LiuxiaKeyValueRow(
                            label = "节省存储空间",
                            value = "减少 $savedPct%",
                            valueColor = MaterialTheme.colorScheme.secondary
                        )
                    }
                    savedLocalInfo?.let { savedPath ->
                        Surface(
                            shape = RoundedCornerShape(12.dp),
                            color = MaterialTheme.colorScheme.secondaryContainer
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 12.dp, vertical = 8.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    text = "已永久保存：$savedPath",
                                    style = MaterialTheme.typography.labelMedium,
                                    color = MaterialTheme.colorScheme.onSecondaryContainer,
                                    modifier = Modifier.weight(1f)
                                )
                                savedLocalUriStr?.let { uriStr ->
                                    LiuxiaOutlineButton(
                                        text = "打开查看",
                                        onClick = {
                                            val mime = LocalMediaSaver.inferMimeType(file.name)
                                            val ok = runCatching {
                                                val intent = Intent(Intent.ACTION_VIEW).apply {
                                                    setDataAndType(Uri.parse(uriStr), mime)
                                                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
                                                }
                                                context.startActivity(Intent.createChooser(intent, "选择应用打开"))
                                                true
                                            }.getOrDefault(false)
                                            if (!ok) Toast.makeText(context, "未找到播放器，请在相册或音乐目录查看", Toast.LENGTH_SHORT).show()
                                        }
                                    )
                                }
                            }
                        }
                    }
                    LiuxiaPrimaryButton(
                        text = if (isSavingLocal) "正在保存到本地..." else "不传输，直接保存到本地相册/音乐",
                        icon = Icons.Rounded.SaveAlt,
                        enabled = !isSavingLocal,
                        onClick = {
                            if (!file.exists()) {
                                outputFilePath = null
                                statusText = "临时文件已被清理，请重新导出"
                                Toast.makeText(context, "临时文件已被清理，请重新导出", Toast.LENGTH_SHORT).show()
                                return@LiuxiaPrimaryButton
                            }
                            isSavingLocal = true
                            scope.launch {
                                try {
                                    val res = withContext(Dispatchers.IO) {
                                        LocalMediaSaver.saveToPublicStorage(context, file)
                                    }
                                    res.onSuccess { saved ->
                                        savedLocalInfo = saved.displayPath
                                        savedLocalUriStr = saved.uri?.toString()
                                        statusText = "已永久保存到本地：${saved.displayPath}"
                                        Toast.makeText(context, "已保存到：${saved.displayPath}", Toast.LENGTH_LONG).show()
                                    }.onFailure { err ->
                                        val msg = "保存本地失败：${err.message}"
                                        statusText = msg
                                        Toast.makeText(context, msg, Toast.LENGTH_LONG).show()
                                    }
                                } finally {
                                    isSavingLocal = false
                                }
                            }
                        },
                        modifier = Modifier.fillMaxWidth()
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        LiuxiaOutlineButton(
                            text = "一键传电脑",
                            icon = Icons.AutoMirrored.Rounded.Send,
                            onClick = {
                                if (!file.exists()) {
                                    outputFilePath = null
                                    statusText = "临时文件已被清理，请重新导出"
                                } else {
                                    runCatching {
                                        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
                                        onSendToComputer(listOf(uri))
                                    }.onFailure { err ->
                                        statusText = "传递文件失败：${err.message}"
                                    }
                                }
                            },
                            modifier = Modifier.weight(1f)
                        )
                        LiuxiaOutlineButton(
                            text = "系统分享",
                            icon = Icons.Rounded.Share,
                            onClick = {
                                if (!file.exists()) {
                                    outputFilePath = null
                                    statusText = "临时文件已被清理，请重新导出"
                                } else if (!shareMediaFile(context, file)) {
                                    statusText = "调用系统分享失败，请先保存到本地相册"
                                }
                            },
                            modifier = Modifier.weight(1f)
                        )
                    }
                }
            }
        }
    }
}

private fun formatDuration(ms: Long): String {
    val totalSec = (ms / 1000L).coerceAtLeast(0L)
    val mins = totalSec / 60
    val secs = totalSec % 60
    return String.format(Locale.US, "%02d:%02d", mins, secs)
}

private fun queryUriSize(context: Context, uri: Uri): Long {
    var size = 0L
    runCatching {
        context.contentResolver.query(uri, arrayOf(OpenableColumns.SIZE), null, null, null)?.use { c ->
            if (c.moveToFirst() && !c.isNull(0)) size = c.getLong(0)
        }
    }
    return size
}

private fun extractVideoCover(context: Context, uri: Uri): Bitmap? {
    val retriever = MediaMetadataRetriever()
    return try {
        retriever.setDataSource(context, uri)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            retriever.getScaledFrameAtTime(0L, MediaMetadataRetriever.OPTION_CLOSEST_SYNC, 1080, 1080)
        } else {
            val raw = retriever.getFrameAtTime(0L, MediaMetadataRetriever.OPTION_CLOSEST_SYNC) ?: return null
            val maxSide = maxOf(raw.width, raw.height)
            if (maxSide > 1080) {
                val scale = 1080f / maxSide
                val scaled = Bitmap.createScaledBitmap(
                    raw,
                    (raw.width * scale).toInt().coerceAtLeast(1),
                    (raw.height * scale).toInt().coerceAtLeast(1),
                    true
                )
                if (scaled !== raw) raw.recycle()
                scaled
            } else {
                raw
            }
        }
    } catch (_: Throwable) {
        null
    } finally {
        runCatching { retriever.release() }
    }
}

private fun shareMediaFile(context: Context, file: File): Boolean = runCatching {
    val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
    val mime = when (file.extension.lowercase()) {
        "mp4" -> "video/mp4"
        "m4a" -> "audio/mp4"
        "gif" -> "image/gif"
        else -> "*/*"
    }
    val intent = Intent(Intent.ACTION_SEND).apply {
        type = mime
        putExtra(Intent.EXTRA_STREAM, uri)
        clipData = ClipData.newRawUri(file.name, uri)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    val chooser = Intent.createChooser(intent, "分享处理后的媒体文件")
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    context.startActivity(chooser)
    true
}.getOrDefault(false)
