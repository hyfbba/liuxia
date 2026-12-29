package com.liuxia.feature.vault.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Send
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.EnhancedEncryption
import androidx.compose.material.icons.rounded.Fingerprint
import androidx.compose.material.icons.rounded.FolderZip
import androidx.compose.material.icons.rounded.LockOpen
import androidx.compose.material.icons.rounded.PhotoLibrary
import androidx.compose.material.icons.rounded.QrCode2
import androidx.compose.material.icons.rounded.QrCodeScanner
import androidx.compose.material.icons.rounded.SaveAlt
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import com.liuxia.core.common.LocalMediaSaver
import com.liuxia.core.common.SafeFileNames
import com.liuxia.core.common.StreamingHash
import com.liuxia.core.ui.LiuxiaChoicePill
import com.liuxia.core.ui.LiuxiaColors
import com.liuxia.core.ui.LiuxiaFeedbackBanner
import com.liuxia.core.ui.LiuxiaHeroCard
import com.liuxia.core.ui.LiuxiaHeroTone
import com.liuxia.core.ui.LiuxiaOutlineButton
import com.liuxia.core.ui.LiuxiaPageHeader
import com.liuxia.core.ui.LiuxiaPrimaryButton
import com.liuxia.core.ui.LiuxiaSectionCard
import com.liuxia.core.ui.LiuxiaStatusPill
import com.liuxia.core.ui.LiuxiaTextField
import com.liuxia.feature.vault.LxVaultCrypto
import com.liuxia.feature.vault.LxVaultMeta
import com.liuxia.feature.vault.QrToolEngine
import com.liuxia.feature.vault.SafeZipManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

@Composable
fun VaultAndToolsScreen(
    workDir: File,
    onSendToComputer: (List<Uri>) -> Unit,
    onOpenLiveQrScanner: () -> Unit,
    onTransferQrScanned: (String) -> Unit,
    contentPadding: PaddingValues,
    cacheRevision: Int = 0,
    modifier: Modifier = Modifier,
    externalScannedQrText: String? = null,
    onConsumeExternalScannedQr: () -> Unit = {},
    incomingEncryptUri: Uri? = null,
    onConsumeIncomingEncryptUri: () -> Unit = {}
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    var vaultPassword by remember { mutableStateOf("") }
    var vaultPasswordConfirm by remember { mutableStateOf("") }
    var showVaultPassword by remember { mutableStateOf(false) }
    var pendingEncryptUriStr by rememberSaveable { mutableStateOf<String?>(null) }
    val pendingEncryptUri = remember(pendingEncryptUriStr) { pendingEncryptUriStr?.let(Uri::parse) }
    var isBusy by remember { mutableStateOf(false) }
    var isSavingLocal by remember { mutableStateOf(false) }
    var savedLocalInfo by rememberSaveable { mutableStateOf<String?>(null) }
    var statusText by rememberSaveable { mutableStateOf("端到端离线加密封包与网页互传工作台完全互通") }
    var lastOutputPath by rememberSaveable { mutableStateOf<String?>(null) }
    val lastOutput = remember(lastOutputPath) { lastOutputPath?.let(::File) }
    var batchOutputs by remember { mutableStateOf<List<File>>(emptyList()) }
    var shaDigest by rememberSaveable { mutableStateOf("") }
    var md5Digest by rememberSaveable { mutableStateOf("") }
    var expectedHashInput by rememberSaveable { mutableStateOf("") }
    var qrModeWifi by rememberSaveable { mutableStateOf(false) }
    var wifiSsid by rememberSaveable { mutableStateOf("") }
    var wifiPassword by remember { mutableStateOf("") }
    var qrInput by rememberSaveable { mutableStateOf("") }
    var qrPreview by remember { mutableStateOf<Bitmap?>(null) }

    LaunchedEffect(cacheRevision) {
        if (lastOutput?.exists() != true) {
            lastOutputPath = null
        }
        batchOutputs = batchOutputs.filter { it.exists() }
    }

    LaunchedEffect(externalScannedQrText) {
        val incoming = externalScannedQrText ?: return@LaunchedEffect
        qrModeWifi = false
        qrInput = incoming
        statusText = "相机已识别二维码内容，可一键复制"
        Toast.makeText(context, "已识别二维码内容：${incoming.take(40)}", Toast.LENGTH_LONG).show()
        onConsumeExternalScannedQr()
    }

    LaunchedEffect(incomingEncryptUri) {
        val uri = incomingEncryptUri ?: return@LaunchedEffect
        pendingEncryptUriStr = uri.toString()
        onConsumeIncomingEncryptUri()
        statusText = "已从系统分享载入待加密文件，请输入并确认保护口令后点「加密已选文件」"
    }

    fun runEncryptUri(uri: Uri) {
        if (isBusy) return
        val passwordSnapshot = vaultPassword
        val confirmSnapshot = vaultPasswordConfirm
        if (passwordSnapshot.isBlank()) {
            statusText = "请先输入加密保护口令"
            return
        }
        if (confirmSnapshot.isNotBlank() && passwordSnapshot != confirmSnapshot) {
            statusText = "两次输入的加密口令不一致，请检查后再加密"
            return
        }
        scope.launch {
            isBusy = true
            statusText = "正在流式加密封包..."
            try {
                runCatching {
                    withContext(Dispatchers.IO) {
                        workDir.mkdirs()
                        val (name, rawSize) = queryNameAndSize(context, uri)
                        val tempOut = File(workDir, "enc_${System.currentTimeMillis()}.tmp")
                        var stagedSrc: File? = null
                        try {
                            // Stage providers reporting size <= 0 so exact originalSize is recorded (prevents LxVaultCrypto abort!)
                            val resolvedSize = if (rawSize > 0L) {
                                rawSize
                            } else {
                                val stage = File(workDir, "enc_src_${System.currentTimeMillis()}.tmp")
                                stagedSrc = stage
                                context.contentResolver.openInputStream(uri)?.use { input ->
                                    stage.outputStream().buffered().use { out -> input.copyTo(out, 64 * 1024) }
                                } ?: error("无法读取选中文件")
                                stage.length()
                            }
                            val inputStream = stagedSrc?.inputStream()?.buffered()
                                ?: context.contentResolver.openInputStream(uri)
                                ?: error("无法读取选中文件")
                            inputStream.use { input ->
                                tempOut.outputStream().buffered().use { output ->
                                    LxVaultCrypto.encrypt(
                                        input = input,
                                        output = output,
                                        meta = LxVaultMeta(name, context.contentResolver.getType(uri) ?: "application/octet-stream", resolvedSize),
                                        password = passwordSnapshot
                                    )
                                }
                            }
                            val existing = workDir.listFiles()?.map { it.name }?.toSet().orEmpty()
                            val uniqueName = SafeFileNames.resolveUnique("${SafeFileNames.sanitize(name)}.lxvault", existing)
                            val dest = File(workDir, uniqueName)
                            if (!tempOut.renameTo(dest)) {
                                tempOut.copyTo(dest, overwrite = true)
                                tempOut.delete()
                            }
                            dest
                        } catch (t: Throwable) {
                            tempOut.delete()
                            throw t
                        } finally {
                            stagedSrc?.let { runCatching { it.delete() } }
                        }
                    }
                }.onSuccess { out ->
                    pendingEncryptUriStr = null
                    batchOutputs = emptyList()
                    savedLocalInfo = null
                    lastOutputPath = out.absolutePath
                    statusText = "已生成流匣加密包：${out.name}（${SafeFileNames.formatBytes(out.length())}）"
                    Toast.makeText(context, "加密完成：${out.name}", Toast.LENGTH_SHORT).show()
                }.onFailure { err ->
                    val msg = "加密失败：${err.message ?: "请重试"}"
                    statusText = msg
                    Toast.makeText(context, msg, Toast.LENGTH_LONG).show()
                }
            } finally {
                isBusy = false
            }
        }
    }

    val encryptPicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        uri ?: return@rememberLauncherForActivityResult
        runEncryptUri(uri)
    }

    val decryptPicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        uri ?: return@rememberLauncherForActivityResult
        if (isBusy) return@rememberLauncherForActivityResult
        val passwordSnapshot = vaultPassword
        if (passwordSnapshot.isBlank()) {
            statusText = "请先输入解密口令"
            return@rememberLauncherForActivityResult
        }
        scope.launch {
            isBusy = true
            statusText = "正在核验完整性并流式解密..."
            try {
                runCatching {
                    withContext(Dispatchers.IO) {
                        workDir.mkdirs()
                        val tempOut = File(workDir, "decrypt_${System.currentTimeMillis()}.tmp")
                        try {
                            val meta = context.contentResolver.openInputStream(uri)?.use { input ->
                                tempOut.outputStream().buffered().use { output ->
                                    LxVaultCrypto.decrypt(input, output, passwordSnapshot)
                                }
                            } ?: error("无法读取加密文件")
                            val existing = workDir.listFiles()?.map { it.name }?.toSet().orEmpty()
                            val safeName = SafeFileNames.resolveUnique(meta.fileName, existing)
                            val finalOut = File(workDir, safeName)
                            if (!tempOut.renameTo(finalOut)) {
                                tempOut.copyTo(finalOut, overwrite = true)
                                tempOut.delete()
                            }
                            finalOut
                        } catch (t: Throwable) {
                            tempOut.delete()
                            throw t
                        }
                    }
                }.onSuccess { file ->
                    batchOutputs = emptyList()
                    savedLocalInfo = null
                    lastOutputPath = file.absolutePath
                    statusText = "解密成功并校验通过：${file.name}"
                    Toast.makeText(context, "解密成功：${file.name}", Toast.LENGTH_SHORT).show()
                }.onFailure { err ->
                    val msg = "解密失败（已自动清理残片）：${err.message ?: "口令错误或文件已损坏"}"
                    statusText = msg
                    Toast.makeText(context, msg, Toast.LENGTH_LONG).show()
                }
            } finally {
                isBusy = false
            }
        }
    }

    val unzipPicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        uri ?: return@rememberLauncherForActivityResult
        if (isBusy) return@rememberLauncherForActivityResult
        scope.launch {
            isBusy = true
            statusText = "正在安全解压压缩包（内置恶意路径与炸弹拦截）..."
            try {
                runCatching {
                    withContext(Dispatchers.IO) {
                        workDir.mkdirs()
                        val tmpZip = File(workDir, "src_${System.currentTimeMillis()}.zip")
                        try {
                            context.contentResolver.openInputStream(uri)?.use { input ->
                                tmpZip.outputStream().buffered().use { output -> input.copyTo(output, 64 * 1024) }
                            } ?: error("无法读取压缩包")
                            val outDir = File(workDir, "unzip_${System.currentTimeMillis()}")
                            SafeZipManager.unzipFileSafely(tmpZip, outDir)
                        } finally {
                            runCatching { tmpZip.delete() }
                        }
                    }
                }.onSuccess { files ->
                    batchOutputs = files
                    savedLocalInfo = null
                    lastOutputPath = files.firstOrNull()?.absolutePath
                    statusText = "安全解压完成，共释放 ${files.size} 个文件"
                    Toast.makeText(context, "安全解压完成（${files.size} 个文件），请向上滑动到结果卡片保存", Toast.LENGTH_LONG).show()
                }.onFailure { err ->
                    val msg = "安全拦截：${err.message ?: "压缩包格式不受支持"}"
                    statusText = msg
                    Toast.makeText(context, msg, Toast.LENGTH_LONG).show()
                }
            } finally {
                isBusy = false
            }
        }
    }

    val zipPicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (uris.isEmpty() || isBusy) return@rememberLauncherForActivityResult
        scope.launch {
            isBusy = true
            statusText = "正在安全打包 ${uris.size} 个文件..."
            try {
                runCatching {
                    withContext(Dispatchers.IO) {
                        workDir.mkdirs()
                        val stagingDir = File(workDir, "zip_stage_${System.currentTimeMillis()}").apply { mkdirs() }
                        try {
                            val usedNames = mutableSetOf<String>()
                            val temps = uris.mapNotNull { u ->
                                val (name, _) = queryNameAndSize(context, u)
                                val unique = SafeFileNames.resolveUnique(name, usedNames)
                                usedNames.add(unique)
                                val f = File(stagingDir, unique)
                                context.contentResolver.openInputStream(u)?.use { i ->
                                    f.outputStream().buffered().use { i.copyTo(it, 64 * 1024) }
                                } ?: return@mapNotNull null
                                f
                            }
                            val out = File(workDir, "流匣打包_${System.currentTimeMillis()}.zip")
                            SafeZipManager.zipFiles(temps, out)
                        } finally {
                            runCatching { stagingDir.deleteRecursively() }
                        }
                    }
                }.onSuccess { zipOut ->
                    batchOutputs = emptyList()
                    savedLocalInfo = null
                    lastOutputPath = zipOut.absolutePath
                    statusText = "压缩打包完成：${zipOut.name}（${SafeFileNames.formatBytes(zipOut.length())}）"
                    Toast.makeText(context, "打包完成：${zipOut.name}，请向上滑动到结果卡片保存", Toast.LENGTH_LONG).show()
                }.onFailure { err ->
                    val msg = "打包失败：${err.message ?: "无法读取所选文件"}"
                    statusText = msg
                    Toast.makeText(context, msg, Toast.LENGTH_LONG).show()
                }
            } finally {
                isBusy = false
            }
        }
    }

    val hashPicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        uri ?: return@rememberLauncherForActivityResult
        if (isBusy) return@rememberLauncherForActivityResult
        scope.launch {
            isBusy = true
            statusText = "正在流式计算大文件校验指纹..."
            try {
                runCatching {
                    withContext(Dispatchers.IO) {
                        val shaMd = java.security.MessageDigest.getInstance("SHA-256")
                        val md5Md = java.security.MessageDigest.getInstance("MD5")
                        context.contentResolver.openInputStream(uri)?.use { input ->
                            val buf = ByteArray(128 * 1024)
                            while (true) {
                                ensureActive()
                                val n = input.read(buf)
                                if (n < 0) break
                                if (n > 0) {
                                    shaMd.update(buf, 0, n)
                                    md5Md.update(buf, 0, n)
                                }
                            }
                        } ?: error("无法读取选中文件")
                        val shaHex = shaMd.digest().joinToString("") { "%02x".format(it) }
                        val md5Hex = md5Md.digest().joinToString("") { "%02x".format(it) }
                        shaHex to md5Hex
                    }
                }.onSuccess { (sha, md5) ->
                    shaDigest = sha
                    md5Digest = md5
                    statusText = "文件指纹计算完成，可一键复制核对"
                }.onFailure { err ->
                    statusText = "计算指纹失败：${err.message ?: "无法读取文件"}"
                }
            } finally {
                isBusy = false
            }
        }
    }

    val qrDecodePicker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        uri ?: return@rememberLauncherForActivityResult
        scope.launch {
            val result = runCatching {
                withContext(Dispatchers.IO) {
                    val bmp = decodeSampledBitmap(context, uri, maxSide = 1600) ?: return@withContext null
                    try {
                        QrToolEngine.decodeFromBitmap(bmp).getOrNull()
                    } finally {
                        bmp.recycle()
                    }
                }
            }
            val text = result.getOrNull()
            if (text != null) {
                val trimmed = text.trim()
                if ((trimmed.startsWith("{") && trimmed.contains("\"code\"")) ||
                    trimmed.startsWith("liuxia://lan2", ignoreCase = true)
                ) {
                    onTransferQrScanned(trimmed)
                } else {
                    qrInput = text
                    statusText = "已从图片识别出二维码内容"
                }
            } else {
                statusText = result.exceptionOrNull()?.message?.let { "读取图片失败：$it" } ?: "未在选中图片中识别到有效二维码"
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
        item {
            LiuxiaPageHeader(
                title = "安全工具箱",
                subtitle = "本地离线加解密、安全压缩解压、指纹校验与二维码"
            )
        }

        item {
            LiuxiaFeedbackBanner(text = statusText)
        }

        // Luminous Violet Hero — End-to-End Streaming Encrypted Vault
        item {
            LiuxiaHeroCard(tone = LiuxiaHeroTone.VIOLET) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                        Text("流匣端到端加密箱", color = Color(0xFFFAF8F5), style = MaterialTheme.typography.titleLarge)
                        Text(
                            "大文件分块流式加密不占内存，网页端直接离线解密",
                            color = Color(0xFFFAF8F5).copy(alpha = 0.68f),
                            style = MaterialTheme.typography.bodyMedium
                        )
                    }
                    LiuxiaStatusPill(
                        text = "零上传",
                        containerColor = Color.White.copy(alpha = 0.12f),
                        contentColor = LiuxiaColors.SageLight
                    )
                }

                LiuxiaTextField(
                    value = vaultPassword,
                    onValueChange = { vaultPassword = it },
                    placeholder = "输入加密或解密保护口令",
                    onDarkSurface = true,
                    visualTransformation = if (showVaultPassword) VisualTransformation.None else PasswordVisualTransformation(),
                    trailingIcon = {
                        IconButton(onClick = { showVaultPassword = !showVaultPassword }) {
                            Icon(
                                imageVector = if (showVaultPassword) Icons.Rounded.VisibilityOff else Icons.Rounded.Visibility,
                                contentDescription = if (showVaultPassword) "隐藏口令" else "显示口令",
                                tint = Color(0xFFFAF8F5).copy(alpha = 0.72f)
                            )
                        }
                    }
                )

                LiuxiaTextField(
                    value = vaultPasswordConfirm,
                    onValueChange = { vaultPasswordConfirm = it },
                    placeholder = "加密时建议再次确认口令（防手误锁死，解密可留空）",
                    onDarkSurface = true,
                    visualTransformation = if (showVaultPassword) VisualTransformation.None else PasswordVisualTransformation()
                )

                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    LiuxiaPrimaryButton(
                        text = if (isBusy) "处理中..." else if (pendingEncryptUri != null) "加密分享文件" else "加密文件",
                        icon = Icons.Rounded.EnhancedEncryption,
                        enabled = !isBusy,
                        onDarkSurface = true,
                        onClick = {
                            if (vaultPassword.isBlank()) {
                                statusText = "请先在上方输入加密保护口令"
                                return@LiuxiaPrimaryButton
                            }
                            if (vaultPasswordConfirm.isNotBlank() && vaultPassword != vaultPasswordConfirm) {
                                statusText = "两次输入的口令不一致，请先核对"
                                return@LiuxiaPrimaryButton
                            }
                            val queued = pendingEncryptUri
                            if (queued != null) {
                                runEncryptUri(queued)
                            } else {
                                encryptPicker.launch(arrayOf("*/*"))
                            }
                        },
                        modifier = Modifier.weight(1f)
                    )
                    LiuxiaOutlineButton(
                        text = "解密加密包",
                        icon = Icons.Rounded.LockOpen,
                        enabled = !isBusy,
                        onDarkSurface = true,
                        onClick = {
                            if (vaultPassword.isBlank()) {
                                statusText = "请先在上方输入解密保护口令"
                                return@LiuxiaOutlineButton
                            }
                            decryptPicker.launch(arrayOf("*/*"))
                        },
                        modifier = Modifier.weight(1f)
                    )
                }
            }
        }

        // Latest Output Card (Save Locally without transfer + Send to PC + Share)
        lastOutput?.takeIf { it.exists() }?.let { out ->
            item {
                val multiFiles = batchOutputs.filter { it.exists() }
                LiuxiaSectionCard(
                    title = if (multiFiles.size > 1) "安全解压已就绪（共 ${multiFiles.size} 个文件）" else "处理结果已就绪",
                    subtitle = if (multiFiles.size > 1) {
                        "首文件：${out.name} 等 ${multiFiles.size} 项"
                    } else {
                        "${out.name} · ${SafeFileNames.formatBytes(out.length())}"
                    }
                ) {
                    savedLocalInfo?.let { savedPath ->
                        Surface(
                            shape = RoundedCornerShape(12.dp),
                            color = MaterialTheme.colorScheme.secondaryContainer
                        ) {
                            Text(
                                text = "已永久保存：$savedPath",
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSecondaryContainer,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 12.dp, vertical = 8.dp)
                            )
                        }
                    }
                    LiuxiaPrimaryButton(
                        text = if (isSavingLocal) "正在保存到本地..." else if (multiFiles.size > 1) "不传输，保存全部 ${multiFiles.size} 个文件到本地" else "不传输，直接保存到本地目录",
                        icon = Icons.Rounded.SaveAlt,
                        enabled = !isSavingLocal,
                        onClick = {
                            isSavingLocal = true
                            scope.launch {
                                try {
                                    val targets = (if (multiFiles.size > 1) multiFiles else listOf(out)).filter { it.exists() }
                                    if (targets.isEmpty()) {
                                        lastOutputPath = null
                                        statusText = "临时结果文件已被清理，请重新生成"
                                        Toast.makeText(context, "临时结果文件已被清理，请重新生成", Toast.LENGTH_SHORT).show()
                                        return@launch
                                    }
                                    var okCount = 0
                                    var lastPath = ""
                                    var lastErr: String? = null
                                    withContext(Dispatchers.IO) {
                                        targets.forEach { file ->
                                            LocalMediaSaver.saveToPublicStorage(context, file)
                                                .onSuccess { saved ->
                                                    okCount++
                                                    lastPath = saved.displayPath
                                                }
                                                .onFailure { err -> lastErr = err.message }
                                        }
                                    }
                                    val msg = if (okCount == targets.size) {
                                        if (okCount > 1) "已按文件类型保存全部 $okCount 个文件到系统相册/下载流匣目录" else "已永久保存到本地：$lastPath"
                                    } else {
                                        "已保存 $okCount/${targets.size} 个文件（${lastErr ?: "部分写入失败"}）"
                                    }
                                    if (okCount > 0) savedLocalInfo = if (okCount > 1) "共 $okCount 个文件（相册/下载流匣目录）" else lastPath
                                    statusText = msg
                                    Toast.makeText(context, msg, Toast.LENGTH_LONG).show()
                                } finally {
                                    isSavingLocal = false
                                }
                            }
                        },
                        modifier = Modifier.fillMaxWidth()
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        LiuxiaOutlineButton(
                            text = "传给电脑",
                            icon = Icons.AutoMirrored.Rounded.Send,
                            onClick = {
                                val targets = (if (multiFiles.size > 1) multiFiles else listOf(out)).filter { it.exists() }
                                if (targets.isEmpty()) {
                                    lastOutputPath = null
                                    statusText = "临时结果文件已被清理，请重新生成"
                                } else {
                                    val uris = targets.mapNotNull { f ->
                                        runCatching { FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", f) }.getOrNull()
                                    }
                                    if (uris.isNotEmpty()) onSendToComputer(uris)
                                }
                            },
                            modifier = Modifier.weight(1f)
                        )
                        LiuxiaOutlineButton(
                            text = "系统分享",
                            icon = Icons.Rounded.Share,
                            onClick = {
                                val targets = (if (multiFiles.size > 1) multiFiles else listOf(out)).filter { it.exists() }
                                if (targets.isEmpty()) {
                                    lastOutputPath = null
                                    statusText = "临时结果文件已被清理，请重新生成"
                                } else if (!shareVaultFiles(context, targets)) {
                                    statusText = "调用系统分享失败，请先保存到本地目录"
                                }
                            },
                            modifier = Modifier.weight(1f)
                        )
                    }
                }
            }
        }

        // Safe Archive & File Integrity Fingerprint
        item {
            LiuxiaSectionCard(
                title = "安全压缩解压与文件校验",
                subtitle = "防路径穿越与压缩炸弹，支持大文件流式指纹计算",
                leadingIcon = Icons.Rounded.FolderZip,
                iconTint = LiuxiaColors.Success
            ) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    LiuxiaPrimaryButton(
                        text = "打包压缩",
                        enabled = !isBusy,
                        onClick = { zipPicker.launch(arrayOf("*/*")) },
                        modifier = Modifier.weight(1f)
                    )
                    LiuxiaOutlineButton(
                        text = "安全解压",
                        enabled = !isBusy,
                        onClick = { unzipPicker.launch(arrayOf("application/zip", "*/*")) },
                        modifier = Modifier.weight(1f)
                    )
                }

                LiuxiaOutlineButton(
                    text = "选择文件计算完整性校验指纹",
                    icon = Icons.Rounded.Fingerprint,
                    enabled = !isBusy,
                    onClick = { hashPicker.launch(arrayOf("*/*")) },
                    modifier = Modifier.fillMaxWidth()
                )

                if (shaDigest.isNotBlank()) {
                    val expectedClean = expectedHashInput.trim().lowercase()
                    val hashMatches = expectedClean.isNotEmpty() &&
                        (expectedClean == shaDigest.lowercase() || expectedClean == md5Digest.lowercase())
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = MaterialTheme.colorScheme.surfaceContainer
                    ) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(14.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Text("SHA-256 安全摘要", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.secondary)
                            Text(shaDigest, style = MaterialTheme.typography.bodyMedium)
                            Text("MD5 快速校验值", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            Text(md5Digest, style = MaterialTheme.typography.bodyMedium)
                            LiuxiaTextField(
                                value = expectedHashInput,
                                onValueChange = { expectedHashInput = it },
                                placeholder = "粘贴官网或发送方提供的预期哈希值自动比对"
                            )
                            if (expectedClean.isNotEmpty()) {
                                LiuxiaStatusPill(
                                    text = if (hashMatches) "一致 · 文件完整无篡改" else "不一致 · 请检查文件或重传",
                                    containerColor = if (hashMatches) MaterialTheme.colorScheme.secondaryContainer else LiuxiaColors.DangerTint,
                                    contentColor = if (hashMatches) MaterialTheme.colorScheme.onSecondaryContainer else MaterialTheme.colorScheme.error
                                )
                            }
                            LiuxiaOutlineButton(
                                text = "复制 SHA-256 指纹",
                                icon = Icons.Rounded.ContentCopy,
                                onClick = {
                                    val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                                    cm.setPrimaryClip(ClipData.newPlainText("流匣文件校验", shaDigest))
                                    statusText = "已复制 SHA-256 安全摘要校验值"
                                },
                                modifier = Modifier.fillMaxWidth()
                            )
                        }
                    }
                }
            }
        }

        // Live Camera QR Scanner & Offline Generator
        item {
            LiuxiaSectionCard(
                title = "实时扫码与离线二维码生成",
                subtitle = "扫描电脑网页二维码自动连线，也可本地生成并保存二维码",
                leadingIcon = Icons.Rounded.QrCode2,
                iconTint = LiuxiaColors.Azure
            ) {
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    LiuxiaPrimaryButton(
                        text = "相机实时扫码",
                        icon = Icons.Rounded.QrCodeScanner,
                        onClick = onOpenLiveQrScanner,
                        modifier = Modifier.weight(1f)
                    )
                    LiuxiaOutlineButton(
                        text = "相册识码",
                        icon = Icons.Rounded.PhotoLibrary,
                        onClick = { qrDecodePicker.launch("image/*") },
                        modifier = Modifier.weight(1f)
                    )
                }

                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    LiuxiaChoicePill(
                        label = "文本 / 链接码",
                        selected = !qrModeWifi,
                        onClick = { qrModeWifi = false }
                    )
                    LiuxiaChoicePill(
                        label = "一键连 Wi-Fi 码",
                        selected = qrModeWifi,
                        onClick = { qrModeWifi = true }
                    )
                }

                if (qrModeWifi) {
                    LiuxiaTextField(
                        value = wifiSsid,
                        onValueChange = { wifiSsid = it },
                        placeholder = "输入 Wi-Fi 名称"
                    )
                    LiuxiaTextField(
                        value = wifiPassword,
                        onValueChange = { wifiPassword = it },
                        placeholder = "输入 Wi-Fi 密码（无密码可留空）"
                    )
                } else {
                    LiuxiaTextField(
                        value = qrInput,
                        onValueChange = { qrInput = it },
                        placeholder = "输入文字或网址生成离线二维码",
                        singleLine = false
                    )
                }

                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    val effectivePayload = if (qrModeWifi) {
                        val s = escapeWifiField(wifiSsid.trim())
                        val p = escapeWifiField(wifiPassword)
                        if (s.isEmpty()) "" else if (p.isEmpty()) "WIFI:T:nopass;S:$s;;" else "WIFI:T:WPA;S:$s;P:$p;;"
                    } else {
                        qrInput.trim()
                    }
                    LiuxiaPrimaryButton(
                        text = if (qrModeWifi) "生成 Wi-Fi 码" else "生成二维码",
                        enabled = effectivePayload.isNotEmpty(),
                        onClick = {
                            if (effectivePayload.isNotEmpty()) {
                                scope.launch {
                                    runCatching {
                                        withContext(Dispatchers.Default) {
                                            QrToolEngine.generateQrBitmap(effectivePayload)
                                        }
                                    }.onSuccess { bmp ->
                                        qrPreview = bmp
                                        statusText = if (qrModeWifi) "离线 Wi-Fi 二维码已生成，访客手机扫码即可连网" else "离线二维码已生成"
                                    }.onFailure { err ->
                                        statusText = "生成二维码失败：${err.message ?: "内容超出容量上限"}"
                                    }
                                }
                            }
                        },
                        modifier = Modifier.weight(1f)
                    )
                    if (!qrModeWifi && qrInput.isNotBlank()) {
                        LiuxiaOutlineButton(
                            text = "复制内容",
                            icon = Icons.Rounded.ContentCopy,
                            onClick = {
                                val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                                cm.setPrimaryClip(ClipData.newPlainText("二维码内容", qrInput))
                                statusText = "已复制二维码文本内容"
                            },
                            modifier = Modifier.weight(1f)
                        )
                    }
                }

                qrPreview?.let { bmp ->
                    Column(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Image(
                            bitmap = bmp.asImageBitmap(),
                            contentDescription = "生成的二维码",
                            modifier = Modifier
                                .size(196.dp)
                                .clip(RoundedCornerShape(16.dp))
                                .background(Color.White)
                                .padding(10.dp)
                        )
                        LiuxiaOutlineButton(
                            text = "保存二维码到相册",
                            icon = Icons.Rounded.Download,
                            onClick = {
                                scope.launch {
                                    val saved = saveBitmapToGallery(context, bmp, "流匣二维码_${System.currentTimeMillis()}.png")
                                    statusText = if (saved) "二维码已保存到系统相册" else "保存二维码失败"
                                }
                            }
                        )
                    }
                }
            }
        }
    }
}

private suspend fun saveBitmapToGallery(context: Context, bmp: Bitmap, fileName: String): Boolean =
    withContext(Dispatchers.IO) {
        LocalMediaSaver.saveBitmapToGallery(context, bmp, fileName).isSuccess
    }

private fun decodeSampledBitmap(context: Context, uri: Uri, maxSide: Int): Bitmap? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
    var sample = 1
    while (bounds.outWidth / sample > maxSide || bounds.outHeight / sample > maxSide) {
        sample *= 2
    }
    val opts = BitmapFactory.Options().apply { inSampleSize = sample }
    return context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, opts) }
}

private fun queryNameAndSize(context: Context, uri: Uri): Pair<String, Long> {
    var name = "文件_${System.currentTimeMillis()}"
    var size = -1L
    runCatching {
        context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                c.getString(0)?.let { name = it }
                if (!c.isNull(1)) size = c.getLong(1)
            }
        }
    }
    if (size < 0L) {
        runCatching {
            context.contentResolver.openAssetFileDescriptor(uri, "r")?.use { afd ->
                if (afd.length >= 0L) size = afd.length
            }
        }
    }
    return name to size
}

private fun escapeWifiField(v: String): String =
    v.replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,").replace(":", "\\:")

private fun shareVaultFiles(context: Context, files: List<File>): Boolean = runCatching {
    if (files.size <= 1) {
        val file = files.first()
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = LocalMediaSaver.inferMimeType(file.name)
            putExtra(Intent.EXTRA_STREAM, uri)
            clipData = ClipData.newRawUri(file.name, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        context.startActivity(Intent.createChooser(intent, "分享文件").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
    } else {
        val uris = ArrayList(
            files.map { FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", it) }
        )
        val clip = ClipData.newRawUri(files.first().name, uris.first()).apply {
            for (i in 1 until uris.size) {
                addItem(ClipData.Item(uris[i]))
            }
        }
        val intent = Intent(Intent.ACTION_SEND_MULTIPLE).apply {
            type = "*/*"
            putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris)
            clipData = clip
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        context.startActivity(Intent.createChooser(intent, "分享 ${files.size} 个文件").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
    }
    true
}.getOrDefault(false)
