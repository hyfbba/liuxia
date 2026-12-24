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

    fun sweepStaleFiles(maxAgeMs: Long = 24L * 60 * 60 * 1000) {
        val cutoff = System.currentTimeMillis() - maxAgeMs
        listOf(processingTempDir, transferTempDir).forEach { dir ->
            dir.listFiles()?.forEach { f ->
                if (f.lastModified() < cutoff) {
                    f.deleteRecursively()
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
}
