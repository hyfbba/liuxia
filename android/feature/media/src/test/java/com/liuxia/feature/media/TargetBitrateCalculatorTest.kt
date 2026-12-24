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
    }
}
