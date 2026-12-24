package com.liuxia.feature.vault

import java.io.File
import java.io.InputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipInputStream
import java.util.zip.ZipOutputStream

object SafeZipManager {

    fun zipFiles(sources: List<File>, outputZip: File): File {
        require(sources.isNotEmpty()) { "至少需要 1 个文件打包" }
        outputZip.parentFile?.mkdirs()
        ZipOutputStream(outputZip.outputStream().buffered()).use { zos ->
            val used = mutableSetOf<String>()
            for (src in sources) {
                if (!src.exists() || !src.isFile) continue
                var entryName = src.name
                var suffix = 1
                while (entryName in used) {
                    entryName = "${src.nameWithoutExtension}_$suffix.${src.extension}"
                    suffix++
                }
                used.add(entryName)
                zos.putNextEntry(ZipEntry(entryName))
                src.inputStream().use { it.copyTo(zos, 64 * 1024) }
                zos.closeEntry()
            }
        }
        return outputZip
    }

    /**
     * Extracts ZIP entries with strict canonical-path prefix verification (Zip Slip guard),
     * entry-count & total-uncompressed-size limits (zip-bomb guard), and atomic rollback on any error.
     */
    fun unzipSafely(
        zipInput: InputStream,
        targetDir: File,
        maxEntries: Int = 2000,
        maxTotalBytes: Long = 512L * 1024L * 1024L
    ): List<File> {
        targetDir.mkdirs()
        val canonicalRoot = targetDir.canonicalFile
        val canonicalPrefix = canonicalRoot.path + File.separator
        val extracted = mutableListOf<File>()
        val createdDirs = mutableListOf<File>()
        var totalWritten = 0L

        try {
            ZipInputStream(zipInput.buffered()).use { zis ->
                var entryCount = 0
                val buf = ByteArray(64 * 1024)
                while (true) {
                    val entry = zis.nextEntry ?: break
                    entryCount++
                    if (entryCount > maxEntries) {
                        throw SecurityException("压缩包条目数量超出安全上限")
                    }
                    val dest = File(canonicalRoot, entry.name).canonicalFile
                    if (dest.path != canonicalRoot.path && !dest.path.startsWith(canonicalPrefix)) {
                        throw SecurityException("检测到非法路径穿越条目（Zip Slip）：${entry.name}")
                    }
                    if (entry.isDirectory) {
                        if (!dest.exists() && dest.mkdirs()) {
                            createdDirs.add(dest)
                        }
                    } else {
                        dest.parentFile?.let { parent ->
                            if (!parent.exists() && parent.mkdirs()) createdDirs.add(parent)
                        }
                        extracted.add(dest)
                        dest.outputStream().buffered().use { out ->
                            while (true) {
                                val n = zis.read(buf)
                                if (n <= 0) break
                                totalWritten += n
                                if (totalWritten > maxTotalBytes) {
                                    throw SecurityException("压缩包解压总大小超出安全上限（防 ZIP 炸弹）")
                                }
                                out.write(buf, 0, n)
                            }
                        }
                    }
                    zis.closeEntry()
                }
            }
            return extracted
        } catch (t: Throwable) {
            // Roll back every file extracted so far so partial or malicious archives leave zero footprint
            extracted.asReversed().forEach { runCatching { it.delete() } }
            createdDirs.asReversed().forEach { runCatching { it.delete() } }
            throw t
        }
    }
}
