package com.liuxia.feature.docscan.ui

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.graphics.Rect
import android.net.Uri
import android.provider.MediaStore
import android.widget.Toast
import androidx.exifinterface.media.ExifInterface
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Send
import androidx.compose.material.icons.rounded.CameraAlt
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.ContentCut
import androidx.compose.material.icons.rounded.Description
import androidx.compose.material.icons.rounded.DocumentScanner
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.Draw
import androidx.compose.material.icons.rounded.PhotoLibrary
import androidx.compose.material.icons.rounded.SaveAlt
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material.icons.rounded.Shield
import androidx.compose.material.icons.rounded.TextSnippet
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.liuxia.core.common.LocalMediaSaver
import com.liuxia.core.common.SafeFileNames
import com.liuxia.core.network.LiuxiaApiClient
import com.liuxia.core.network.ResourcePackDto
import com.liuxia.core.ui.LiuxiaChoicePill
import com.liuxia.core.ui.LiuxiaColors
import com.liuxia.core.ui.LiuxiaFeedbackBanner
import com.liuxia.core.ui.LiuxiaHeroCard
import com.liuxia.core.ui.LiuxiaHeroTone
import com.liuxia.core.ui.LiuxiaOutlineButton
import com.liuxia.core.ui.LiuxiaPrimaryButton
import com.liuxia.core.ui.LiuxiaSectionCard
import com.liuxia.core.ui.LiuxiaStatusPill
import com.liuxia.core.ui.LiuxiaTextField
import com.liuxia.feature.docscan.cv.DocumentEnhancer
import com.liuxia.feature.docscan.cv.EdgeAndQuadDetector
import com.liuxia.feature.docscan.cv.EnhanceMode
import com.liuxia.feature.docscan.cv.HomographyPerspectiveWarp
import com.liuxia.feature.docscan.cv.ImagePrivacyProcessor
import com.liuxia.feature.docscan.cv.TargetImageFormat
import com.liuxia.feature.docscan.cv.WatermarkColorPreset
import com.liuxia.feature.docscan.cv.WatermarkConfig
import com.liuxia.feature.docscan.cv.WatermarkStyle
import com.liuxia.feature.docscan.cv.WatermarkTemplatePreset
import com.liuxia.feature.docscan.ocr.OcrPackManager
import com.liuxia.feature.docscan.ocr.OfflineOcrEngine
import com.liuxia.feature.docscan.pdf.PdfEngine
import com.liuxia.feature.docscan.pdf.SignatureCanvas
import com.liuxia.feature.docscan.pdf.renderSignatureBitmap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean

private data class OcrSession(val bitmap: Bitmap, val text: String)

private enum class SignaturePageTarget(val label: String) {
    FIRST("首页"),
    LAST("末页"),
    CUSTOM("指定页")
}

@Composable
fun DocScanHubScreen(
    workDir: File,
    ocrRootDir: File,
    apiClient: LiuxiaApiClient,
    onSendToComputer: (List<Uri>) -> Unit,
    contentPadding: PaddingValues,
    cacheRevision: Int = 0,
    incomingWatermarkUri: Uri? = null,
    onConsumeIncomingWatermarkUri: () -> Unit = {},
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val packManager = remember(ocrRootDir) { OcrPackManager(ocrRootDir, apiClient) }
    val ocrEngine = remember(packManager) { OfflineOcrEngine(packManager) }

    // Scanner state (rememberSaveable survives HyperOS camera Activity recreation!)
    var activeModeName by rememberSaveable { mutableStateOf(EnhanceMode.SHADOW_REMOVE.name) }
    val activeMode = remember(activeModeName) {
        EnhanceMode.entries.firstOrNull { it.name == activeModeName } ?: EnhanceMode.SHADOW_REMOVE
    }
    var isBusy by remember { mutableStateOf(false) }
    var isSavingLocal by remember { mutableStateOf(false) }
    var savedLocalInfo by rememberSaveable { mutableStateOf<String?>(null) }
    var savedLocalUriStr by rememberSaveable { mutableStateOf<String?>(null) }
    var savedLocalMime by rememberSaveable { mutableStateOf<String?>(null) }

    // Watermark Studio state (templates + full custom + live preview + format + spacing + local save)
    var wmTemplate by remember { mutableStateOf(WatermarkTemplatePreset.ID_CARD) }
    var wmStyle by remember { mutableStateOf(WatermarkTemplatePreset.ID_CARD.style) }
    var wmColor by remember { mutableStateOf(WatermarkTemplatePreset.ID_CARD.colorPreset) }
    var wmFormat by remember { mutableStateOf(TargetImageFormat.JPEG) }
    var wmText by remember { mutableStateOf(WatermarkTemplatePreset.ID_CARD.resolvedText()) }
    var wmAlpha by remember { mutableFloatStateOf(WatermarkTemplatePreset.ID_CARD.alpha.toFloat()) }
    var wmTextSize by remember { mutableFloatStateOf(WatermarkTemplatePreset.ID_CARD.textSizeSp) }
    var wmAngle by remember { mutableFloatStateOf(WatermarkTemplatePreset.ID_CARD.angleDegrees) }
    var wmSpacing by remember { mutableFloatStateOf(WatermarkTemplatePreset.ID_CARD.spacingPx.toFloat()) }
    var redactionPreset by remember { mutableStateOf(RedactionZonePreset.NONE) }
    var targetKbInput by remember { mutableStateOf("800") }
    var wmSourceUriStr by rememberSaveable { mutableStateOf<String?>(null) }
    val wmSourceUri = remember(wmSourceUriStr) { wmSourceUriStr?.let(Uri::parse) }
    var wmSourceThumb by remember { mutableStateOf<Bitmap?>(null) }
    var wmLivePreview by remember { mutableStateOf<Bitmap?>(null) }

    // PDF & OCR state
    var pdfPassword by remember { mutableStateOf("") }
    var sigPageTarget by remember { mutableStateOf(SignaturePageTarget.FIRST) }
    var sigCustomPageInput by remember { mutableStateOf("1") }
    var splitStartPage by remember { mutableStateOf("1") }
    var splitEndPage by remember { mutableStateOf("1") }
    var statusText by rememberSaveable { mutableStateOf("文档扫描、模板加水印、脱敏与签章全部本机离线完成，可直接保存本地或传给电脑") }
    var lastOutputFilePath by rememberSaveable { mutableStateOf<String?>(null) }
    var lastScanImagePath by rememberSaveable { mutableStateOf<String?>(null) }
    val lastOutputFile = remember(lastOutputFilePath) { lastOutputFilePath?.let(::File) }
    val lastScanImageFile = remember(lastScanImagePath) { lastScanImagePath?.let(::File) }
    var previewBitmap by remember { mutableStateOf<Bitmap?>(null) }
    var ocrSession by remember { mutableStateOf<OcrSession?>(null) }
    var remotePacks by remember { mutableStateOf<List<ResourcePackDto>>(emptyList()) }
    var installedOcrLangs by remember { mutableStateOf<List<String>>(emptyList()) }
    var activeOcrLang by remember { mutableStateOf("chi_sim") }
    var downloadProgress by remember { mutableStateOf<Float?>(null) }

    var pendingCameraPhotoPath by rememberSaveable { mutableStateOf<String?>(null) }
    var sigStrokes by remember { mutableStateOf<List<List<Offset>>>(emptyList()) }
    var sigCanvasSize by remember { mutableStateOf(IntSize(600, 240)) }

    // On API 26+, NativeAllocationRegistry frees UI-bound Bitmaps safely once HWUI RenderThread releases them;
    // never manually recycle Compose UI Bitmaps in DisposableEffect or state swaps (prevents HWUI crashes).

    LaunchedEffect(packManager, cacheRevision) {
        val langs = withContext(Dispatchers.IO) { packManager.listInstalledLanguages() }
        installedOcrLangs = langs
        if (langs.isNotEmpty() && activeOcrLang !in langs) {
            activeOcrLang = langs.first()
        }
        if (lastOutputFile?.exists() != true) {
            lastOutputFilePath = null
        }
        if (lastScanImageFile?.exists() != true) {
            lastScanImagePath = null
        }
    }

    LaunchedEffect(incomingWatermarkUri) {
        val uri = incomingWatermarkUri ?: return@LaunchedEffect
        wmSourceUriStr = uri.toString()
        onConsumeIncomingWatermarkUri()
        runCatching {
            withContext(Dispatchers.IO) { decodeUriBitmap(context, uri, maxSide = 960) }
        }.onSuccess { thumb ->
            wmSourceThumb = thumb
            statusText = if (thumb != null) {
                "已从系统分享载入图片，可直接选择水印模板并存本地相册"
            } else {
                "无法读取分享的图片，请换一张尝试"
            }
        }
    }

    // Restore thumbnail & scan preview cleanly if Activity was recreated by HyperOS
    LaunchedEffect(wmSourceUriStr) {
        val uri = wmSourceUri ?: return@LaunchedEffect
        if (wmSourceThumb == null) {
            runCatching {
                withContext(Dispatchers.IO) { decodeUriBitmap(context, uri, maxSide = 960) }
            }.onSuccess { thumb -> if (thumb != null) wmSourceThumb = thumb }
        }
    }
    LaunchedEffect(lastScanImagePath) {
        val imgFile = lastScanImageFile ?: return@LaunchedEffect
        if (previewBitmap == null && imgFile.exists()) {
            runCatching {
                withContext(Dispatchers.IO) {
                    BitmapFactory.decodeFile(imgFile.absolutePath)
                }
            }.onSuccess { bmp -> if (bmp != null) previewBitmap = bmp }
        }
    }

    // Live preview updates automatically with 60ms debounce + cancellation check to prevent slider jank/OOM
    LaunchedEffect(wmSourceThumb, wmText, wmStyle, wmColor, wmAlpha, wmTextSize, wmAngle, wmSpacing, redactionPreset) {
        val base = wmSourceThumb ?: return@LaunchedEffect
        delay(60L)
        try {
            val nextPreview = withContext(Dispatchers.Default) {
                ensureActive()
                val rects = redactionPreset.toRects(base.width, base.height)
                val redacted = if (rects.isNotEmpty()) ImagePrivacyProcessor.applyMosaicRedaction(base, rects, blockSize = 16) else base
                try {
                    ensureActive()
                    ImagePrivacyProcessor.applyTiledWatermark(
                        redacted,
                        WatermarkConfig(
                            text = wmText,
                            angleDegrees = wmAngle,
                            textSizeSp = wmTextSize,
                            alpha = wmAlpha.toInt(),
                            spacingPx = wmSpacing.toInt(),
                            style = wmStyle,
                            colorRgb = wmColor.rgb
                        )
                    )
                } finally {
                    if (redacted !== base && !redacted.isRecycled) redacted.recycle()
                }
            }
            wmLivePreview = nextPreview
        } catch (ce: CancellationException) {
            throw ce
        } catch (t: Throwable) {
            statusText = "实时预览生成失败：${t.message ?: "内存不足"}"
        }
    }

    fun applyWatermarkTemplate(preset: WatermarkTemplatePreset) {
        wmTemplate = preset
        wmText = preset.resolvedText()
        wmStyle = preset.style
        wmColor = preset.colorPreset
        wmAlpha = preset.alpha.toFloat()
        wmTextSize = preset.textSizeSp
        wmAngle = preset.angleDegrees
        wmSpacing = preset.spacingPx.toFloat()
    }

    fun exportWatermarkedImage(saveDirectlyToGallery: Boolean, sendDirectlyToPc: Boolean) {
        if (isBusy) return
        val uri = wmSourceUri ?: run {
            statusText = "请先选择一张需要加水印或脱敏的图片"
            return
        }
        scope.launch {
            isBusy = true
            statusText = "正在生成高清防盗水印图（${wmFormat.label}）并剥离拍摄定位信息..."
            try {
                val res = withContext(Dispatchers.IO) {
                    workDir.mkdirs()
                    val bmp = decodeUriBitmap(context, uri, maxSide = 2400) ?: error("无法读取选中的图片")
                    var withRedaction: Bitmap? = null
                    var watermarked: Bitmap? = null
                    try {
                        val rects = redactionPreset.toRects(bmp.width, bmp.height)
                        withRedaction = if (rects.isNotEmpty()) ImagePrivacyProcessor.applyMosaicRedaction(bmp, rects) else bmp
                        watermarked = ImagePrivacyProcessor.applyTiledWatermark(
                            withRedaction,
                            WatermarkConfig(
                                text = wmText,
                                angleDegrees = wmAngle,
                                textSizeSp = wmTextSize,
                                alpha = wmAlpha.toInt(),
                                spacingPx = wmSpacing.toInt(),
                                style = wmStyle,
                                colorRgb = wmColor.rgb
                            )
                        )
                        val targetBytes = (targetKbInput.toLongOrNull() ?: 800L).coerceAtLeast(80L) * 1024L
                        val outFile = File(workDir, "流匣水印_${System.currentTimeMillis()}.${wmFormat.ext}")
                        ImagePrivacyProcessor.compressToTargetSize(watermarked, targetBytes, wmFormat, outFile)
                        if (wmFormat != TargetImageFormat.PNG) {
                            runCatching { ImagePrivacyProcessor.stripAllExifMetadata(outFile) }
                        }
                        val preview = scaleBitmapDown(watermarked, 1080)
                        val mime = when (wmFormat) {
                            TargetImageFormat.JPEG -> "image/jpeg"
                            TargetImageFormat.WEBP -> "image/webp"
                            TargetImageFormat.PNG -> "image/png"
                        }
                        val saveResult = if (saveDirectlyToGallery) {
                            LocalMediaSaver.saveToPublicStorage(context, outFile, outFile.name, mime)
                        } else null
                        Triple(outFile, preview, saveResult)
                    } finally {
                        if (watermarked != null && !watermarked.isRecycled) watermarked.recycle()
                        if (withRedaction != null && withRedaction !== bmp && !withRedaction.isRecycled) withRedaction.recycle()
                        if (!bmp.isRecycled) bmp.recycle()
                    }
                }
                lastOutputFilePath = res.first.absolutePath
                lastScanImagePath = null
                savedLocalInfo = null
                savedLocalUriStr = null
                previewBitmap = res.second
                when {
                    saveDirectlyToGallery -> {
                        val saveRes = res.third
                        if (saveRes != null && saveRes.isSuccess) {
                            val saved = saveRes.getOrThrow()
                            savedLocalInfo = saved.displayPath
                            savedLocalUriStr = saved.uri?.toString()
                            savedLocalMime = LocalMediaSaver.inferMimeType(res.first.name)
                            statusText = "已直接保存到本地：${saved.displayPath}（已清除定位信息）"
                            Toast.makeText(context, "已保存到相册：${saved.displayPath}", Toast.LENGTH_LONG).show()
                        } else {
                            val msg = "保存到相册失败：${saveRes?.exceptionOrNull()?.message ?: "请检查存储权限"}"
                            statusText = "$msg（已暂存结果，可点上方重试或分享）"
                            Toast.makeText(context, msg, Toast.LENGTH_LONG).show()
                        }
                    }
                    sendDirectlyToPc -> {
                        val fileUri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", res.first)
                        statusText = "水印图已生成，正在跳转发送给电脑..."
                        onSendToComputer(listOf(fileUri))
                    }
                    else -> {
                        statusText = "水印脱敏完成：${res.first.name}（${SafeFileNames.formatBytes(res.first.length())}）"
                    }
                }
            } catch (ce: CancellationException) {
                throw ce
            } catch (t: Throwable) {
                statusText = "处理图片失败：${t.message ?: "请重新选择图片"}"
            } finally {
                isBusy = false
            }
        }
    }

    fun processDocumentScanUri(uri: Uri, deleteSourceAfter: File? = null) {
        if (isBusy) {
            deleteSourceAfter?.let { runCatching { it.delete() } }
            return
        }
        scope.launch {
            isBusy = true
            savedLocalInfo = null
            savedLocalUriStr = null
            statusText = "正在自动寻边、透视拉正与光照增强..."
            try {
                val result = withContext(Dispatchers.IO) {
                    workDir.mkdirs()
                    val bmp = decodeUriBitmap(context, uri, maxSide = 2000) ?: error("读取图片失败，请重新选择或拍摄")
                    val w = bmp.width
                    val h = bmp.height
                    val pixels = IntArray(w * h)
                    bmp.getPixels(pixels, 0, w, 0, 0, w, h)
                    bmp.recycle()

                    val quad = EdgeAndQuadDetector.detectQuadFromArgb(pixels, w, h)
                    val (dw, dh) = HomographyPerspectiveWarp.suggestedOutputSize(quad)
                    val warped = HomographyPerspectiveWarp.warp(pixels, w, h, quad, dw, dh)
                    val enhanced = DocumentEnhancer.enhance(warped, dw, dh, activeMode)
                    val outBmp = Bitmap.createBitmap(enhanced, dw, dh, Bitmap.Config.ARGB_8888)
                    val ts = System.currentTimeMillis()
                    val pdfOut = File(workDir, "扫描文档_$ts.pdf")
                    val jpgOut = File(workDir, "扫描图_$ts.jpg")
                    val previewBmp = try {
                        // Also write a crisp HD JPG copy so user can save to Gallery OR save PDF to Downloads!
                        jpgOut.outputStream().buffered().use { os ->
                            outBmp.compress(Bitmap.CompressFormat.JPEG, 92, os)
                        }
                        PdfEngine.imagesToPdf(listOf(outBmp), pdfOut)
                        scaleBitmapDown(outBmp, 1080)
                    } finally {
                        if (!outBmp.isRecycled) outBmp.recycle()
                    }
                    Triple(pdfOut, jpgOut, previewBmp)
                }
                lastOutputFilePath = result.first.absolutePath
                lastScanImagePath = result.second.absolutePath
                previewBitmap = result.third
                statusText = "文档扫描拉正完成：${result.first.name}（可保存到本地下载/相册或传给电脑）"
                Toast.makeText(context, "文档扫描完成，可在下方保存 PDF 或图片", Toast.LENGTH_SHORT).show()
            } catch (ce: CancellationException) {
                throw ce
            } catch (t: Throwable) {
                val msg = "扫描处理失败：${t.message ?: "请重新拍摄或选图"}"
                statusText = msg
                Toast.makeText(context, msg, Toast.LENGTH_LONG).show()
            } finally {
                isBusy = false
                deleteSourceAfter?.let { runCatching { it.delete() } }
            }
        }
    }

    // Explicit ACTION_IMAGE_CAPTURE with ClipData + READ/WRITE URI grants fixes Xiaomi HyperOS / Android 16-17 camera write rejections
    val takePictureLauncher = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
        val path = pendingCameraPhotoPath
        pendingCameraPhotoPath = null
        val file = path?.let { File(it) }
        if (file != null && file.exists() && file.length() > 0L) {
            runCatching {
                val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
                processDocumentScanUri(uri, deleteSourceAfter = file)
            }.onFailure { err ->
                runCatching { file.delete() }
                val msg = "读取拍摄照片失败：${err.message}"
                statusText = msg
                Toast.makeText(context, msg, Toast.LENGTH_LONG).show()
            }
        } else {
            file?.let { runCatching { it.delete() } }
            if (res.resultCode == android.app.Activity.RESULT_OK) {
                val msg = "未获取到拍摄照片（部分相机需重新授权），请重试或点「相册选图」"
                statusText = msg
                Toast.makeText(context, msg, Toast.LENGTH_LONG).show()
            }
        }
    }

    fun launchCameraScan() {
        runCatching {
            workDir.mkdirs()
            val photo = File(workDir, "cam_scan_${System.currentTimeMillis()}.jpg")
            if (!photo.exists()) photo.createNewFile()
            pendingCameraPhotoPath = photo.absolutePath
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", photo)
            val intent = Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
                putExtra(MediaStore.EXTRA_OUTPUT, uri)
                clipData = ClipData.newRawUri("scan_photo", uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
            }
            takePictureLauncher.launch(intent)
        }.onFailure { err ->
            pendingCameraPhotoPath = null
            val msg = "无法打开系统相机：${err.message ?: "请检查相机权限或改用相册选图"}"
            statusText = msg
            Toast.makeText(context, msg, Toast.LENGTH_LONG).show()
        }
    }

    val cameraPermissionLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) {
            launchCameraScan()
        } else {
            statusText = "未授予相机权限，请在系统应用设置中开启相机权限，或使用「相册选图」扫描文档"
            Toast.makeText(context, "未授予相机权限，可改用相册选图或在设置中开启", Toast.LENGTH_LONG).show()
        }
    }

    val scanImageLauncher = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        uri?.let { processDocumentScanUri(it) }
    }

    val watermarkImagePicker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        uri ?: return@rememberLauncherForActivityResult
        wmSourceUriStr = uri.toString()
        scope.launch {
            runCatching {
                withContext(Dispatchers.IO) { decodeUriBitmap(context, uri, maxSide = 960) }
            }.onSuccess { thumb ->
                wmSourceThumb = thumb
                statusText = if (thumb != null) {
                    "已载入图片，可切换水印模板与滑块实时预览，满意后直接存本地"
                } else {
                    "无法读取所选图片，请换一张尝试"
                }
            }.onFailure { err ->
                statusText = "读取图片失败：${err.message}"
            }
        }
    }

    val pdfMergeLauncher = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (uris.isEmpty() || isBusy) return@rememberLauncherForActivityResult
        scope.launch {
            isBusy = true
            statusText = "正在合并处理 ${uris.size} 份文档..."
            try {
                val out = withContext(Dispatchers.IO) {
                    workDir.mkdirs()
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
                        require(tempFiles.isNotEmpty()) { "无法读取所选 PDF 文档" }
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
                            val targetPageIdx = when (sigPageTarget) {
                                SignaturePageTarget.FIRST -> 0
                                SignaturePageTarget.LAST -> -1
                                SignaturePageTarget.CUSTOM -> (sigCustomPageInput.toIntOrNull()?.coerceAtLeast(1) ?: 1) - 1
                            }
                            try {
                                PdfEngine.overlaySignature(current, targetPageIdx, sigBmp, 0.55f, 0.85f, 0.3f, signed)
                            } finally {
                                if (!sigBmp.isRecycled) sigBmp.recycle()
                            }
                            intermediates.add(current)
                            current = signed
                        }
                        if (pdfPassword.isNotBlank()) {
                            val enc = File(workDir, "加密文档_${System.currentTimeMillis()}.pdf")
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
                lastOutputFilePath = out.absolutePath
                lastScanImagePath = null
                savedLocalInfo = null
                savedLocalUriStr = null
                previewBitmap = null
                statusText = "文档处理完成：${out.name}（点击「保存到本地」可永久保存）"
                Toast.makeText(context, "文档处理完成：${out.name}，请向上滑动到顶部结果卡片保存", Toast.LENGTH_LONG).show()
            } catch (ce: CancellationException) {
                throw ce
            } catch (err: Throwable) {
                val msg = "文档处理失败：${err.message ?: "请检查文档格式"}"
                statusText = msg
                Toast.makeText(context, msg, Toast.LENGTH_LONG).show()
            } finally {
                isBusy = false
            }
        }
    }

    val pdfSplitLauncher = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri == null || isBusy) return@rememberLauncherForActivityResult
        scope.launch {
            isBusy = true
            val sPage = splitStartPage.toIntOrNull()?.coerceAtLeast(1) ?: 1
            val ePage = splitEndPage.toIntOrNull()?.coerceAtLeast(sPage) ?: sPage
            statusText = "正在提取第 $sPage 至 $ePage 页..."
            try {
                val out = withContext(Dispatchers.IO) {
                    workDir.mkdirs()
                    val tempSrc = File(workDir, "split_src_${System.currentTimeMillis()}.pdf")
                    try {
                        context.contentResolver.openInputStream(uri)?.use { input ->
                            tempSrc.outputStream().use { input.copyTo(it) }
                        } ?: error("无法读取文档")
                        val dst = File(workDir, "拆分第${sPage}-${ePage}页_${System.currentTimeMillis()}.pdf")
                        PdfEngine.splitPdf(tempSrc, sPage, ePage, dst)
                    } finally {
                        runCatching { tempSrc.delete() }
                    }
                }
                lastOutputFilePath = out.absolutePath
                lastScanImagePath = null
                savedLocalInfo = null
                savedLocalUriStr = null
                previewBitmap = null
                statusText = "按页拆分完成：${out.name}（可保存到本地或传给电脑）"
                Toast.makeText(context, "拆分完成：${out.name}，请向上滑动到顶部结果卡片保存", Toast.LENGTH_LONG).show()
            } catch (ce: CancellationException) {
                throw ce
            } catch (err: Throwable) {
                val msg = "拆分失败：${err.message ?: "请检查页码范围"}"
                statusText = msg
                Toast.makeText(context, msg, Toast.LENGTH_LONG).show()
            } finally {
                isBusy = false
            }
        }
    }

    val ocrImageLauncher = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri == null || isBusy) return@rememberLauncherForActivityResult
        scope.launch {
            isBusy = true
            statusText = "正在离线提取图片文字..."
            try {
                val bmp = withContext(Dispatchers.IO) { decodeUriBitmap(context, uri, maxSide = 2000) }
                if (bmp == null) {
                    statusText = "无法读取选中图片"
                    return@launch
                }
                val targetLang = activeOcrLang.ifBlank { installedOcrLangs.firstOrNull() ?: "chi_sim" }
                ocrEngine.recognizeText(bmp, targetLang).onSuccess { text ->
                    ocrSession = OcrSession(bmp, text)
                    statusText = "离线识别完成（$targetLang），共提取 ${text.length} 个字符"
                }.onFailure { err ->
                    if (!bmp.isRecycled) bmp.recycle()
                    statusText = err.message ?: "尚未下载离线识别语言包，请先点「获取语言包」"
                }
            } catch (ce: CancellationException) {
                throw ce
            } catch (err: Throwable) {
                statusText = "离线识别失败：${err.message}"
            } finally {
                isBusy = false
            }
        }
    }

    LazyColumn(
        modifier = modifier
            .fillMaxSize()
            .imePadding(),
        contentPadding = contentPadding,
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        // Status tip bar
        item {
            LiuxiaFeedbackBanner(text = statusText)
        }

        // Luminous Indigo Hero — Smart Document Scanner
        item {
            LiuxiaHeroCard(tone = LiuxiaHeroTone.INDIGO) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text("智能文档扫描", color = Color(0xFFFAF8F5), style = MaterialTheme.typography.titleLarge)
                        Text(
                            "自动寻边、透视拉正、去除阴影并生成高清文档",
                            color = Color(0xFFFAF8F5).copy(alpha = 0.68f),
                            style = MaterialTheme.typography.bodyMedium
                        )
                    }
                    LiuxiaStatusPill(
                        text = "全离线",
                        containerColor = Color.White.copy(alpha = 0.12f),
                        contentColor = LiuxiaColors.SageLight
                    )
                }

                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(EnhanceMode.entries) { mode ->
                        val active = activeMode == mode
                        Surface(
                            shape = CircleShape,
                            color = if (active) Color(0xFFFAF8F5) else Color.White.copy(alpha = 0.10f),
                            onClick = { activeModeName = mode.name }
                        ) {
                            Text(
                                text = mode.label,
                                color = if (active) Color(0xFF111111) else Color(0xFFFAF8F5).copy(alpha = 0.85f),
                                style = MaterialTheme.typography.labelMedium,
                                modifier = Modifier.padding(horizontal = 13.dp, vertical = 7.dp)
                            )
                        }
                    }
                }

                if (isBusy) {
                    LinearProgressIndicator(
                        color = Color.White,
                        trackColor = Color.White.copy(alpha = 0.22f),
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(CircleShape)
                    )
                }

                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    LiuxiaPrimaryButton(
                        text = if (isBusy) "处理中..." else "拍照扫描",
                        icon = Icons.Rounded.CameraAlt,
                        enabled = !isBusy,
                        onDarkSurface = true,
                        onClick = {
                            if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
                                PackageManager.PERMISSION_GRANTED
                            ) {
                                launchCameraScan()
                            } else {
                                cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
                            }
                        },
                        modifier = Modifier.weight(1f)
                    )
                    LiuxiaOutlineButton(
                        text = "相册选图",
                        icon = Icons.Rounded.PhotoLibrary,
                        enabled = !isBusy,
                        onDarkSurface = true,
                        onClick = { scanImageLauncher.launch("image/*") },
                        modifier = Modifier.weight(1f)
                    )
                }
            }
        }

        // Latest Output Result with Save Locally + Send to PC + Share
        lastOutputFile?.takeIf { it.exists() }?.let { file ->
            item {
                LiuxiaSectionCard(
                    title = "处理结果已就绪",
                    subtitle = "${file.name} · ${SafeFileNames.formatBytes(file.length())}",
                    leadingIcon = Icons.Rounded.DocumentScanner
                ) {
                    previewBitmap?.takeIf { !it.isRecycled }?.let { bmp ->
                        Image(
                            bitmap = bmp.asImageBitmap(),
                            contentDescription = "文档处理预览",
                            contentScale = ContentScale.Fit,
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(max = 220.dp)
                                .clip(RoundedCornerShape(14.dp))
                                .background(MaterialTheme.colorScheme.surfaceContainer)
                                .border(1.dp, MaterialTheme.colorScheme.outline, RoundedCornerShape(14.dp))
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
                                    .padding(horizontal = 12.dp, vertical = 9.dp),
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
                                            if (!openSavedUri(context, Uri.parse(uriStr), savedLocalMime ?: LocalMediaSaver.inferMimeType(file.name))) {
                                                Toast.makeText(context, "未找到支持打开此格式的阅读器，可在系统「文件管理 / 下载 / 流匣」查看", Toast.LENGTH_LONG).show()
                                            }
                                        }
                                    )
                                }
                            }
                        }
                    }

                    LiuxiaPrimaryButton(
                        text = if (isSavingLocal) "正在保存到本地..." else if (file.extension.equals("pdf", ignoreCase = true)) "保存 PDF 文档到本地下载目录" else "不传输，直接保存到本地",
                        icon = Icons.Rounded.SaveAlt,
                        enabled = !isSavingLocal,
                        onClick = {
                            if (!file.exists()) {
                                lastOutputFilePath = null
                                statusText = "临时文件已被清理，请重新生成"
                                Toast.makeText(context, "临时文件已被清理，请重新生成", Toast.LENGTH_SHORT).show()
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
                                            ?: saved.file?.let { f ->
                                                runCatching {
                                                    FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", f).toString()
                                                }.getOrNull()
                                            }
                                        savedLocalMime = LocalMediaSaver.inferMimeType(file.name)
                                        statusText = "已永久保存到本地：${saved.displayPath}"
                                        Toast.makeText(context, "已保存到：${saved.displayPath}", Toast.LENGTH_LONG).show()
                                    }.onFailure { err ->
                                        val msg = "保存本地失败：${err.message ?: "请检查存储权限"}"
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

                    lastScanImageFile?.takeIf { it.exists() && file.extension.equals("pdf", ignoreCase = true) }?.let { imgFile ->
                        LiuxiaOutlineButton(
                            text = if (isSavingLocal) "保存中..." else "同时保存高清扫描图片到手机相册",
                            icon = Icons.Rounded.PhotoLibrary,
                            enabled = !isSavingLocal,
                            onClick = {
                                isSavingLocal = true
                                scope.launch {
                                    try {
                                        val res = withContext(Dispatchers.IO) {
                                            LocalMediaSaver.saveToPublicStorage(context, imgFile, imgFile.name, "image/jpeg")
                                        }
                                        res.onSuccess { saved ->
                                            savedLocalInfo = saved.displayPath
                                            savedLocalUriStr = saved.uri?.toString()
                                            savedLocalMime = "image/jpeg"
                                            statusText = "扫描图片已保存到相册：${saved.displayPath}"
                                            Toast.makeText(context, "已保存到相册：${saved.displayPath}", Toast.LENGTH_LONG).show()
                                        }.onFailure { err ->
                                            val msg = "保存图片失败：${err.message}"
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
                    }

                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        LiuxiaOutlineButton(
                            text = "传给电脑",
                            icon = Icons.AutoMirrored.Rounded.Send,
                            onClick = {
                                if (!file.exists()) {
                                    lastOutputFilePath = null
                                    statusText = "临时文件已被清理，请重新生成"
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
                                    lastOutputFilePath = null
                                    statusText = "临时文件已被清理，请重新生成"
                                } else if (!shareOutputFile(context, file)) {
                                    statusText = "调用系统分享失败，请先保存到本地"
                                }
                            },
                            modifier = Modifier.weight(1f)
                        )
                    }
                }
            }
        }

        // Rich Watermark Studio (6 Templates + Full Customization + Live Preview + Save Locally Without Transfer)
        item {
            LiuxiaSectionCard(
                title = "证件水印模板与隐私脱敏",
                subtitle = "选模板或自由调节样式、颜色与透明度，支持不传输直接存相册",
                leadingIcon = Icons.Rounded.Shield,
                iconTint = MaterialTheme.colorScheme.primary
            ) {
                LiuxiaOutlineButton(
                    text = if (wmSourceThumb == null) "先从相册选择图片（实时预览水印）" else "更换待加水印的图片",
                    icon = Icons.Rounded.PhotoLibrary,
                    onClick = { watermarkImagePicker.launch("image/*") },
                    modifier = Modifier.fillMaxWidth()
                )

                // Live WYSIWYG Watermark Preview
                wmLivePreview?.let { bmp ->
                    Image(
                        bitmap = bmp.asImageBitmap(),
                        contentDescription = "水印实时预览",
                        contentScale = ContentScale.Fit,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(max = 220.dp)
                            .clip(RoundedCornerShape(16.dp))
                            .background(MaterialTheme.colorScheme.surfaceContainer)
                            .border(1.dp, MaterialTheme.colorScheme.outline, RoundedCornerShape(16.dp))
                    )
                }

                Text("选择水印模板", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(WatermarkTemplatePreset.entries) { preset ->
                        LiuxiaChoicePill(
                            label = preset.label,
                            selected = wmTemplate == preset,
                            onClick = { applyWatermarkTemplate(preset) }
                        )
                    }
                }

                LiuxiaTextField(
                    value = wmText,
                    onValueChange = { wmText = it },
                    placeholder = "自定义水印内容（可留空仅打码去定位）"
                )

                Text("排布样式与局部打码", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(WatermarkStyle.entries) { st ->
                        LiuxiaChoicePill(
                            label = st.label,
                            selected = wmStyle == st,
                            onClick = { wmStyle = st }
                        )
                    }
                }

                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(RedactionZonePreset.entries) { preset ->
                        LiuxiaChoicePill(
                            label = preset.label,
                            selected = redactionPreset == preset,
                            onClick = { redactionPreset = preset }
                        )
                    }
                }

                Text("水印颜色", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(WatermarkColorPreset.entries) { c ->
                        val active = wmColor == c
                        Surface(
                            shape = CircleShape,
                            color = if (active) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surfaceVariant,
                            onClick = { wmColor = c }
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(12.dp)
                                        .clip(CircleShape)
                                        .background(Color(c.rgb))
                                        .border(1.dp, MaterialTheme.colorScheme.outlineVariant, CircleShape)
                                )
                                Text(
                                    text = c.label,
                                    color = if (active) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurfaceVariant,
                                    style = MaterialTheme.typography.labelMedium
                                )
                            }
                        }
                    }
                }

                // Sliders for opacity, size, angle
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text("透明度", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text("${(wmAlpha / 255f * 100).toInt()}%", style = MaterialTheme.typography.labelMedium)
                    }
                    Slider(
                        value = wmAlpha,
                        onValueChange = { wmAlpha = it },
                        valueRange = 20f..230f,
                        colors = SliderDefaults.colors(
                            thumbColor = MaterialTheme.colorScheme.primary,
                            activeTrackColor = MaterialTheme.colorScheme.primary
                        )
                    )

                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text("字号大小", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text("${wmTextSize.toInt()}", style = MaterialTheme.typography.labelMedium)
                    }
                    Slider(
                        value = wmTextSize,
                        onValueChange = { wmTextSize = it },
                        valueRange = 16f..54f,
                        colors = SliderDefaults.colors(
                            thumbColor = MaterialTheme.colorScheme.primary,
                            activeTrackColor = MaterialTheme.colorScheme.primary
                        )
                    )

                    if (wmStyle != WatermarkStyle.CORNER) {
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Text("倾斜角度", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            Text("${wmAngle.toInt()}°", style = MaterialTheme.typography.labelMedium)
                        }
                        Slider(
                            value = wmAngle,
                            onValueChange = { wmAngle = it },
                            valueRange = -60f..60f,
                            colors = SliderDefaults.colors(
                                thumbColor = MaterialTheme.colorScheme.primary,
                                activeTrackColor = MaterialTheme.colorScheme.primary
                            )
                        )
                    }

                    if (wmStyle == WatermarkStyle.TILED) {
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Text("平铺间距", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            Text("${wmSpacing.toInt()} 像素", style = MaterialTheme.typography.labelMedium)
                        }
                        Slider(
                            value = wmSpacing,
                            onValueChange = { wmSpacing = it },
                            valueRange = 80f..360f,
                            colors = SliderDefaults.colors(
                                thumbColor = MaterialTheme.colorScheme.primary,
                                activeTrackColor = MaterialTheme.colorScheme.primary
                            )
                        )
                    }
                }

                Text("输出图片格式", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(TargetImageFormat.entries) { fmt ->
                        LiuxiaChoicePill(
                            label = fmt.label,
                            selected = wmFormat == fmt,
                            onClick = { wmFormat = fmt }
                        )
                    }
                }

                LiuxiaTextField(
                    value = targetKbInput,
                    onValueChange = { targetKbInput = it.filter(Char::isDigit).take(5) },
                    placeholder = "输出体积上限（单位 KB，如 800）"
                )

                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    LiuxiaPrimaryButton(
                        text = if (isBusy) "处理中..." else "存到本地相册",
                        icon = Icons.Rounded.SaveAlt,
                        enabled = wmSourceUri != null && !isBusy,
                        onClick = { exportWatermarkedImage(saveDirectlyToGallery = true, sendDirectlyToPc = false) },
                        modifier = Modifier.weight(1.1f)
                    )
                    LiuxiaOutlineButton(
                        text = "传给电脑",
                        icon = Icons.AutoMirrored.Rounded.Send,
                        enabled = wmSourceUri != null && !isBusy,
                        onClick = { exportWatermarkedImage(saveDirectlyToGallery = false, sendDirectlyToPc = true) },
                        modifier = Modifier.weight(0.95f)
                    )
                }
            }
        }

        // PDF Merge, Hand Signature, Encryption & Page Split
        item {
            LiuxiaSectionCard(
                title = "文档合并、签章、加密与拆分",
                subtitle = "支持手写透明签名叠加、多份合并、口令加密及按页码提取",
                leadingIcon = Icons.Rounded.Draw,
                iconTint = LiuxiaColors.Violet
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

                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text("签章页：", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    SignaturePageTarget.entries.forEach { t ->
                        LiuxiaChoicePill(
                            label = t.label,
                            selected = sigPageTarget == t,
                            onClick = { sigPageTarget = t }
                        )
                    }
                }
                if (sigPageTarget == SignaturePageTarget.CUSTOM) {
                    LiuxiaTextField(
                        value = sigCustomPageInput,
                        onValueChange = { sigCustomPageInput = it.filter(Char::isDigit).take(4) },
                        placeholder = "输入要叠加签章的页码（从 1 开始）"
                    )
                }

                Row(
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    LiuxiaOutlineButton(text = "清空签名", onClick = { sigStrokes = emptyList() })
                    LiuxiaTextField(
                        value = pdfPassword,
                        onValueChange = { pdfPassword = it },
                        placeholder = "可选：文档加密口令",
                        visualTransformation = PasswordVisualTransformation(),
                        modifier = Modifier.weight(1f)
                    )
                }

                LiuxiaPrimaryButton(
                    text = if (isBusy) "正在处理文档..." else "选择文档执行合并 / 签章 / 加密",
                    icon = Icons.Rounded.Description,
                    enabled = !isBusy,
                    onClick = { pdfMergeLauncher.launch(arrayOf("application/pdf")) },
                    modifier = Modifier.fillMaxWidth()
                )

                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        LiuxiaTextField(
                            value = splitStartPage,
                            onValueChange = { splitStartPage = it.filter(Char::isDigit).take(4) },
                            placeholder = "起始页",
                            modifier = Modifier.weight(1f)
                        )
                        Text("至", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        LiuxiaTextField(
                            value = splitEndPage,
                            onValueChange = { splitEndPage = it.filter(Char::isDigit).take(4) },
                            placeholder = "结束页",
                            modifier = Modifier.weight(1f)
                        )
                    }
                    LiuxiaOutlineButton(
                        text = "选择文档按页拆分",
                        icon = Icons.Rounded.ContentCut,
                        enabled = !isBusy,
                        onClick = { pdfSplitLauncher.launch(arrayOf("application/pdf")) },
                        modifier = Modifier.fillMaxWidth()
                    )
                }
            }
        }

        // On-Demand Offline Text Recognition + Dual-Layer Searchable PDF Export
        item {
            LiuxiaSectionCard(
                title = "离线文字识别与双层可检索文档",
                subtitle = if (installedOcrLangs.isNotEmpty()) "已安装 ${installedOcrLangs.joinToString("、")} 离线识别包，全程零流量本地识别"
                else "识别语言包不占用初始安装包，需要时按需下载",
                leadingIcon = Icons.Rounded.TextSnippet,
                iconTint = LiuxiaColors.Cyan
            ) {
                if (installedOcrLangs.size > 1) {
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        items(installedOcrLangs) { lang ->
                            LiuxiaChoicePill(
                                label = lang,
                                selected = activeOcrLang == lang,
                                onClick = { activeOcrLang = lang }
                            )
                        }
                    }
                }

                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    LiuxiaOutlineButton(
                        text = "获取语言包",
                        icon = Icons.Rounded.Download,
                        onClick = {
                            scope.launch {
                                statusText = "正在查询可用离线识别语言包..."
                                packManager.fetchAvailablePacks()
                                    .onSuccess {
                                        remotePacks = it
                                        statusText = if (it.isEmpty()) "服务端暂未上传识别语言包，可在管理后台「按需资源与预设」添加" else "已获取到 ${it.size} 个离线语言包"
                                    }
                                    .onFailure { statusText = it.message ?: "获取语言包失败" }
                            }
                        },
                        modifier = Modifier.weight(1f)
                    )
                    LiuxiaPrimaryButton(
                        text = "离线识别图片",
                        enabled = !isBusy,
                        onClick = {
                            if (installedOcrLangs.isEmpty()) {
                                val msg = "尚未下载离线识别语言包，请先点左侧「获取语言包」按需下载"
                                statusText = msg
                                Toast.makeText(context, msg, Toast.LENGTH_LONG).show()
                            } else {
                                ocrImageLauncher.launch("image/*")
                            }
                        },
                        modifier = Modifier.weight(1f)
                    )
                }

                downloadProgress?.let { p ->
                    LinearProgressIndicator(
                        progress = { p },
                        color = MaterialTheme.colorScheme.primary,
                        trackColor = MaterialTheme.colorScheme.surfaceVariant,
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(CircleShape)
                    )
                }

                remotePacks.forEach { pack ->
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = MaterialTheme.colorScheme.surfaceContainer
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 10.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(pack.name, fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodyMedium)
                                Text(
                                    "${pack.version} · ${SafeFileNames.formatBytes(pack.fileSize)}",
                                    style = MaterialTheme.typography.labelMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }
                            LiuxiaOutlineButton(
                                text = if (downloadProgress != null) "下载中" else "下载",
                                enabled = downloadProgress == null,
                                onClick = {
                                    scope.launch {
                                        val finished = AtomicBoolean(false)
                                        downloadProgress = 0.05f
                                        try {
                                            val langCode = inferOcrLangCode(pack.packKey)
                                            packManager.downloadAndVerifyPack(pack, langCode) { p ->
                                                scope.launch(Dispatchers.Main.immediate) {
                                                    if (!finished.get()) downloadProgress = p
                                                }
                                            }.onSuccess {
                                                val langs = withContext(Dispatchers.IO) { packManager.listInstalledLanguages() }
                                                installedOcrLangs = langs
                                                activeOcrLang = langCode
                                                statusText = "离线识别语言包（$langCode）下载并校验完成"
                                            }.onFailure { statusText = it.message ?: "下载失败" }
                                        } finally {
                                            finished.set(true)
                                            downloadProgress = null
                                        }
                                    }
                                }
                            )
                        }
                    }
                }

                ocrSession?.takeIf { it.text.isNotBlank() }?.let { session ->
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = MaterialTheme.colorScheme.surfaceContainer
                    ) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(14.dp),
                            verticalArrangement = Arrangement.spacedBy(10.dp)
                        ) {
                            Text(session.text, style = MaterialTheme.typography.bodyMedium)
                            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                LiuxiaOutlineButton(
                                    text = "复制文字",
                                    icon = Icons.Rounded.ContentCopy,
                                    onClick = {
                                        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                                        cm.setPrimaryClip(ClipData.newPlainText("流匣文字识别", session.text))
                                        statusText = "已复制识别文字到剪贴板"
                                    },
                                    modifier = Modifier.weight(1f)
                                )
                                if (!session.bitmap.isRecycled) {
                                    LiuxiaPrimaryButton(
                                        text = "导出双层文档",
                                        enabled = !isBusy,
                                        onClick = {
                                            scope.launch {
                                                isBusy = true
                                                statusText = "正在封装双层可搜索文档..."
                                                try {
                                                    val out = withContext(Dispatchers.IO) {
                                                        workDir.mkdirs()
                                                        val rawPdf = File(workDir, "ocr_base_${System.currentTimeMillis()}.pdf")
                                                        val dualPdf = File(workDir, "双层可检索_${System.currentTimeMillis()}.pdf")
                                                        try {
                                                            PdfEngine.imagesToPdf(listOf(session.bitmap), rawPdf)
                                                            PdfEngine.appendSearchableTextLayer(rawPdf, mapOf(0 to session.text), dualPdf)
                                                        } finally {
                                                            runCatching { rawPdf.delete() }
                                                        }
                                                    }
                                                    lastOutputFilePath = out.absolutePath
                                                    lastScanImagePath = null
                                                    savedLocalInfo = null
                                                    savedLocalUriStr = null
                                                    statusText = "双层可检索文档已生成：${out.name}（可点上方保存到本地）"
                                                    Toast.makeText(context, "双层文档已生成，请向上滑动到顶部结果卡片保存", Toast.LENGTH_LONG).show()
                                                } catch (ce: CancellationException) {
                                                    throw ce
                                                } catch (err: Throwable) {
                                                    statusText = "导出双层文档失败：${err.message}"
                                                } finally {
                                                    isBusy = false
                                                }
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

private fun decodeUriBitmap(context: Context, uri: Uri, maxSide: Int = 2200): Bitmap? {
    val orientation = runCatching {
        context.contentResolver.openInputStream(uri)?.use { input ->
            ExifInterface(input).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
        }
    }.getOrDefault(ExifInterface.ORIENTATION_NORMAL)

    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null

    var sample = 1
    while (bounds.outWidth / sample > maxSide || bounds.outHeight / sample > maxSide) {
        sample *= 2
    }
    val opts = BitmapFactory.Options().apply {
        inSampleSize = sample
        inPreferredConfig = Bitmap.Config.ARGB_8888
    }
    val decoded = context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, opts) }
        ?: return null
    val matrix = Matrix().apply {
        when (orientation) {
            ExifInterface.ORIENTATION_ROTATE_90 -> postRotate(90f)
            ExifInterface.ORIENTATION_ROTATE_180 -> postRotate(180f)
            ExifInterface.ORIENTATION_ROTATE_270 -> postRotate(270f)
            ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> postScale(-1f, 1f)
            ExifInterface.ORIENTATION_FLIP_VERTICAL -> postScale(1f, -1f)
            ExifInterface.ORIENTATION_TRANSPOSE -> { postRotate(90f); postScale(-1f, 1f) }
            ExifInterface.ORIENTATION_TRANSVERSE -> { postRotate(270f); postScale(-1f, 1f) }
            else -> return decoded
        }
    }
    return try {
        val rotated = Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, matrix, true)
        if (rotated !== decoded) decoded.recycle()
        rotated
    } catch (_: Throwable) {
        decoded
    }
}

private fun scaleBitmapDown(source: Bitmap, maxSide: Int): Bitmap? {
    val largest = maxOf(source.width, source.height)
    if (largest <= maxSide) return runCatching { source.copy(Bitmap.Config.ARGB_8888, false) }.getOrNull()
    val ratio = maxSide.toFloat() / largest.toFloat()
    return runCatching {
        val scaled = Bitmap.createScaledBitmap(
            source,
            (source.width * ratio).toInt().coerceAtLeast(1),
            (source.height * ratio).toInt().coerceAtLeast(1),
            true
        )
        if (scaled === source) source.copy(Bitmap.Config.ARGB_8888, false) else scaled
    }.getOrNull()
}

private fun openSavedUri(context: Context, uri: Uri, mime: String): Boolean = runCatching {
    val intent = Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(uri, mime)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    context.startActivity(Intent.createChooser(intent, "选择应用打开"))
    true
}.getOrDefault(false)

private fun shareOutputFile(context: Context, file: File): Boolean = runCatching {
    val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
    val mime = LocalMediaSaver.inferMimeType(file.name)
    val intent = Intent(Intent.ACTION_SEND).apply {
        type = mime
        putExtra(Intent.EXTRA_STREAM, uri)
        clipData = ClipData.newRawUri(file.name, uri)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    val chooser = Intent.createChooser(intent, "分享处理结果")
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    context.startActivity(chooser)
    true
}.getOrDefault(false)
