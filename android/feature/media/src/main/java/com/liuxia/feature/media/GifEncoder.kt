package com.liuxia.feature.media

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.media.MediaMetadataRetriever
import android.net.Uri
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.BufferedOutputStream
import java.io.File
import java.io.OutputStream

/**
 * Pure-Kotlin animated GIF89a encoder (3-3-2 uniform 256-color palette + LZW stream)
 * so video-to-GIF needs zero 40MB FFmpeg binary bloat.
 */
object GifEncoder {

    suspend fun exportVideoSegmentToGif(
        context: Context,
        sourceUri: Uri,
        outputFile: File,
        startMs: Long,
        endMs: Long,
        fps: Int = 8,
        maxWidth: Int = 360,
        onProgress: (Float) -> Unit
    ): File = withContext(Dispatchers.IO) {
        val retriever = MediaMetadataRetriever()
        outputFile.parentFile?.mkdirs()
        try {
            retriever.setDataSource(context, sourceUri)
            val safeEnd = endMs.coerceAtMost(startMs + 10_000L).coerceAtLeast(startMs + 500L)
            val stepMs = (1000L / fps.coerceIn(4, 12)).coerceAtLeast(80L)
            val frames = mutableListOf<Bitmap>()
            var t = startMs
            while (t <= safeEnd && frames.size < 80) {
                val raw = retriever.getFrameAtTime(t * 1000L, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
                if (raw != null) {
                    val scale = if (raw.width > maxWidth) maxWidth.toFloat() / raw.width else 1f
                    val scaled = Bitmap.createScaledBitmap(
                        raw,
                        (raw.width * scale).toInt().coerceAtLeast(32),
                        (raw.height * scale).toInt().coerceAtLeast(32),
                        true
                    )
                    if (scaled !== raw) raw.recycle()
                    frames.add(scaled)
                }
                t += stepMs
                onProgress(((t - startMs).toFloat() / (safeEnd - startMs).coerceAtLeast(1L)).coerceIn(0f, 0.7f))
            }
            require(frames.isNotEmpty()) { "无法从视频中抽取关键帧" }

            val w = frames.first().width
            val h = frames.first().height
            val delayCs = (stepMs / 10L).toInt().coerceAtLeast(5)
            BufferedOutputStream(outputFile.outputStream()).use { out ->
                writeHeaderAndPalette(out, w, h)
                frames.forEachIndexed { idx, bmp ->
                    writeFrame(out, bmp, delayCs)
                    bmp.recycle()
                    onProgress(0.7f + 0.3f * ((idx + 1).toFloat() / frames.size))
                }
                out.write(0x3B) // GIF trailer
                out.flush()
            }
            outputFile
        } finally {
            runCatching { retriever.release() }
        }
    }

    private fun writeHeaderAndPalette(out: OutputStream, w: Int, h: Int) {
        out.write("GIF89a".toByteArray(Charsets.US_ASCII))
        writeShortLE(out, w)
        writeShortLE(out, h)
        out.write(0xF7) // Global Color Table flag + 256 colors (8-bit)
        out.write(0)
        out.write(0)
        // 3-3-2 uniform 256-color RGB palette
        for (i in 0 until 256) {
            val r = ((i ushr 5) and 0x07) * 255 / 7
            val g = ((i ushr 2) and 0x07) * 255 / 7
            val b = (i and 0x03) * 255 / 3
            out.write(r)
            out.write(g)
            out.write(b)
        }
        // NETSCAPE2.0 infinite loop extension
        out.write(byteArrayOf(0x21, 0xFF.toByte(), 0x0B))
        out.write("NETSCAPE2.0".toByteArray(Charsets.US_ASCII))
        out.write(byteArrayOf(0x03, 0x01, 0x00, 0x00, 0x00))
    }

    private fun writeFrame(out: OutputStream, bmp: Bitmap, delayCs: Int) {
        // Graphics Control Extension
        out.write(byteArrayOf(0x21, 0xF9.toByte(), 0x04, 0x00))
        writeShortLE(out, delayCs)
        out.write(0)
        out.write(0)

        // Image Descriptor
        out.write(0x2C)
        writeShortLE(out, 0)
        writeShortLE(out, 0)
        writeShortLE(out, bmp.width)
        writeShortLE(out, bmp.height)
        out.write(0)

        val pixels = IntArray(bmp.width * bmp.height)
        bmp.getPixels(pixels, 0, bmp.width, 0, 0, bmp.width, bmp.height)
        val indexed = ByteArray(pixels.size) { i ->
            val c = pixels[i]
            val r = (Color.red(c) ushr 5) and 0x07
            val g = (Color.green(c) ushr 5) and 0x07
            val b = (Color.blue(c) ushr 6) and 0x03
            ((r shl 5) or (g shl 2) or b).toByte()
        }

        // Variable-width 9..12-bit standard GIF LZW dictionary compression
        val minCodeSize = 8
        out.write(minCodeSize)
        out.write(encodeLzwBytes(indexed, minCodeSize))
        out.write(0) // Block terminator
    }

    /**
     * Standard GIF variable-width LZW encoder (9..12 bits, table reset at 4096) returning
     * GIF sub-block-framed bytes without trailing zero terminator.
     */
    fun encodeLzwBytes(indexed: ByteArray, minCodeSize: Int = 8): ByteArray {
        val baos = java.io.ByteArrayOutputStream()
        val writer = LzwBitPacker(baos)
        val clearCode = 1 shl minCodeSize
        val eoiCode = clearCode + 1
        var codeSize = minCodeSize + 1
        var nextCode = eoiCode + 1
        val dict = HashMap<Long, Int>(4096)

        writer.writeCode(clearCode, codeSize)
        if (indexed.isEmpty()) {
            writer.writeCode(eoiCode, codeSize)
            writer.finish()
            return baos.toByteArray()
        }

        var prefix = indexed[0].toInt() and 0xFF
        for (i in 1 until indexed.size) {
            val k = indexed[i].toInt() and 0xFF
            val key = (prefix.toLong() shl 8) or k.toLong()
            val found = dict[key]
            if (found != null) {
                prefix = found
            } else {
                writer.writeCode(prefix, codeSize)
                if (nextCode < 4096) {
                    dict[key] = nextCode++
                    if (nextCode > (1 shl codeSize) && codeSize < 12) {
                        codeSize++
                    }
                } else {
                    writer.writeCode(clearCode, codeSize)
                    dict.clear()
                    codeSize = minCodeSize + 1
                    nextCode = eoiCode + 1
                }
                prefix = k
            }
        }
        writer.writeCode(prefix, codeSize)
        writer.writeCode(eoiCode, codeSize)
        writer.finish()
        return baos.toByteArray()
    }

    private fun writeShortLE(out: OutputStream, v: Int) {
        out.write(v and 0xFF)
        out.write((v ushr 8) and 0xFF)
    }

    private class LzwBitPacker(private val out: OutputStream) {
        private val block = ByteArray(255)
        private var blockLen = 0
        private var bitBuf = 0
        private var bitCount = 0

        fun writeCode(code: Int, bits: Int) {
            bitBuf = bitBuf or (code shl bitCount)
            bitCount += bits
            while (bitCount >= 8) {
                emitByte(bitBuf and 0xFF)
                bitBuf = bitBuf ushr 8
                bitCount -= 8
            }
        }

        fun finish() {
            if (bitCount > 0) emitByte(bitBuf and 0xFF)
            flushBlock()
        }

        private fun emitByte(b: Int) {
            block[blockLen++] = b.toByte()
            if (blockLen == 255) flushBlock()
        }

        private fun flushBlock() {
            if (blockLen > 0) {
                out.write(blockLen)
                out.write(block, 0, blockLen)
                blockLen = 0
            }
        }
    }
}
