package com.liuxia.feature.media

import com.liuxia.core.network.CloudConfigDto
import kotlin.math.min

data class BitratePlan(
    val videoBitrateBps: Int,
    val audioBitrateBps: Int,
    val targetHeight: Int,
    val preferredVideoMimeType: String,
    val appliedCloudRules: List<String>
)

object TargetBitrateCalculator {
    private const val CONTAINER_OVERHEAD_RATIO = 0.94
    private const val MIN_VIDEO_BITRATE_BPS = 250_000
    private const val MAX_VIDEO_BITRATE_BPS = 24_000_000

    fun compute(
        durationMs: Long,
        targetBytes: Long,
        audioBitrateBps: Int = 128_000,
        sourceHeight: Int = 1080,
        preferHevc: Boolean = false,
        cloudConfig: CloudConfigDto? = null,
        sourceBytes: Long = 0L
    ): Result<BitratePlan> {
        if (durationMs <= 0L) {
            return Result.failure(IllegalArgumentException("媒体时长无效（0 秒），无法计算压缩码率"))
        }
        if (targetBytes <= 0L) {
            return Result.failure(IllegalArgumentException("目标体积必须大于 0"))
        }

        // Prevent inflating already-small videos when targetBytes > sourceBytes
        val effectiveTargetBytes = if (sourceBytes > 0L && targetBytes > sourceBytes) {
            (sourceBytes * 0.90).toLong().coerceAtLeast(256L * 1024L)
        } else {
            targetBytes
        }

        val durationSec = durationMs / 1000.0
        val usableBitsPerSec = (effectiveTargetBytes * 8.0 * CONTAINER_OVERHEAD_RATIO) / durationSec
        val safeAudioBps = if (usableBitsPerSec < 500_000) 64_000 else audioBitrateBps.coerceIn(64_000, 256_000)
        val rawVideoBps = (usableBitsPerSec - safeAudioBps).toLong()
        val clampedVideoBps = rawVideoBps.coerceIn(MIN_VIDEO_BITRATE_BPS.toLong(), MAX_VIDEO_BITRATE_BPS.toLong()).toInt()

        var outHeight = sourceHeight.coerceIn(360, 2160)
        if (clampedVideoBps < 900_000) outHeight = min(outHeight, 720)
        if (clampedVideoBps < 450_000) outHeight = min(outHeight, 480)

        var mime = if (preferHevc) "video/hevc" else "video/avc"
        cloudConfig?.let { cfg ->
            cfg.maxVideoHeight?.let { cap -> outHeight = min(outHeight, cap.coerceAtLeast(360)) }
            if (cfg.disableHevcHardware) {
                mime = "video/avc"
            }
        }

        return Result.success(
            BitratePlan(
                videoBitrateBps = clampedVideoBps,
                audioBitrateBps = safeAudioBps,
                targetHeight = outHeight,
                preferredVideoMimeType = mime,
                appliedCloudRules = cloudConfig?.matchedRules.orEmpty()
            )
        )
    }
}
