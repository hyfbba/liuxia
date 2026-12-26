package com.liuxia.feature.transfer.picker

import android.content.ContentUris
import android.content.Context
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File

enum class PickerCategory(val label: String) {
    PHOTOS("相册"),
    VIDEOS("视频"),
    AUDIO("音频"),
    DOCUMENTS("文档"),
    APPS("已装应用")
}

data class SelectableDeviceItem(
    val id: String,
    val name: String,
    val sizeBytes: Long,
    val mimeType: String,
    val category: PickerCategory,
    val uri: Uri? = null,
    val filePath: String? = null,
    val splitFilePaths: List<String> = emptyList(),
    val subtitle: String = ""
)

class DeviceMediaRepository(private val context: Context) {

    suspend fun loadCategory(category: PickerCategory, limit: Int = 120): List<SelectableDeviceItem> =
        withContext(Dispatchers.IO) {
            when (category) {
                PickerCategory.PHOTOS -> queryMedia(
                    MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
                    category,
                    "image/*",
                    limit
                )
                PickerCategory.VIDEOS -> queryMedia(
                    MediaStore.Video.Media.EXTERNAL_CONTENT_URI,
                    category,
                    "video/*",
                    limit
                )
                PickerCategory.AUDIO -> queryMedia(
                    MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
                    category,
                    "audio/*",
                    limit
                )
                PickerCategory.DOCUMENTS -> queryDocuments(limit)
                PickerCategory.APPS -> InstalledApkExtractor(context).listUserInstalledApps()
            }
        }

    private fun queryMedia(
        collection: Uri,
        category: PickerCategory,
        defaultMime: String,
        limit: Int
    ): List<SelectableDeviceItem> {
        val projection = arrayOf(
            MediaStore.MediaColumns._ID,
            MediaStore.MediaColumns.DISPLAY_NAME,
            MediaStore.MediaColumns.SIZE,
            MediaStore.MediaColumns.MIME_TYPE
        )
        val out = mutableListOf<SelectableDeviceItem>()
        runCatching {
            context.contentResolver.query(
                collection,
                projection,
                null,
                null,
                "${MediaStore.MediaColumns.DATE_MODIFIED} DESC"
            )?.use { cursor ->
                val idCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns._ID)
                val nameCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.DISPLAY_NAME)
                val sizeCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.SIZE)
                val mimeCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.MIME_TYPE)
                while (cursor.moveToNext() && out.size < limit) {
                    val id = cursor.getLong(idCol)
                    val name = cursor.getString(nameCol) ?: "媒体文件_$id"
                    val size = cursor.getLong(sizeCol)
                    val mime = cursor.getString(mimeCol) ?: defaultMime
                    val contentUri = ContentUris.withAppendedId(collection, id)
                    out.add(
                        SelectableDeviceItem(
                            id = "${category.name}_$id",
                            name = name,
                            sizeBytes = size,
                            mimeType = mime,
                            category = category,
                            uri = contentUri
                        )
                    )
                }
            }
        }
        return out
    }

    private fun queryDocuments(limit: Int): List<SelectableDeviceItem> {
        if (StoragePermissionPolicy.currentDeviceBrowseMode() == DocumentBrowseMode.FALLBACK_TO_SAF_PICKER) {
            return emptyList()
        }
        val collection = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            MediaStore.Files.getContentUri(MediaStore.VOLUME_EXTERNAL)
        } else {
            MediaStore.Files.getContentUri("external")
        }
        val projection = arrayOf(
            MediaStore.Files.FileColumns._ID,
            MediaStore.Files.FileColumns.DISPLAY_NAME,
            MediaStore.Files.FileColumns.SIZE,
            MediaStore.Files.FileColumns.MIME_TYPE
        )
        val mimeList = listOf(
            "application/pdf",
            "application/zip",
            "application/x-zip-compressed",
            "application/vnd.android.package-archive",
            "application/epub+zip",
            "text/plain",
            "text/csv",
            "text/markdown",
            "application/msword",
            "application/vnd.ms-excel",
            "application/vnd.ms-powerpoint",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "application/vnd.openxmlformats-officedocument.presentationml.presentation"
        ).joinToString(",") { "'$it'" }
        val selection = "${MediaStore.Files.FileColumns.MIME_TYPE} IN ($mimeList) OR " +
            "${MediaStore.Files.FileColumns.DISPLAY_NAME} LIKE '%.lxvault' OR " +
            "${MediaStore.Files.FileColumns.DISPLAY_NAME} LIKE '%.apks' OR " +
            "${MediaStore.Files.FileColumns.DISPLAY_NAME} LIKE '%.md' OR " +
            "${MediaStore.Files.FileColumns.DISPLAY_NAME} LIKE '%.epub'"
        val out = mutableListOf<SelectableDeviceItem>()
        runCatching {
            context.contentResolver.query(
                collection,
                projection,
                selection,
                null,
                "${MediaStore.Files.FileColumns.DATE_MODIFIED} DESC"
            )?.use { cursor ->
                val idCol = cursor.getColumnIndexOrThrow(MediaStore.Files.FileColumns._ID)
                val nameCol = cursor.getColumnIndexOrThrow(MediaStore.Files.FileColumns.DISPLAY_NAME)
                val sizeCol = cursor.getColumnIndexOrThrow(MediaStore.Files.FileColumns.SIZE)
                val mimeCol = cursor.getColumnIndexOrThrow(MediaStore.Files.FileColumns.MIME_TYPE)
                while (cursor.moveToNext() && out.size < limit) {
                    val id = cursor.getLong(idCol)
                    val name = cursor.getString(nameCol) ?: continue
                    val size = cursor.getLong(sizeCol)
                    if (size <= 0L) continue
                    out.add(
                        SelectableDeviceItem(
                            id = "DOC_$id",
                            name = name,
                            sizeBytes = size,
                            mimeType = cursor.getString(mimeCol) ?: "application/octet-stream",
                            category = PickerCategory.DOCUMENTS,
                            uri = ContentUris.withAppendedId(collection, id)
                        )
                    )
                }
            }
        }
        return out
    }
}

class InstalledApkExtractor(private val context: Context) {

    fun listUserInstalledApps(): List<SelectableDeviceItem> {
        val pm = context.packageManager
        val packages = runCatching {
            pm.getInstalledApplications(0)
        }.getOrDefault(emptyList())

        return packages
            .filter { (it.flags and android.content.pm.ApplicationInfo.FLAG_SYSTEM) == 0 }
            .mapNotNull { info ->
                val baseApk = info.sourceDir?.let(::File)?.takeIf { it.exists() && it.canRead() } ?: return@mapNotNull null
                val splitApks = info.splitSourceDirs
                    ?.map(::File)
                    ?.filter { it.exists() && it.canRead() && it.absolutePath != baseApk.absolutePath }
                    .orEmpty()
                val label = pm.getApplicationLabel(info).toString().ifBlank { info.packageName }
                val version = runCatching { pm.getPackageInfo(info.packageName, 0).versionName.orEmpty() }.getOrDefault("")
                val verTag = version.ifBlank { "base" }

                if (splitApks.isNotEmpty()) {
                    val allFiles = listOf(baseApk) + splitApks
                    val totalRawBytes = allFiles.sumOf { it.length() }
                    SelectableDeviceItem(
                        id = "APK_${info.packageName}",
                        name = "${label}_${verTag}.apks",
                        sizeBytes = totalRawBytes,
                        mimeType = "application/zip",
                        category = PickerCategory.APPS,
                        filePath = baseApk.absolutePath,
                        splitFilePaths = allFiles.map { it.absolutePath },
                        subtitle = "完整分包（${allFiles.size} 个 APK 自动打包 .apks）· ${info.packageName}"
                    )
                } else {
                    SelectableDeviceItem(
                        id = "APK_${info.packageName}",
                        name = "${label}_${verTag}.apk",
                        sizeBytes = baseApk.length(),
                        mimeType = "application/vnd.android.package-archive",
                        category = PickerCategory.APPS,
                        filePath = baseApk.absolutePath,
                        subtitle = "${info.packageName}${if (version.isNotBlank()) " · v$version" else ""}"
                    )
                }
            }
            .sortedBy { it.name.lowercase() }
    }
}
