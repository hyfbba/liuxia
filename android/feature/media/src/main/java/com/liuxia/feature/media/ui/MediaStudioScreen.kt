package com.liuxia.feature.media.ui

import android.net.Uri
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RangeSlider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import com.liuxia.core.common.SafeFileNames
import com.liuxia.core.network.CloudConfigDto
import com.liuxia.core.network.LiuxiaApiClient
import com.liuxia.core.ui.LiuxiaSectionCard
import com.liuxia.feature.media.MediaOperationMode
import com.liuxia.feature.media.MediaTransformRequest
import com.liuxia.feature.media.MediaTransformerEngine
import kotlinx.coroutines.launch
import java.io.File

@Composable
fun MediaStudioScreen(
    workDir: File,
    apiClient: LiuxiaApiClient,
    onSendToComputer: (List<Uri>) -> Unit,
    contentPadding: PaddingValues,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val engine = remember(context) { MediaTransformerEngine(context) }

    var selectedUri by remember { mutableStateOf<Uri?>(null) }
    var durationMs by remember { mutableStateOf(0L) }
    var mode by remember { mutableStateOf(MediaOperationMode.COMPRESS) }
    var targetMbInput by remember { mutableStateOf("20") }
    var trimRange by remember { mutableStateOf(0f..1f) }
    var progress by remember { mutableStateOf<Float?>(null) }
    var statusText by remember { mutableStateOf("采用 Media3 硬件编解码管线，支持按目标体积精准压缩、时间轴裁剪与转 GIF") }
    var outputFile by remember { mutableStateOf<File?>(null) }
    var cloudConfig by remember { mutableStateOf<CloudConfigDto?>(null) }

    LaunchedEffect(Unit) {
        apiClient.fetchCloudConfig(Build.BRAND, Build.MODEL, Build.VERSION.SDK_INT)
            .onSuccess { cloudConfig = it }
    }

    val videoPicker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        uri ?: return@rememberLauncherForActivityResult
        selectedUri = uri
        val (dur, _) = engine.probeDurationAndHeight(uri)
        durationMs = dur
        trimRange = 0f..1f
        statusText = "已载入媒体（时长 ${dur / 1000} 秒），请选择处理方式"
    }

    LazyColumn(
        modifier = modifier.fillMaxSize(),
        contentPadding = contentPadding,
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        item {
            Text("硬件加速音视频工坊", style = MaterialTheme.typography.headlineMedium)
            Text(statusText, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }

        if (cloudConfig != null && cloudConfig!!.matchedRules.isNotEmpty()) {
            item {
                LiuxiaSectionCard(
                    title = "已应用云控兼容策略",
                    subtitle = cloudConfig!!.matchedRules.joinToString("、")
                ) {}
            }
        }

        item {
            LiuxiaSectionCard(title = "选择音视频与处理模式") {
                OutlinedButton(onClick = { videoPicker.launch("video/*") }, modifier = Modifier.fillMaxWidth()) {
                    Text(if (selectedUri == null) "从手机相册选择视频" else "重新选择视频")
                }

                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(MediaOperationMode.entries) { m ->
                        FilterChip(selected = mode == m, onClick = { mode = m }, label = { Text(m.label) })
                    }
                }

                if (mode == MediaOperationMode.COMPRESS) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        listOf("10", "20", "50").forEach { preset ->
                            FilterChip(
                                selected = targetMbInput == preset,
                                onClick = { targetMbInput = preset },
                                label = { Text("压至 ${preset}MB 内") }
                            )
                        }
                    }
                    OutlinedTextField(
                        value = targetMbInput,
                        onValueChange = { targetMbInput = it.filter(Char::isDigit).take(4) },
                        label = { Text("自定义目标体积上限（MB）") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                }

                if ((mode == MediaOperationMode.TRIM || mode == MediaOperationMode.TO_GIF) && durationMs > 0L) {
                    val startSec = (durationMs * trimRange.start / 1000f)
                    val endSec = (durationMs * trimRange.endInclusive / 1000f)
                    Text(
                        String.format("裁剪区间：%.1f 秒 ~ %.1f 秒", startSec, endSec),
                        style = MaterialTheme.typography.labelMedium
                    )
                    RangeSlider(
                        value = trimRange,
                        onValueChange = { trimRange = it },
                        valueRange = 0f..1f
                    )
                }

                progress?.let { p ->
                    LinearProgressIndicator(progress = { p }, modifier = Modifier.fillMaxWidth())
                }

                Button(
                    onClick = {
                        val src = selectedUri ?: return@Button
                        scope.launch {
                            progress = 0.02f
                            statusText = "正在调用硬件编码器执行「${mode.label}」..."
                            val ext = when (mode) {
                                MediaOperationMode.EXTRACT_AUDIO -> "m4a"
                                MediaOperationMode.TO_GIF -> "gif"
                                else -> "mp4"
                            }
                            val out = File(workDir, "流匣_${mode.name.lowercase()}_${System.currentTimeMillis()}.$ext")
                            runCatching {
                                engine.execute(
                                    MediaTransformRequest(
                                        sourceUri = src,
                                        outputFile = out,
                                        mode = mode,
                                        targetBytes = (targetMbInput.toLongOrNull() ?: 20L).coerceAtLeast(1L) * 1024L * 1024L,
                                        trimStartMs = (durationMs * trimRange.start).toLong(),
                                        trimEndMs = (durationMs * trimRange.endInclusive).toLong(),
                                        cloudConfig = cloudConfig
                                    )
                                ) { progress = it }
                            }.onSuccess { resultFile ->
                                outputFile = resultFile
                                statusText = "处理完成：${resultFile.name}（${SafeFileNames.formatBytes(resultFile.length())}）"
                            }.onFailure { err ->
                                statusText = "处理失败：${err.message}"
                            }
                            progress = null
                        }
                    },
                    enabled = selectedUri != null && progress == null,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text("开始本地处理")
                }
            }
        }

        outputFile?.let { file ->
            item {
                LiuxiaSectionCard(
                    title = "处理结果已就绪",
                    subtitle = "${file.name} · ${SafeFileNames.formatBytes(file.length())}"
                ) {
                    Button(
                        onClick = {
                            val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
                            onSendToComputer(listOf(uri))
                        },
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Text("一键传给电脑官网")
                    }
                }
            }
        }
    }
}
