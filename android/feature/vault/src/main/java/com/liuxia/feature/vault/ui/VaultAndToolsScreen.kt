package com.liuxia.feature.vault.ui

import android.graphics.BitmapFactory
import android.net.Uri
import android.provider.OpenableColumns
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.Button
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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import com.liuxia.core.common.SafeFileNames
import com.liuxia.core.common.StreamingHash
import com.liuxia.core.ui.LiuxiaSectionCard
import com.liuxia.feature.vault.LxVaultCrypto
import com.liuxia.feature.vault.LxVaultMeta
import com.liuxia.feature.vault.QrToolEngine
import com.liuxia.feature.vault.SafeZipManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

@Composable
fun VaultAndToolsScreen(
    workDir: File,
    onSendToComputer: (List<Uri>) -> Unit,
    onTransferQrScanned: (String) -> Unit,
    contentPadding: PaddingValues,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    var vaultPassword by remember { mutableStateOf("") }
    var statusText by remember { mutableStateOf("AES-256-GCM 离线加密包与电脑官网 100% 互通") }
    var lastOutput by remember { mutableStateOf<File?>(null) }
    var hashResult by remember { mutableStateOf("") }
    var qrInput by remember { mutableStateOf("") }
    var qrPreview by remember { mutableStateOf<android.graphics.Bitmap?>(null) }

    val encryptPicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        uri ?: return@rememberLauncherForActivityResult
        if (vaultPassword.isBlank()) {
            statusText = "请先输入保护口令"
            return@rememberLauncherForActivityResult
        }
        scope.launch {
            statusText = "正在流式执行 AES-256-GCM 加密..."
            runCatching {
                withContext(Dispatchers.IO) {
                    val (name, size) = queryNameAndSize(context, uri)
                    val dest = File(workDir, "${SafeFileNames.sanitize(name)}.lxvault")
                    try {
                        context.contentResolver.openInputStream(uri)?.use { input ->
                            dest.outputStream().buffered().use { output ->
                                LxVaultCrypto.encrypt(
                                    input = input,
                                    output = output,
                                    meta = LxVaultMeta(name, context.contentResolver.getType(uri) ?: "application/octet-stream", size),
                                    password = vaultPassword
                                )
                            }
                        } ?: error("无法读取文件")
                        dest
                    } catch (t: Throwable) {
                        dest.delete()
                        throw t
                    }
                }
            }.onSuccess { out ->
                lastOutput = out
                statusText = "已生成端到端加密包：${out.name}（${SafeFileNames.formatBytes(out.length())}）"
            }.onFailure { err ->
                statusText = "加密失败：${err.message}"
            }
        }
    }

    val decryptPicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        uri ?: return@rememberLauncherForActivityResult
        if (vaultPassword.isBlank()) {
            statusText = "请先输入解密口令"
            return@rememberLauncherForActivityResult
        }
        scope.launch {
            statusText = "正在校验认证标签并流式解密..."
            runCatching {
                withContext(Dispatchers.IO) {
                    val tempOut = File(workDir, "decrypt_${System.currentTimeMillis()}.tmp")
                    try {
                        val meta = context.contentResolver.openInputStream(uri)?.use { input ->
                            tempOut.outputStream().buffered().use { output ->
                                LxVaultCrypto.decrypt(input, output, vaultPassword)
                            }
                        } ?: error("无法读取文件")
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
                lastOutput = file
                statusText = "解密成功并校验通过：${file.name}"
            }.onFailure { err ->
                statusText = "解密失败（已清理临时文件）：${err.message}"
            }
        }
    }

    val unzipPicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        uri ?: return@rememberLauncherForActivityResult
        scope.launch {
            statusText = "正在安全解压 ZIP（内置 Zip Slip 与炸弹防护）..."
            runCatching {
                withContext(Dispatchers.IO) {
                    val outDir = File(workDir, "unzip_${System.currentTimeMillis()}")
                    context.contentResolver.openInputStream(uri)?.use { input ->
                        SafeZipManager.unzipSafely(input, outDir)
                    } ?: error("无法读取 ZIP 文件")
                }
            }.onSuccess { files ->
                lastOutput = files.firstOrNull()
                statusText = "安全解压完成，共释放 ${files.size} 个文件"
            }.onFailure { err ->
                statusText = "安全拦截：${err.message}"
            }
        }
    }

    val zipPicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (uris.isEmpty()) return@rememberLauncherForActivityResult
        scope.launch {
            val zipOut = withContext(Dispatchers.IO) {
                val temps = uris.mapIndexedNotNull { idx, u ->
                    val (name, _) = queryNameAndSize(context, u)
                    val f = File(workDir, "${idx}_${SafeFileNames.sanitize(name)}")
                    context.contentResolver.openInputStream(u)?.use { i -> f.outputStream().use { i.copyTo(it) } }
                        ?: return@mapIndexedNotNull null
                    f
                }
                val out = File(workDir, "流匣打包_${System.currentTimeMillis()}.zip")
                SafeZipManager.zipFiles(temps, out)
                temps.forEach { it.delete() }
                out
            }
            lastOutput = zipOut
            statusText = "ZIP 打包完成：${zipOut.name}（${SafeFileNames.formatBytes(zipOut.length())}）"
        }
    }

    val hashPicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        uri ?: return@rememberLauncherForActivityResult
        scope.launch {
            val (sha, md5) = withContext(Dispatchers.IO) {
                val shaHex = context.contentResolver.openInputStream(uri)?.use { StreamingHash.sha256Hex(it) }.orEmpty()
                val md5Hex = context.contentResolver.openInputStream(uri)?.use { StreamingHash.digestHex(it, "MD5") }.orEmpty()
                shaHex to md5Hex
            }
            hashResult = "SHA-256:\n$sha\n\nMD5:\n$md5"
        }
    }

    val qrDecodePicker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        uri ?: return@rememberLauncherForActivityResult
        scope.launch {
            val text = withContext(Dispatchers.IO) {
                val bmp = decodeSampledBitmap(context, uri, maxSide = 1600) ?: return@withContext null
                try {
                    QrToolEngine.decodeFromBitmap(bmp).getOrNull()
                } finally {
                    bmp.recycle()
                }
            }
            if (text != null) {
                if (text.trim().startsWith("{") && text.contains("\"code\"")) {
                    onTransferQrScanned(text)
                } else {
                    qrInput = text
                    statusText = "离线二维码识别结果已填入输入框"
                }
            } else {
                statusText = "未识别到有效二维码"
            }
        }
    }

    LazyColumn(
        modifier = modifier.fillMaxSize(),
        contentPadding = contentPadding,
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        item {
            Text("安全保险箱与实用工具", style = MaterialTheme.typography.headlineMedium)
            Text(statusText, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }

        lastOutput?.let { out ->
            item {
                LiuxiaSectionCard(title = "最新工具输出", subtitle = "${out.name} · ${SafeFileNames.formatBytes(out.length())}") {
                    Button(
                        onClick = {
                            val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", out)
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
                title = "AES-256-GCM 流式加密封包（.lxvault）",
                subtitle = "大文件分块加密不爆内存，发给电脑后可直接在官网离线解密"
            ) {
                OutlinedTextField(
                    value = vaultPassword,
                    onValueChange = { vaultPassword = it },
                    label = { Text("输入加密 / 解密口令") },
                    visualTransformation = PasswordVisualTransformation(),
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Button(onClick = { encryptPicker.launch(arrayOf("*/*")) }, modifier = Modifier.weight(1f)) {
                        Text("加密文件")
                    }
                    OutlinedButton(onClick = { decryptPicker.launch(arrayOf("*/*")) }, modifier = Modifier.weight(1f)) {
                        Text("解密 .lxvault")
                    }
                }
            }
        }

        item {
            LiuxiaSectionCard(
                title = "安全 ZIP 打包与文件哈希校验",
                subtitle = "内置路径穿越防护，流式计算大文件 SHA-256 与 MD5"
            ) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = { zipPicker.launch(arrayOf("*/*")) }, modifier = Modifier.weight(1f)) {
                        Text("打包 ZIP")
                    }
                    OutlinedButton(onClick = { unzipPicker.launch(arrayOf("application/zip", "*/*")) }, modifier = Modifier.weight(1f)) {
                        Text("安全解压")
                    }
                    OutlinedButton(onClick = { hashPicker.launch(arrayOf("*/*")) }, modifier = Modifier.weight(1f)) {
                        Text("算哈希")
                    }
                }
                if (hashResult.isNotBlank()) {
                    Text(hashResult, style = MaterialTheme.typography.labelMedium)
                }
            }
        }

        item {
            LiuxiaSectionCard(
                title = "离线二维码识别与生成",
                subtitle = "识别官网配对二维码自动跳回互传页连接"
            ) {
                OutlinedTextField(
                    value = qrInput,
                    onValueChange = { qrInput = it },
                    label = { Text("输入文本或网址生成二维码") },
                    modifier = Modifier.fillMaxWidth()
                )
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Button(
                        onClick = {
                            if (qrInput.isNotBlank()) {
                                qrPreview = QrToolEngine.generateQrBitmap(qrInput.trim())
                            }
                        },
                        modifier = Modifier.weight(1f)
                    ) {
                        Text("生成二维码")
                    }
                    OutlinedButton(onClick = { qrDecodePicker.launch("image/*") }, modifier = Modifier.weight(1f)) {
                        Text("从相册识别")
                    }
                }
                qrPreview?.let { bmp ->
                    Image(
                        bitmap = bmp.asImageBitmap(),
                        contentDescription = "生成的二维码",
                        modifier = Modifier
                            .size(180.dp)
                            .align(Alignment.CenterHorizontally)
                    )
                }
            }
        }
    }
}

private fun decodeSampledBitmap(context: android.content.Context, uri: Uri, maxSide: Int): android.graphics.Bitmap? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
    var sample = 1
    while (bounds.outWidth / sample > maxSide || bounds.outHeight / sample > maxSide) {
        sample *= 2
    }
    val opts = BitmapFactory.Options().apply { inSampleSize = sample }
    return context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, opts) }
}

private fun queryNameAndSize(context: android.content.Context, uri: Uri): Pair<String, Long> {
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
    return name to size
}
