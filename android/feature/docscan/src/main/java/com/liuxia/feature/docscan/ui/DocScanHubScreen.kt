package com.liuxia.feature.docscan.ui

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Rect
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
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
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import com.liuxia.core.common.SafeFileNames
import com.liuxia.core.network.LiuxiaApiClient
import com.liuxia.core.network.ResourcePackDto
import com.liuxia.core.ui.LiuxiaSectionCard
import com.liuxia.feature.docscan.cv.DocumentEnhancer
import com.liuxia.feature.docscan.cv.EdgeAndQuadDetector
import com.liuxia.feature.docscan.cv.EnhanceMode
import com.liuxia.feature.docscan.cv.HomographyPerspectiveWarp
import com.liuxia.feature.docscan.cv.ImagePrivacyProcessor
import com.liuxia.feature.docscan.cv.TargetImageFormat
import com.liuxia.feature.docscan.cv.WatermarkConfig
import com.liuxia.feature.docscan.ocr.OcrPackManager
import com.liuxia.feature.docscan.ocr.OfflineOcrEngine
import com.liuxia.feature.docscan.pdf.PdfEngine
import com.liuxia.feature.docscan.pdf.SignatureCanvas
import com.liuxia.feature.docscan.pdf.renderSignatureBitmap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

@Composable
fun DocScanHubScreen(
    workDir: File,
    ocrRootDir: File,
    apiClient: LiuxiaApiClient,
    onSendToComputer: (List<Uri>) -> Unit,
    contentPadding: PaddingValues,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val packManager = remember(ocrRootDir) { OcrPackManager(ocrRootDir, apiClient) }
    val ocrEngine = remember(packManager) { OfflineOcrEngine(packManager) }

    var activeMode by remember { mutableStateOf(EnhanceMode.SHADOW_REMOVE) }
    var redactionPreset by remember { mutableStateOf(RedactionZonePreset.NONE) }
    var watermarkText by remember { mutableStateOf("仅供入职资料审核使用") }
    var targetKbInput by remember { mutableStateOf("500") }
    var pdfPassword by remember { mutableStateOf("") }
    var statusText by remember { mutableStateOf("选择文档照片或 PDF，即可在手机本地离线深度处理") }
    var ocrResult by remember { mutableStateOf("") }
    var lastOutputFile by remember { mutableStateOf<File?>(null) }
    var remotePacks by remember { mutableStateOf<List<ResourcePackDto>>(emptyList()) }
    var downloadProgress by remember { mutableStateOf<Float?>(null) }

    var sigStrokes by remember { mutableStateOf<List<List<Offset>>>(emptyList()) }
    var sigCanvasSize by remember { mutableStateOf(IntSize(600, 240)) }

    val scanImageLauncher = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        uri ?: return@rememberLauncherForActivityResult
        scope.launch {
            statusText = "正在执行边缘检测、八自由度透视拉正与增强滤镜..."
            val out = withContext(Dispatchers.IO) {
                val bmp = decodeUriBitmap(context, uri) ?: return@withContext null
                val pixels = IntArray(bmp.width * bmp.height)
                bmp.getPixels(pixels, 0, bmp.width, 0, 0, bmp.width, bmp.height)
                val quad = EdgeAndQuadDetector.detectQuadFromArgb(pixels, bmp.width, bmp.height)
                val (dw, dh) = HomographyPerspectiveWarp.suggestedOutputSize(quad)
                val warped = HomographyPerspectiveWarp.warp(pixels, bmp.width, bmp.height, quad, dw, dh)
                val enhanced = DocumentEnhancer.enhance(warped, dw, dh, activeMode)
                val outBmp = Bitmap.createBitmap(enhanced, dw, dh, Bitmap.Config.ARGB_8888)
                val pdfOut = File(workDir, "扫描文档_${System.currentTimeMillis()}.pdf")
                PdfEngine.imagesToPdf(listOf(outBmp), pdfOut)
            }
            if (out != null) {
                lastOutputFile = out
                statusText = "扫描拉正与 PDF 生成完成：${out.name}（${SafeFileNames.formatBytes(out.length())}）"
            } else {
                statusText = "读取图片失败"
            }
        }
    }

    val privacyImageLauncher = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        uri ?: return@rememberLauncherForActivityResult
        scope.launch {
            statusText = "正在执行防盗平铺水印、脱敏压图与彻底清除 EXIF..."
            val out = withContext(Dispatchers.IO) {
                val bmp = decodeUriBitmap(context, uri) ?: return@withContext null
                val redactionRects = redactionPreset.toRects(bmp.width, bmp.height)
                val withRedaction = if (redactionRects.isNotEmpty()) {
                    ImagePrivacyProcessor.applyMosaicRedaction(bmp, redactionRects)
                } else {
                    bmp
                }
                val watermarked = ImagePrivacyProcessor.applyTiledWatermark(withRedaction, WatermarkConfig(text = watermarkText))
                val targetBytes = (targetKbInput.toLongOrNull() ?: 500L).coerceAtLeast(50L) * 1024L
                val outFile = File(workDir, "隐私脱敏_${System.currentTimeMillis()}.jpg")
                ImagePrivacyProcessor.compressToTargetSize(watermarked, targetBytes, TargetImageFormat.JPEG, outFile)
                runCatching { ImagePrivacyProcessor.stripAllExifMetadata(outFile) }
                outFile
            }
            if (out != null) {
                lastOutputFile = out
                statusText = "隐私脱敏完成（EXIF 已清零）：${out.name}（${SafeFileNames.formatBytes(out.length())}）"
            }
        }
    }

    val pdfMergeLauncher = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (uris.isEmpty()) return@rememberLauncherForActivityResult
        scope.launch {
            statusText = "正在合并/处理 ${uris.size} 份 PDF..."
            runCatching {
                withContext(Dispatchers.IO) {
                    val tempFiles = mutableListOf<File>()
                    val intermediates = mutableListOf<File>()
                    try {
                        uris.forEachIndexed { idx, u ->
                            val f = File(workDir, "src_${System.currentTimeMillis()}_$idx.pdf")
                            val ok = context.contentResolver.openInputStream(u)?.use { input ->
                                f.outputStream().use { input.copyTo(it) }
                                true
                            } == true
                            if (ok) tempFiles.add(f) else f.delete()
                        }
                        if (tempFiles.isEmpty()) return@withContext null
                        val merged = File(workDir, "合并文档_${System.currentTimeMillis()}.pdf")
                        PdfEngine.mergePdfs(tempFiles, merged)
                        var current = merged
                        if (sigStrokes.isNotEmpty()) {
                            val signed = File(workDir, "已签章_${System.currentTimeMillis()}.pdf")
                            val sigBmp = renderSignatureBitmap(
                                strokes = sigStrokes,
                                sourceWidthPx = sigCanvasSize.width,
                                sourceHeightPx = sigCanvasSize.height
                            )
                            PdfEngine.overlaySignature(current, 0, sigBmp, 0.55f, 0.85f, 0.3f, signed)
                            intermediates.add(current)
                            current = signed
                        }
                        if (pdfPassword.isNotBlank()) {
                            val enc = File(workDir, "加密PDF_${System.currentTimeMillis()}.pdf")
                            PdfEngine.encryptPdf(current, pdfPassword, output = enc)
                            intermediates.add(current)
                            current = enc
                        }
                        current
                    } finally {
                        tempFiles.forEach { runCatching { it.delete() } }
                        intermediates.forEach { runCatching { it.delete() } }
                    }
                }
            }.onSuccess { out ->
                if (out != null) {
                    lastOutputFile = out
                    statusText = "PDF 处理完成：${out.name}（${SafeFileNames.formatBytes(out.length())}）"
                }
            }.onFailure { err ->
                statusText = "PDF 处理失败：${err.message}"
            }
        }
    }

    val ocrImageLauncher = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        uri ?: return@rememberLauncherForActivityResult
        scope.launch {
            statusText = "正在执行端侧离线 OCR 文字识别..."
            val bmp = withContext(Dispatchers.IO) { decodeUriBitmap(context, uri) }
            if (bmp == null) {
                statusText = "无法解码选中图片"
                return@launch
            }
            ocrEngine.recognizeText(bmp, "chi_sim").onSuccess { text ->
                ocrResult = text
                statusText = "离线识别完成，共提取 ${text.length} 个字符"
            }.onFailure { err ->
                statusText = err.message ?: "识别失败"
            }
        }
    }

    LazyColumn(
        modifier = modifier.fillMaxSize(),
        contentPadding = contentPadding,
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        item {
            Text("文档扫描、图像与 PDF", style = MaterialTheme.typography.headlineMedium)
            Text(
                statusText,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }

        if (lastOutputFile != null) {
            val f = lastOutputFile!!
            item {
                LiuxiaSectionCard(title = "最新处理结果", subtitle = "${f.name} · ${SafeFileNames.formatBytes(f.length())}") {
                    Button(
                        onClick = {
                            val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", f)
                            onSendToComputer(listOf(uri))
                        },
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Text("直接传给电脑官网")
                    }
                }
            }
        }

        item {
            LiuxiaSectionCard(
                title = "智能文档扫描（纯 Kotlin 自研 CV）",
                subtitle = "边缘检测 + 八自由度透视拉正 + 积分图去阴影 + 双层 PDF"
            ) {
                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(EnhanceMode.entries) { mode ->
                        FilterChip(
                            selected = activeMode == mode,
                            onClick = { activeMode = mode },
                            label = { Text(mode.label) }
                        )
                    }
                }
                Button(onClick = { scanImageLauncher.launch("image/*") }, modifier = Modifier.fillMaxWidth()) {
                    Text("选取文档照片一键扫描拉正并转 PDF")
                }
            }
        }

        item {
            LiuxiaSectionCard(
                title = "专业图像隐私脱敏与按体积压图",
                subtitle = "防盗平铺水印 + 敏感区域打码 + 彻底清除 EXIF 定位 + 二分精准压图"
            ) {
                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(RedactionZonePreset.entries) { preset ->
                        FilterChip(
                            selected = redactionPreset == preset,
                            onClick = { redactionPreset = preset },
                            label = { Text(preset.label) }
                        )
                    }
                }
                OutlinedTextField(
                    value = watermarkText,
                    onValueChange = { watermarkText = it },
                    label = { Text("防盗平铺水印文案") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(
                    value = targetKbInput,
                    onValueChange = { targetKbInput = it.filter(Char::isDigit).take(5) },
                    label = { Text("目标体积上限（KB）") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                Button(onClick = { privacyImageLauncher.launch("image/*") }, modifier = Modifier.fillMaxWidth()) {
                    Text("选图执行脱敏、加水印并清除 EXIF")
                }
            }
        }

        item {
            LiuxiaSectionCard(
                title = "PDF 合并、手写电子签名与 AES-256 加密",
                subtitle = "支持多份 PDF 合并、叠加手写透明签名与口令保护"
            ) {
                SignatureCanvas(
                    strokes = sigStrokes,
                    onStrokeStart = { pt -> sigStrokes = sigStrokes + listOf(listOf(pt)) },
                    onStrokeMove = { pt ->
                        if (sigStrokes.isNotEmpty()) {
                            sigStrokes = sigStrokes.dropLast(1) + listOf(sigStrokes.last() + pt)
                        }
                    },
                    onCanvasSizeChanged = { sigCanvasSize = it }
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(onClick = { sigStrokes = emptyList() }) { Text("重写签名") }
                    OutlinedTextField(
                        value = pdfPassword,
                        onValueChange = { pdfPassword = it },
                        label = { Text("可选 AES-256 加密口令") },
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                }
                Button(
                    onClick = { pdfMergeLauncher.launch(arrayOf("application/pdf")) },
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text("选择 PDF 合并 / 签章 / 加密")
                }
            }
        }

        item {
            LiuxiaSectionCard(
                title = "按需离线 OCR 文字识别",
                subtitle = if (packManager.isLanguageInstalled("chi_sim")) "中文语言包已就绪（离线零流量识别）"
                else "语言包不打进安装包，需要时从你的后台按需下载"
            ) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(
                        onClick = {
                            scope.launch {
                                packManager.fetchAvailablePacks().onSuccess { remotePacks = it }
                                    .onFailure { statusText = it.message ?: "拉取语言包列表失败" }
                            }
                        },
                        modifier = Modifier.weight(1f)
                    ) {
                        Text("获取后台语言包")
                    }
                    Button(
                        onClick = { ocrImageLauncher.launch("image/*") },
                        modifier = Modifier.weight(1f)
                    ) {
                        Text("离线识别图片")
                    }
                }

                downloadProgress?.let { p ->
                    LinearProgressIndicator(progress = { p }, modifier = Modifier.fillMaxWidth())
                }

                remotePacks.forEach { pack ->
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(pack.name)
                            Text("${pack.version} · ${SafeFileNames.formatBytes(pack.fileSize)}", style = MaterialTheme.typography.labelMedium)
                        }
                        OutlinedButton(onClick = {
                            scope.launch {
                                downloadProgress = 0.05f
                                val langCode = inferOcrLangCode(pack.packKey)
                                packManager.downloadAndVerifyPack(pack, langCode) { downloadProgress = it }
                                    .onSuccess { statusText = "语言包（$langCode）下载并校验 SHA-256 完成" }
                                    .onFailure { statusText = it.message ?: "下载失败" }
                                downloadProgress = null
                            }
                        }) { Text("下载") }
                    }
                }

                if (ocrResult.isNotBlank()) {
                    Text(ocrResult, style = MaterialTheme.typography.bodyMedium)
                }
            }
        }
    }
}

private enum class RedactionZonePreset(val label: String) {
    NONE("不打码"),
    BOTTOM_ID("底部证件号区"),
    CENTER_BAND("中部隐私条"),
    TOP_HEADER("顶部敏感信息");

    fun toRects(w: Int, h: Int): List<Rect> = when (this) {
        NONE -> emptyList()
        BOTTOM_ID -> listOf(Rect((w * 0.1f).toInt(), (h * 0.8f).toInt(), (w * 0.85f).toInt(), (h * 0.92f).toInt()))
        CENTER_BAND -> listOf(Rect((w * 0.1f).toInt(), (h * 0.42f).toInt(), (w * 0.9f).toInt(), (h * 0.58f).toInt()))
        TOP_HEADER -> listOf(Rect((w * 0.1f).toInt(), (h * 0.06f).toInt(), (w * 0.85f).toInt(), (h * 0.18f).toInt()))
    }
}

private fun inferOcrLangCode(packKey: String): String {
    val clean = packKey.lowercase().removePrefix("ocr-").removePrefix("ocr_").replace('-', '_')
    return clean.ifBlank { "chi_sim" }
}

private fun decodeUriBitmap(context: android.content.Context, uri: Uri, maxSide: Int = 2200): Bitmap? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
    var sample = 1
    while (bounds.outWidth / sample > maxSide || bounds.outHeight / sample > maxSide) {
        sample *= 2
    }
    val opts = BitmapFactory.Options().apply { inSampleSize = sample }
    return context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, opts) }
}
