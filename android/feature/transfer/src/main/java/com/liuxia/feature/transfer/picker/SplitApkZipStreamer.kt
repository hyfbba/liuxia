package com.liuxia.feature.transfer.picker

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.InputStream
import java.io.SequenceInputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Collections
import java.util.zip.CRC32

/**
 * Deterministic, zero-disk-copy STORED ZIP streamer for Android Split APKs (`.apks`).
 * Computes exact byte-for-byte ZIP archive length (supporting > 4 GB via ZIP64? Standard APKs <= 2 GB)
 * and streams `base.apk` + all `split_*.apk` entries on the fly without duplicating hundreds of MB in cache.
 */
object SplitApkZipStreamer {

    data class ZipEntryPlan(
        val entryName: String,
        val file: File,
        val size: Long,
        val crc32: Long,
        val localHeaderOffset: Long
    )

    data class StoredZipPlan(
        val entries: List<ZipEntryPlan>,
        val totalBytes: Long,
        val centralDirectory: ByteArray
    )

    fun buildPlan(files: List<File>): StoredZipPlan {
        val valid = files.filter { it.exists() && it.isFile && it.canRead() }
        require(valid.isNotEmpty()) { "安装包文件列表为空" }

        val usedNames = HashSet<String>()
        val entries = ArrayList<ZipEntryPlan>(valid.size)
        var offset = 0L

        for ((idx, file) in valid.withIndex()) {
            val baseName = file.name.ifBlank { if (idx == 0) "base.apk" else "split_$idx.apk" }
            var uniqueName = baseName
            var dup = 1
            while (!usedNames.add(uniqueName)) {
                uniqueName = "${baseName.substringBeforeLast('.')}_$dup.apk"
                dup++
            }
            val size = file.length()
            require(size <= 0xFFFFFFFFL) { "单个分包体积超过 4 GB 标准 ZIP 上限：${file.name}" }
            val crc = computeFileCrc32(file)
            val nameBytes = uniqueName.toByteArray(Charsets.UTF_8)
            require(offset <= 0xFFFFFFFFL) { "安装包总体积超过 4 GB 标准 ZIP 上限" }
            entries.add(
                ZipEntryPlan(
                    entryName = uniqueName,
                    file = file,
                    size = size,
                    crc32 = crc,
                    localHeaderOffset = offset
                )
            )
            offset += 30L + nameBytes.size + size
        }

        val cdOut = ByteArrayOutputStream()
        for (e in entries) {
            val nameBytes = e.entryName.toByteArray(Charsets.UTF_8)
            val hdr = ByteBuffer.allocate(46).order(ByteOrder.LITTLE_ENDIAN).apply {
                putInt(0x02014b50) // Central file header signature
                putShort(20) // Version made by
                putShort(20) // Version needed to extract
                putShort(0x0800) // UTF-8 filename flag
                putShort(0) // Method 0 = STORED
                putShort(0) // Mod time
                putShort(0) // Mod date
                putInt(e.crc32.toInt())
                putInt(e.size.toInt())
                putInt(e.size.toInt())
                putShort(nameBytes.size.toShort())
                putShort(0) // Extra len
                putShort(0) // Comment len
                putShort(0) // Disk number start
                putShort(0) // Internal attrs
                putInt(0) // External attrs
                putInt(e.localHeaderOffset.toInt())
            }
            cdOut.write(hdr.array())
            cdOut.write(nameBytes)
        }
        val cdSize = cdOut.size()
        val eocd = ByteBuffer.allocate(22).order(ByteOrder.LITTLE_ENDIAN).apply {
            putInt(0x06054b50) // End of central directory signature
            putShort(0) // Disk number
            putShort(0) // Start disk
            putShort(entries.size.toShort())
            putShort(entries.size.toShort())
            putInt(cdSize)
            putInt(offset.toInt())
            putShort(0) // Comment len
        }
        cdOut.write(eocd.array())

        val cdBytes = cdOut.toByteArray()
        return StoredZipPlan(
            entries = entries,
            totalBytes = offset + cdBytes.size,
            centralDirectory = cdBytes
        )
    }

    fun openStream(plan: StoredZipPlan): InputStream {
        val parts = ArrayList<InputStream>(plan.entries.size * 2 + 1)
        for (e in plan.entries) {
            val nameBytes = e.entryName.toByteArray(Charsets.UTF_8)
            val localHdr = ByteBuffer.allocate(30 + nameBytes.size).order(ByteOrder.LITTLE_ENDIAN).apply {
                putInt(0x04034b50) // Local file header signature
                putShort(20) // Version needed
                putShort(0x0800) // UTF-8 flag
                putShort(0) // Method 0 = STORED
                putShort(0) // Mod time
                putShort(0) // Mod date
                putInt(e.crc32.toInt())
                putInt(e.size.toInt())
                putInt(e.size.toInt())
                putShort(nameBytes.size.toShort())
                putShort(0) // Extra len
                put(nameBytes)
            }.array()
            parts.add(ByteArrayInputStream(localHdr))
            parts.add(LazyFileInputStream(e.file))
        }
        parts.add(ByteArrayInputStream(plan.centralDirectory))
        return SequenceInputStream(Collections.enumeration(parts))
    }

    private fun computeFileCrc32(file: File): Long {
        val crc = CRC32()
        val buf = ByteArray(256 * 1024)
        FileInputStream(file).use { input ->
            while (true) {
                val n = input.read(buf)
                if (n <= 0) break
                crc.update(buf, 0, n)
            }
        }
        return crc.value
    }

    /** Opens each split APK only when SequenceInputStream reaches it, avoiding holding many FDs open at once. */
    private class LazyFileInputStream(private val file: File) : InputStream() {
        private var delegate: FileInputStream? = null
        private var closed = false

        private fun ensureOpen(): FileInputStream {
            if (delegate == null && !closed) {
                delegate = FileInputStream(file)
            }
            return delegate ?: throw IllegalStateException("Stream closed")
        }

        override fun read(): Int = if (closed) -1 else ensureOpen().read()
        override fun read(b: ByteArray, off: Int, len: Int): Int =
            if (closed) -1 else ensureOpen().read(b, off, len)

        override fun close() {
            closed = true
            delegate?.close()
            delegate = null
        }
    }
}
