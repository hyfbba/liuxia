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
     * Extracts ZIP entries with strict canonical-path prefix verification to block Zip Slip attacks.
     */
    fun unzipSafely(zipInput: InputStream, targetDir: File, maxEntries: Int = 2000): List<File> {
        targetDir.mkdirs()
        val canonicalRoot = targetDir.canonicalFile
        val canonicalPrefix = canonicalRoot.path + File.separator
        val extracted = mutableListOf<File>()

        ZipInputStream(zipInput.buffered()).use { zis ->
            var entryCount = 0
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
                    dest.mkdirs()
                } else {
                    dest.parentFile?.mkdirs()
                    dest.outputStream().buffered().use { out ->
                        zis.copyTo(out, 64 * 1024)
                    }
                    extracted.add(dest)
                }
                zis.closeEntry()
            }
        }
        return extracted
    }
}
