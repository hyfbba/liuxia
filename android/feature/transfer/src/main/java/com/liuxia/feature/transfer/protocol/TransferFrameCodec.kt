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
    // Exact 65536-byte (64 KB) aligned SCTP frame (65524 payload + 12 header) avoids 12-byte trailing fragment stalls
    const val DEFAULT_CHUNK_SIZE = 64 * 1024 - HEADER_BYTES

    fun hashTransferId(transferId: String): Int {
        var h = 2166136261L
        for (ch in transferId) {
            h = h xor ch.code.toLong()
            h = (h * 16777619L) and 0xFFFFFFFFL
        }
        return h.toInt()
    }

    fun encode(transferHash: Int, fileId: Int, chunkIndex: Int, payload: ByteArray): ByteArray {
        val out = ByteArray(HEADER_BYTES + payload.size)
        val bb = ByteBuffer.wrap(out, 0, HEADER_BYTES).order(ByteOrder.BIG_ENDIAN)
        bb.putInt(transferHash)
        bb.putInt(fileId)
        bb.putInt(chunkIndex)
        System.arraycopy(payload, 0, out, HEADER_BYTES, payload.size)
        return out
    }

    fun decode(raw: ByteArray): ChunkFrame {
        require(raw.size >= HEADER_BYTES) { "分片帧长度无效：${raw.size}" }
        val bb = ByteBuffer.wrap(raw, 0, HEADER_BYTES).order(ByteOrder.BIG_ENDIAN)
        val transferHash = bb.int
        val fileId = bb.int
        val chunkIndex = bb.int
        val payload = raw.copyOfRange(HEADER_BYTES, raw.size)
        return ChunkFrame(transferHash, fileId, chunkIndex, payload)
    }
}
