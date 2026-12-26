package com.liuxia.feature.vault

import java.io.BufferedInputStream
import java.io.File
import java.io.InputStream
import java.nio.charset.Charset
import java.util.zip.ZipEntry
import java.util.zip.ZipInputStream
import java.util.zip.ZipOutputStream

object SafeZipManager {

    fun zipFiles(sources: List<File>, outputZip: File): File {
        val validSources = sources.filter { it.exists() && it.isFile }
        require(validSources.isNotEmpty()) { "至少需要 1 个可读文件打包" }
        outputZip.parentFile?.mkdirs()
        try {
            ZipOutputStream(outputZip.outputStream().buffered()).use { zos ->
                val used = mutableSetOf<String>()
                for (src in validSources) {
                    var entryName = src.name
                    var suffix = 1
                    val ext = src.extension
                    val stem = src.nameWithoutExtension
                    while (entryName in used) {
                        entryName = if (ext.isNotEmpty()) "${stem}_$suffix.$ext" else "${stem}_$suffix"
                        suffix++
                    }
                    used.add(entryName)
                    zos.putNextEntry(ZipEntry(entryName))
                    src.inputStream().use { it.copyTo(zos, 64 * 1024) }
                    zos.closeEntry()
                }
            }
            return outputZip
        } catch (t: Throwable) {
            runCatching { outputZip.delete() }
            throw t
        }
    }

    /**
     * Extracts ZIP entries with strict canonical-path prefix verification (Zip Slip guard),
     * entry-count & total-uncompressed-size limits (zip-bomb guard), Windows GB18030 charset
     * fallback, magic check, and atomic rollback on any error.
     */
    fun unzipSafely(
        zipInput: InputStream,
        targetDir: File,
        maxEntries: Int = 2000,
        maxTotalBytes: Long = 512L * 1024L * 1024L,
        charset: Charset = Charsets.UTF_8
    ): List<File> {
        val buffered = BufferedInputStream(zipInput, 64 * 1024)
        buffered.mark(4)
        val header = ByteArray(4)
        var readHead = 0
        while (readHead < 4) {
            val n = buffered.read(header, readHead, 4 - readHead)
            if (n <= 0) break
            readHead += n
        }
        require(
            readHead == 4 &&
                header[0] == 0x50.toByte() &&
                header[1] == 0x4B.toByte() &&
                (header[2] == 0x03.toByte() || header[2] == 0x05.toByte() || header[2] == 0x07.toByte())
        ) {
            "所选文件不是有效的 ZIP 压缩包"
        }
        buffered.reset()

        val existedBefore = targetDir.exists()
        targetDir.mkdirs()
        val canonicalRoot = targetDir.canonicalFile
        val canonicalPrefix = canonicalRoot.path + File.separator
        val extracted = mutableListOf<File>()
        val createdDirs = mutableListOf<File>()
        var totalWritten = 0L

        try {
            ZipInputStream(buffered, charset).use { zis ->
                var entryCount = 0
                val buf = ByteArray(64 * 1024)
                while (true) {
                    val entry = zis.nextEntry ?: break
                    entryCount++
                    if (entryCount > maxEntries) {
                        throw SecurityException("压缩包条目数量超出安全上限")
                    }
                    val normalizedEntryName = entry.name.replace('\\', '/')
                    if (normalizedEntryName.contains("..") && normalizedEntryName.split('/').any { it == ".." }) {
                        throw SecurityException("检测到非法路径穿越条目（Zip Slip）：${entry.name}")
                    }
                    val dest = File(canonicalRoot, normalizedEntryName).canonicalFile
                    if (entry.isDirectory) {
                        if (dest.path != canonicalRoot.path && !dest.path.startsWith(canonicalPrefix)) {
                            throw SecurityException("检测到非法路径穿越条目（Zip Slip）：${entry.name}")
                        }
                        if (!dest.exists() && dest.mkdirs()) {
                            createdDirs.add(dest)
                        }
                    } else {
                        if (!dest.path.startsWith(canonicalPrefix)) {
                            throw SecurityException("检测到非法路径穿越条目（Zip Slip）：${entry.name}")
                        }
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
                require(entryCount > 0) { "压缩包为空或结构已损坏" }
            }
            return extracted
        } catch (t: Throwable) {
            extracted.asReversed().forEach { runCatching { it.delete() } }
            createdDirs.asReversed().forEach { runCatching { it.deleteRecursively() } }
            if (!existedBefore) runCatching { targetDir.deleteRecursively() }
            throw t
        }
    }

    /**
     * File-backed helper that retries with GB18030 if a Windows-created Chinese ZIP fails UTF-8 decoding.
     */
    fun unzipFileSafely(
        zipFile: File,
        targetDir: File,
        maxEntries: Int = 2000,
        maxTotalBytes: Long = 512L * 1024L * 1024L
    ): List<File> {
        return try {
            zipFile.inputStream().use { unzipSafely(it, targetDir, maxEntries, maxTotalBytes, Charsets.UTF_8) }
        } catch (iae: IllegalArgumentException) {
            if (iae.message?.contains("MALFORMED", ignoreCase = true) == true) {
                zipFile.inputStream().use {
                    unzipSafely(it, targetDir, maxEntries, maxTotalBytes, Charset.forName("GB18030"))
                }
            } else {
                throw iae
            }
        }
    }
}
