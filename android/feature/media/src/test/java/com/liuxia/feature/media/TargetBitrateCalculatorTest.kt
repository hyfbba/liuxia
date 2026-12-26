package com.liuxia.feature.media

import com.liuxia.core.network.CloudConfigDto
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class TargetBitrateCalculatorTest {

    @Test
    fun computesAccurateVideoBitrateFor60sVideoCompressedTo20MB() {
        val plan = TargetBitrateCalculator.compute(
            durationMs = 60_000L,
            targetBytes = 20L * 1024L * 1024L,
            audioBitrateBps = 128_000,
            sourceHeight = 1080,
            cloudConfig = null
        ).getOrThrow()

        // 20MB * 8 / 60s ~= 2.79Mbps total, minus container overhead & 128kbps audio ~= 2.4Mbps
        assertTrue("expected video bitrate in 2.0M..2.6M, got ${plan.videoBitrateBps}", plan.videoBitrateBps in 2_000_000..2_650_000)
        assertEquals(1080, plan.targetHeight)
    }

    @Test
    fun zeroDurationOrTinyTargetClampsOrFailsGracefullyWithoutDivByZero() {
        val zeroDur = TargetBitrateCalculator.compute(
            durationMs = 0L,
            targetBytes = 10L * 1024L * 1024L
        )
        assertTrue("zero duration must fail cleanly", zeroDur.isFailure)

        val tiny = TargetBitrateCalculator.compute(
            durationMs = 600_000L,
            targetBytes = 50_000L
        ).getOrThrow()
        assertTrue("clamped floor bitrate >= 250kbps", tiny.videoBitrateBps >= 250_000)
    }

    @Test
    fun cloudConfigFallbackCapsResolutionAndDisablesHevc() {
        val cloud = CloudConfigDto(
            matchedRules = listOf("旧机型硬解降级"),
            disableHevcHardware = true,
            maxVideoHeight = 720
        )
        val plan = TargetBitrateCalculator.compute(
            durationMs = 30_000L,
            targetBytes = 15L * 1024L * 1024L,
            sourceHeight = 2160,
            cloudConfig = cloud
        ).getOrThrow()

        assertEquals(720, plan.targetHeight)
        assertEquals("video/avc", plan.preferredVideoMimeType)

        // When HEVC is requested and NOT disabled by cloud config, honor video/hevc
        val hevcPlan = TargetBitrateCalculator.compute(
            durationMs = 30_000L,
            targetBytes = 15L * 1024L * 1024L,
            sourceHeight = 2160,
            preferHevc = true,
            cloudConfig = CloudConfigDto(matchedRules = emptyList(), disableHevcHardware = false, maxVideoHeight = null)
        ).getOrThrow()
        assertEquals("video/hevc", hevcPlan.preferredVideoMimeType)
    }

    @Test
    fun gifLzwCompressesUniformAndStripedFramesSubstantiallyBelowRawSize() {
        val pixels = ByteArray(120 * 120) { i -> ((i / 120) % 4).toByte() }
        val compressed = GifEncoder.encodeLzwBytes(pixels, minCodeSize = 8)
        assertTrue(
            "real LZW must compress striped 14400B frame well below 25% raw size, got ${compressed.size} bytes",
            compressed.size < pixels.size / 4
        )
    }

    @Test
    fun preventsInflatingAlreadySmallVideoWhenTargetExceedsSourceBytes() {
        val sourceBytes = 5L * 1024L * 1024L
        val planSmallTarget = TargetBitrateCalculator.compute(
            durationMs = 30_000L,
            targetBytes = 20L * 1024L * 1024L,
            sourceBytes = sourceBytes
        ).getOrThrow()
        // Effective target is 90% of 5 MB = 4.5 MB over 30s ~= 1.13 Mbps (well below 20 MB's ~5 Mbps)
        assertTrue(
            "expected bitrate <= 1.3 Mbps to avoid inflating 5 MB source, got ${planSmallTarget.videoBitrateBps}",
            planSmallTarget.videoBitrateBps <= 1_300_000
        )
    }
}
