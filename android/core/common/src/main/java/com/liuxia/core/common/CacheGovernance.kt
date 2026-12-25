package com.liuxia.core.common

import java.io.File

data class StorageBreakdown(
    val processingTempBytes: Long,
    val transferTempBytes: Long,
    val ocrPacksBytes: Long
) {
    val totalBytes: Long
        get() = processingTempBytes + transferTempBytes + ocrPacksBytes
}

data class InstalledPackEntry(
    val fileName: String,
    val sizeBytes: Long
)

class CacheGovernance(
    private val processingTempDir: File,
    private val transferTempDir: File,
    private val ocrPacksDir: File
) {
    val tempWorkDir: File get() = processingTempDir
    val transferCacheDir: File get() = transferTempDir

    init {
        processingTempDir.mkdirs()
        transferTempDir.mkdirs()
        ocrPacksDir.mkdirs()
    }

    fun inspectBreakdown(): StorageBreakdown = StorageBreakdown(
        processingTempBytes = dirSize(processingTempDir),
        transferTempBytes = dirSize(transferTempDir),
        ocrPacksBytes = dirSize(ocrPacksDir)
    )

    fun listOcrPacks(): List<InstalledPackEntry> {
        val files = ocrPacksDir.listFiles()?.filter { it.isFile } ?: return emptyList()
        return files.map { InstalledPackEntry(it.name, it.length()) }.sortedBy { it.fileName }
    }

    fun cleanTempCache() {
        clearDirContents(processingTempDir)
        clearDirContents(transferTempDir)
    }

    fun deleteOcrPack(fileName: String): Boolean {
        val safeName = File(fileName).name
        val target = File(ocrPacksDir, safeName)
        return target.exists() && target.isFile && target.delete()
    }

    fun cleanAll() {
        cleanTempCache()
        clearDirContents(ocrPacksDir)
    }

    /**
     * Immediately removes already-installed (or older) self-update APKs, incomplete `.downloading`/`.part`
     * artifacts, and stale shared APK copies on every cold app launch so app storage never bloats.
     */
    fun purgeInstalledUpdateApks(currentVersionCode: Int, shareApkMaxAgeMs: Long = 0L): Long {
        var reclaimed = 0L
        val now = System.currentTimeMillis()
        listOf(transferTempDir, processingTempDir).forEach { dir ->
            dir.listFiles()?.forEach { f ->
                if (!f.isFile) return@forEach
                val name = f.name
                val shouldDelete = when {
                    name.endsWith(".downloading", ignoreCase = true) || name.endsWith(".part", ignoreCase = true) -> true
                    name == SHARE_APK_NAME -> (now - f.lastModified()) >= shareApkMaxAgeMs
                    else -> {
                        val match = UPDATE_APK_REGEX.matchEntire(name)
                        val ver = match?.groupValues?.getOrNull(1)?.toIntOrNull()
                        ver != null && ver <= currentVersionCode
                    }
                }
                if (shouldDelete) {
                    val len = f.length()
                    if (f.delete()) reclaimed += len
                }
            }
        }
        return reclaimed
    }

    /**
     * Removes any previously downloaded update APKs except [keepFileName] before downloading a new release.
     */
    fun purgeUpdateApksExcept(keepFileName: String? = null): Long {
        var reclaimed = 0L
        transferTempDir.listFiles()?.forEach { f ->
            if (!f.isFile) return@forEach
            val name = f.name
            if (name == keepFileName) return@forEach
            if (UPDATE_APK_REGEX.matches(name) || name.endsWith(".downloading", ignoreCase = true)) {
                val len = f.length()
                if (f.delete()) reclaimed += len
            }
        }
        return reclaimed
    }

    /**
     * Evicts temp workspace & transfer cache files older than [maxAgeMs] (default 2 hours),
     * and enforces a hard total cache ceiling [maxCacheBytes] (default 64 MB) by pruning oldest files first.
     */
    fun sweepStaleFiles(
        maxAgeMs: Long = 2L * 60 * 60 * 1000,
        maxCacheBytes: Long = 64L * 1024 * 1024
    ) {
        val cutoff = System.currentTimeMillis() - maxAgeMs
        listOf(processingTempDir, transferTempDir).forEach { dir ->
            dir.listFiles()?.forEach { f ->
                if (f.lastModified() < cutoff) {
                    f.deleteRecursively()
                }
            }
        }
        if (maxCacheBytes <= 0L) return
        val remaining = listOf(processingTempDir, transferTempDir)
            .flatMap { dir -> dir.walkTopDown().filter { it.isFile }.toList() }
            .sortedBy { it.lastModified() }
        var total = remaining.sumOf { it.length() }
        for (file in remaining) {
            if (total <= maxCacheBytes) break
            val len = file.length()
            if (file.delete()) {
                total -= len
            }
        }
        listOf(processingTempDir, transferTempDir).forEach { root ->
            root.listFiles()?.forEach { entry ->
                if (entry.isDirectory && (entry.listFiles()?.isEmpty() == true)) {
                    entry.delete()
                }
            }
        }
    }

    private fun dirSize(dir: File): Long {
        if (!dir.exists()) return 0L
        return dir.walkTopDown().filter { it.isFile }.sumOf { it.length() }
    }

    private fun clearDirContents(dir: File) {
        dir.listFiles()?.forEach { it.deleteRecursively() }
    }

    companion object {
        private val UPDATE_APK_REGEX = Regex("""^liuxia-update-(\d+)-.+\.apk$""", RegexOption.IGNORE_CASE)
        private const val SHARE_APK_NAME = "流匣_分享安装包.apk"
    }
}
