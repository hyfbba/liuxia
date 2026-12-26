package com.liuxia.feature.transfer.protocol

import java.nio.ByteBuffer
import java.nio.ByteOrder

data class ChunkFrame(
    val transferHash: Int,
    val fileId: Int,
    val chunkIndex: Int,
    val payload: ByteArray
)

object TransferFrameCodec {
    const val HEADER_BYTES = 12
    // Exact 16384-byte (16 KB) SCTP frame (16372 payload + 12 header): RFC 8831 universal sweet spot
    // that avoids 55-packet UDP fragmentation stalls and dcsctp EOR penalties over Wi-Fi.
    const val DEFAULT_CHUNK_SIZE = 16 * 1024 - HEADER_BYTES

    fun hashTransferId(transferId: String): Int {
        var h = 2166136261L
        for (ch in transferId) {
            h = h xor ch.code.toLong()
            h = (h * 16777619L) and 0xFFFFFFFFL
        }
        return h.toInt()
    }

    /** Writes the 12-byte big-endian frame header directly into an existing buffer for zero-copy streaming. */
    fun writeHeader(out: ByteArray, transferHash: Int, fileId: Int, chunkIndex: Int) {
        out[0] = (transferHash ushr 24).toByte()
        out[1] = (transferHash ushr 16).toByte()
        out[2] = (transferHash ushr 8).toByte()
        out[3] = transferHash.toByte()
        out[4] = (fileId ushr 24).toByte()
        out[5] = (fileId ushr 16).toByte()
        out[6] = (fileId ushr 8).toByte()
        out[7] = fileId.toByte()
        out[8] = (chunkIndex ushr 24).toByte()
        out[9] = (chunkIndex ushr 16).toByte()
        out[10] = (chunkIndex ushr 8).toByte()
        out[11] = chunkIndex.toByte()
    }

    fun readIntBE(raw: ByteArray, offset: Int): Int {
        return ((raw[offset].toInt() and 0xFF) shl 24) or
            ((raw[offset + 1].toInt() and 0xFF) shl 16) or
            ((raw[offset + 2].toInt() and 0xFF) shl 8) or
            (raw[offset + 3].toInt() and 0xFF)
    }

    fun encode(transferHash: Int, fileId: Int, chunkIndex: Int, payload: ByteArray): ByteArray {
        val out = ByteArray(HEADER_BYTES + payload.size)
        writeHeader(out, transferHash, fileId, chunkIndex)
        System.arraycopy(payload, 0, out, HEADER_BYTES, payload.size)
        return out
    }

    fun decode(raw: ByteArray): ChunkFrame {
        require(raw.size >= HEADER_BYTES) { "分片帧长度无效：${raw.size}" }
        val transferHash = readIntBE(raw, 0)
        val fileId = readIntBE(raw, 4)
        val chunkIndex = readIntBE(raw, 8)
        val payload = raw.copyOfRange(HEADER_BYTES, raw.size)
        return ChunkFrame(transferHash, fileId, chunkIndex, payload)
    }
}
