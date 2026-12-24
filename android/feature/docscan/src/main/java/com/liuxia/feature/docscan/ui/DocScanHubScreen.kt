package com.liuxia.feature.docscan.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Rect
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AutoFixHigh
import androidx.compose.material.icons.rounded.CameraAlt
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.ContentCut
import androidx.compose.material.icons.rounded.Description
import androidx.compose.material.icons.rounded.DocumentScanner
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.Draw
import androidx.compose.material.icons.rounded.PhotoLibrary
import androidx.compose.material.icons.rounded.Send
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material.icons.rounded.Shield
import androidx.compose.material.icons.rounded.TextSnippet
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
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
import androidx.core.content.FileProvider
import com.liuxia.core.common.SafeFileNames
import com.liuxia.core.network.LiuxiaApiClient
import com.liuxia.core.network.ResourcePackDto
import com.liuxia.core.ui.LiuxiaChoicePill
import com.liuxia.core.ui.LiuxiaColors
import com.liuxia.core.ui.LiuxiaObsidianHeroCard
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
    var watermarkText by remember { mutableStateOf("仅供办理业务使用，他用无效") }
    var targetKbInput by remember { mutableStateOf("500") }
    var pdfPassword by remember { mutableStateOf("") }
    var splitStartPage by remember { mutableStateOf("1") }
    var splitEndPage by remember { mutableStateOf("1") }

    var statusText by remember { mutableStateOf("所有文档扫描、图像脱敏与文字识别均在手机本地离线完成") }
    var lastOutputFile by remember { mutableStateOf<File?>(null) }
    var previewBitmap by remember { mutableStateOf<Bitmap?>(null) }
    var lastOcrSourceBitmap by remember { mutableStateOf<Bitmap?>(null) }
    var ocrResult by remember { mutableStateOf("") }
    var remotePacks by remember { mutableStateOf<List<ResourcePackDto>>(emptyList()) }
    var downloadProgress by remember { mutableStateOf<Float?>(null) }

    var pendingCameraPhotoFile by remember { mutableStateOf<File?>(null) }
    var sigStrokes by remember { mutableStateOf<List<List<Offset>>>(emptyList()) }
    var sigCanvasSize by remember { mutableStateOf(IntSize(600, 240)) }

    fun processDocumentScanUri(uri: Uri) {
        scope.launch {
            statusText = "正在自动寻边、透视拉正与光照增强..."
            val result = withContext(Dispatchers.IO) {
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
                pdfOut to outBmp
            }
            if (result != null) {
                lastOutputFile = result.first
                previewBitmap = result.second
                lastOcrSourceBitmap = result.second
                statusText = "文档扫描拉正完成：${result.first.name}（${SafeFileNames.formatBytes(result.first.length())}）"
            } else {
                statusText = "读取图片失败，请重新选择或拍摄"
            }
        }
    }

    val takePictureLauncher = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { success ->
        val file = pendingCameraPhotoFile
        pendingCameraPhotoFile = null
        if (success && file != null && file.exists()) {
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
            processDocumentScanUri(uri)
        }
    }

    val scanImageLauncher = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        uri?.let(::processDocumentScanUri)
    }

    val privacyImageLauncher = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        uri ?: return@rememberLauncherForActivityResult
        scope.launch {
            statusText = "正在添加防盗水印、隐私打码并清除拍摄定位信息..."
            val res = withContext(Dispatchers.IO) {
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
                outFile to watermarked
            }
            if (res != null) {
                lastOutputFile = res.first
                previewBitmap = res.second
                statusText = "脱敏完成（已清除拍摄与位置信息）：${res.first.name}（${SafeFileNames.formatBytes(res.first.length())}）"
            }
        }
    }

    val pdfMergeLauncher = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (uris.isEmpty()) return@rememberLauncherForActivityResult
        scope.launch {
            statusText = "正在合并处理 ${uris.size} 份文档..."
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
            }.onSuccess { out ->
                if (out != null) {
                    lastOutputFile = out
                    previewBitmap = null
                    statusText = "文档合并处理完成：${out.name}（${SafeFileNames.formatBytes(out.length())}）"
                }
            }.onFailure { err ->
                statusText = "文档处理失败：${err.message}"
            }
        }
    }

    val pdfSplitLauncher = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        uri ?: return@rememberLauncherForActivityResult
        scope.launch {
            val sPage = splitStartPage.toIntOrNull()?.coerceAtLeast(1) ?: 1
            val ePage = splitEndPage.toIntOrNull()?.coerceAtLeast(sPage) ?: sPage
            statusText = "正在提取第 $sPage 至 $ePage 页..."
            runCatching {
                withContext(Dispatchers.IO) {
                    val tempSrc = File(workDir, "split_src_${System.currentTimeMillis()}.pdf")
                    try {
                        context.contentResolver.openInputStream(uri)?.use { input ->
                            tempSrc.outputStream().use { input.copyTo(it) }
                        } ?: error("无法读取文档")
                        val out = File(workDir, "拆分第${sPage}-${ePage}页_${System.currentTimeMillis()}.pdf")
                        PdfEngine.splitPdf(tempSrc, sPage, ePage, out)
                    } finally {
                        runCatching { tempSrc.delete() }
                    }
                }
            }.onSuccess { out ->
                lastOutputFile = out
                previewBitmap = null
                statusText = "按页拆分完成：${out.name}（${SafeFileNames.formatBytes(out.length())}）"
            }.onFailure { err ->
                statusText = "拆分失败：${err.message}"
            }
        }
    }

    val ocrImageLauncher = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        uri ?: return@rememberLauncherForActivityResult
        scope.launch {
            statusText = "正在离线提取图片文字..."
            val bmp = withContext(Dispatchers.IO) { decodeUriBitmap(context, uri) }
            if (bmp == null) {
                statusText = "无法读取选中图片"
                return@launch
            }
            lastOcrSourceBitmap = bmp
            ocrEngine.recognizeText(bmp, "chi_sim").onSuccess { text ->
                ocrResult = text
                statusText = "离线识别完成，共提取 ${text.length} 个字符"
            }.onFailure { err ->
                statusText = err.message ?: "识别失败，请先下载离线语言包"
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
            Surface(
                shape = RoundedCornerShape(16.dp),
                color = MaterialTheme.colorScheme.secondaryContainer
            ) {
                Text(
                    text = statusText,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSecondaryContainer,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 14.dp, vertical = 11.dp)
                )
            }
        }

        // Obsidian Hero — Smart Document Scanner (Camera + Gallery)
        item {
            LiuxiaObsidianHeroCard {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(
                            text = "智能文档扫描",
                            color = Color(0xFFFAF8F5),
                            style = MaterialTheme.typography.titleLarge
                        )
                        Text(
                            text = "自动寻边、透视拉正、去除阴影并生成高清文档",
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
                            onClick = { activeMode = mode }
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

                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    LiuxiaPrimaryButton(
                        text = "拍照扫描",
                        icon = Icons.Rounded.CameraAlt,
                        onDarkSurface = true,
                        onClick = {
                            runCatching {
                                val photo = File(workDir, "cam_scan_${System.currentTimeMillis()}.jpg")
                                pendingCameraPhotoFile = photo
                                val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", photo)
                                takePictureLauncher.launch(uri)
                            }.onFailure { err ->
                                statusText = "无法打开相机：${err.message}"
                            }
                        },
                        modifier = Modifier.weight(1f)
                    )
                    LiuxiaOutlineButton(
                        text = "相册选图",
                        icon = Icons.Rounded.PhotoLibrary,
                        onDarkSurface = true,
                        onClick = { scanImageLauncher.launch("image/*") },
                        modifier = Modifier.weight(1f)
                    )
                }
            }
        }

        // Latest Output Result with Visual Preview + Send to PC + Share
        lastOutputFile?.let { file ->
            item {
                LiuxiaSectionCard(
                    title = "处理结果已就绪",
                    subtitle = "${file.name} · ${SafeFileNames.formatBytes(file.length())}",
                    leadingIcon = Icons.Rounded.DocumentScanner
                ) {
                    previewBitmap?.let { bmp ->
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

                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        LiuxiaPrimaryButton(
                            text = "传给电脑",
                            icon = Icons.Rounded.Send,
                            onClick = {
                                val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
                                onSendToComputer(listOf(uri))
                            },
                            modifier = Modifier.weight(1f)
                        )
                        LiuxiaOutlineButton(
                            text = "系统分享",
                            icon = Icons.Rounded.Share,
                            onClick = { shareOutputFile(context, file) },
                            modifier = Modifier.weight(1f)
                        )
                    }
                }
            }
        }

        // Image Privacy, Watermark & Target-Size Compression
        item {
            LiuxiaSectionCard(
                title = "证件防盗水印与隐私脱敏",
                subtitle = "局部打码、平铺水印、自动抹除拍摄与位置信息并按目标大小压图",
                leadingIcon = Icons.Rounded.Shield
            ) {
                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(RedactionZonePreset.entries) { preset ->
                        LiuxiaChoicePill(
                            label = preset.label,
                            selected = redactionPreset == preset,
                            onClick = { redactionPreset = preset }
                        )
                    }
                }
                LiuxiaTextField(
                    value = watermarkText,
                    onValueChange = { watermarkText = it },
                    placeholder = "输入证件防盗平铺水印文案"
                )
                LiuxiaTextField(
                    value = targetKbInput,
                    onValueChange = { targetKbInput = it.filter(Char::isDigit).take(5) },
                    placeholder = "目标图片大小上限（单位 KB，如 500）"
                )
                LiuxiaPrimaryButton(
                    text = "选择图片执行脱敏与水印",
                    icon = Icons.Rounded.AutoFixHigh,
                    onClick = { privacyImageLauncher.launch("image/*") },
                    modifier = Modifier.fillMaxWidth()
                )
            }
        }

        // PDF Merge, Hand Signature, Encryption & Page Split
        item {
            LiuxiaSectionCard(
                title = "文档合并、签章、加密与拆分",
                subtitle = "支持手写透明签名叠加、多份合并、口令加密及按页码提取",
                leadingIcon = Icons.Rounded.Draw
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
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    LiuxiaOutlineButton(text = "清空签名", onClick = { sigStrokes = emptyList() })
                    LiuxiaTextField(
                        value = pdfPassword,
                        onValueChange = { pdfPassword = it },
                        placeholder = "可选：文档加密口令",
                        modifier = Modifier.weight(1f)
                    )
                }

                LiuxiaPrimaryButton(
                    text = "选择文档执行合并 / 签章 / 加密",
                    icon = Icons.Rounded.Description,
                    onClick = { pdfMergeLauncher.launch(arrayOf("application/pdf")) },
                    modifier = Modifier.fillMaxWidth()
                )

                // Dedicated Page-Range Split row
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    LiuxiaTextField(
                        value = splitStartPage,
                        onValueChange = { splitStartPage = it.filter(Char::isDigit).take(4) },
                        placeholder = "起始页",
                        modifier = Modifier.weight(0.75f)
                    )
                    Text("至", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    LiuxiaTextField(
                        value = splitEndPage,
                        onValueChange = { splitEndPage = it.filter(Char::isDigit).take(4) },
                        placeholder = "结束页",
                        modifier = Modifier.weight(0.75f)
                    )
                    LiuxiaOutlineButton(
                        text = "选文档拆分",
                        icon = Icons.Rounded.ContentCut,
                        onClick = { pdfSplitLauncher.launch(arrayOf("application/pdf")) },
                        modifier = Modifier.weight(1.3f)
                    )
                }
            }
        }

        // On-Demand Offline Text Recognition + Dual-Layer Searchable PDF Export
        item {
            LiuxiaSectionCard(
                title = "离线文字识别与双层可检索文档",
                subtitle = if (packManager.isLanguageInstalled("chi_sim")) "中文离线识别包已就绪，全程零流量本地识别"
                else "识别语言包不占用初始安装包，需要时按需下载",
                leadingIcon = Icons.Rounded.TextSnippet
            ) {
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
                                        statusText = if (it.isEmpty()) "服务端暂未上传识别语言包，可在管理后台添加" else "已获取到 ${it.size} 个离线语言包"
                                    }
                                    .onFailure { statusText = it.message ?: "获取语言包失败" }
                            }
                        },
                        modifier = Modifier.weight(1f)
                    )
                    LiuxiaPrimaryButton(
                        text = "离线识别图片",
                        onClick = { ocrImageLauncher.launch("image/*") },
                        modifier = Modifier.weight(1f)
                    )
                }

                downloadProgress?.let { p ->
                    LinearProgressIndicator(
                        progress = { p },
                        color = LiuxiaColors.Sage,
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
                                text = "下载",
                                onClick = {
                                    scope.launch {
                                        downloadProgress = 0.05f
                                        val langCode = inferOcrLangCode(pack.packKey)
                                        packManager.downloadAndVerifyPack(pack, langCode) { downloadProgress = it }
                                            .onSuccess { statusText = "离线识别语言包下载并校验完成" }
                                            .onFailure { statusText = it.message ?: "下载失败" }
                                        downloadProgress = null
                                    }
                                }
                            )
                        }
                    }
                }

                if (ocrResult.isNotBlank()) {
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
                            Text(ocrResult, style = MaterialTheme.typography.bodyMedium)
                            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                LiuxiaOutlineButton(
                                    text = "复制文字",
                                    icon = Icons.Rounded.ContentCopy,
                                    onClick = {
                                        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                                        cm.setPrimaryClip(ClipData.newPlainText("流匣文字识别", ocrResult))
                                        statusText = "已复制识别文字到剪贴板"
                                    },
                                    modifier = Modifier.weight(1f)
                                )
                                lastOcrSourceBitmap?.let { srcBmp ->
                                    LiuxiaPrimaryButton(
                                        text = "导出双层文档",
                                        onClick = {
                                            scope.launch {
                                                statusText = "正在封装双层可搜索文档..."
                                                val out = withContext(Dispatchers.IO) {
                                                    val rawPdf = File(workDir, "ocr_base_${System.currentTimeMillis()}.pdf")
                                                    val dualPdf = File(workDir, "双层可检索_${System.currentTimeMillis()}.pdf")
                                                    try {
                                                        PdfEngine.imagesToPdf(listOf(srcBmp), rawPdf)
                                                        PdfEngine.appendSearchableTextLayer(rawPdf, mapOf(0 to ocrResult), dualPdf)
                                                    } finally {
                                                        runCatching { rawPdf.delete() }
                                                    }
                                                }
                                                lastOutputFile = out
                                                statusText = "双层可检索文档已生成：${out.name}"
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
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
    var sample = 1
    while (bounds.outWidth / sample > maxSide || bounds.outHeight / sample > maxSide) {
        sample *= 2
    }
    val opts = BitmapFactory.Options().apply { inSampleSize = sample }
    return context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, opts) }
}

private fun shareOutputFile(context: Context, file: File) {
    runCatching {
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
        val mime = when (file.extension.lowercase()) {
            "pdf" -> "application/pdf"
            "jpg", "jpeg" -> "image/jpeg"
            "png" -> "image/png"
            else -> "*/*"
        }
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = mime
            putExtra(Intent.EXTRA_STREAM, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        context.startActivity(Intent.createChooser(intent, "分享处理结果"))
    }
}
