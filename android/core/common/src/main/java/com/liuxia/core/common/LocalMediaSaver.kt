package com.liuxia.core.common

import android.content.ContentValues
import android.content.Context
import android.graphics.Bitmap
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import java.io.File

data class LocalSaveResult(
    val displayPath: String,
    val uri: Uri? = null,
    val file: File? = null
)

/**
 * Permanently exports processed outputs (watermarked images, scanned PDFs, encrypted .lxvault,
 * compressed videos/audio/GIFs) to public user-accessible MediaStore collections or Downloads
 * so cleaning app cache never removes user outputs.
 */
object LocalMediaSaver {

    fun saveToPublicStorage(
        context: Context,
        sourceFile: File,
        displayName: String = sourceFile.name,
        mimeType: String = inferMimeType(displayName)
    ): Result<LocalSaveResult> = runCatching {
        require(sourceFile.exists() && sourceFile.isFile) { "待保存的本地文件不存在" }
        val safeName = SafeFileNames.sanitize(displayName)
        val resolver = context.contentResolver

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val (collection, relativePath, friendlyDir) = when {
                mimeType.startsWith("image/") -> Triple(
                    MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
                    "${Environment.DIRECTORY_PICTURES}/流匣",
                    "系统相册 / 流匣"
                )
                mimeType.startsWith("video/") -> Triple(
                    MediaStore.Video.Media.EXTERNAL_CONTENT_URI,
                    "${Environment.DIRECTORY_MOVIES}/流匣",
                    "系统相册（影片）/ 流匣"
                )
                mimeType.startsWith("audio/") -> Triple(
                    MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
                    "${Environment.DIRECTORY_MUSIC}/流匣",
                    "音乐目录 / 流匣"
                )
                else -> Triple(
                    MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                    "${Environment.DIRECTORY_DOWNLOADS}/流匣",
                    "系统下载 / 流匣"
                )
            }

            val ext = safeName.substringAfterLast('.', "").lowercase()
            val systemRecognizedMime = ext.isNotEmpty() &&
                MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) != null
            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, safeName)
                // Omit MIME_TYPE on Downloads for unrecognized/octet-stream extensions (.lxvault, .apks)
                // so Android 11-15 MediaProvider never appends ".bin" to the filename!
                if (collection != MediaStore.Downloads.EXTERNAL_CONTENT_URI ||
                    (mimeType != "application/octet-stream" && systemRecognizedMime)
                ) {
                    put(MediaStore.MediaColumns.MIME_TYPE, mimeType)
                }
                put(MediaStore.MediaColumns.RELATIVE_PATH, relativePath)
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
            val uri = resolver.insert(collection, values) ?: error("无法在系统目录创建文件")
            try {
                resolver.openOutputStream(uri)?.use { out ->
                    sourceFile.inputStream().buffered().use { input ->
                        input.copyTo(out, 64 * 1024)
                    }
                } ?: error("无法写入系统目标文件")
                val done = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
                resolver.update(uri, done, null, null)
                LocalSaveResult(displayPath = "$friendlyDir/$safeName", uri = uri)
            } catch (t: Throwable) {
                runCatching { resolver.delete(uri, null, null) }
                throw t
            }
        } else {
            val baseDir = when {
                mimeType.startsWith("image/") -> Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES)
                mimeType.startsWith("video/") -> Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MOVIES)
                mimeType.startsWith("audio/") -> Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC)
                else -> Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
            }
            val targetDir = runCatching {
                File(baseDir, "流匣").apply { mkdirs() }
            }.getOrNull()?.takeIf { it.exists() && it.canWrite() }
                ?: File(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: context.filesDir, "流匣").apply { mkdirs() }
            val existing = targetDir.listFiles()?.map { it.name }?.toSet().orEmpty()
            val unique = SafeFileNames.resolveUnique(safeName, existing)
            val dest = File(targetDir, unique)
            sourceFile.copyTo(dest, overwrite = false)
            runCatching { MediaScannerConnection.scanFile(context, arrayOf(dest.absolutePath), arrayOf(mimeType), null) }
            LocalSaveResult(displayPath = dest.absolutePath, file = dest)
        }
    }

    fun saveBitmapToGallery(
        context: Context,
        bitmap: Bitmap,
        displayName: String
    ): Result<LocalSaveResult> = runCatching {
        val tmp = File(context.cacheDir, "tmp_gallery_${System.currentTimeMillis()}.png")
        try {
            tmp.outputStream().buffered().use { out ->
                require(bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)) { "编码二维码图片失败" }
            }
            saveToPublicStorage(context, tmp, displayName, "image/png").getOrThrow()
        } finally {
            runCatching { tmp.delete() }
        }
    }

    fun inferMimeType(name: String): String = when (name.substringAfterLast('.', "").lowercase()) {
        "jpg", "jpeg" -> "image/jpeg"
        "png" -> "image/png"
        "webp" -> "image/webp"
        "gif" -> "image/gif"
        "mp4" -> "video/mp4"
        "m4a" -> "audio/mp4"
        "mp3" -> "audio/mpeg"
        "pdf" -> "application/pdf"
        "xlsx" -> "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        "json" -> "application/json"
        "zip" -> "application/zip"
        "apk" -> "application/vnd.android.package-archive"
        else -> "application/octet-stream"
    }
}
