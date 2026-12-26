package com.liuxia.feature.docscan

import com.liuxia.feature.docscan.cv.DocumentEnhancer
import com.liuxia.feature.docscan.cv.EdgeAndQuadDetector
import com.liuxia.feature.docscan.cv.EnhanceMode
import com.liuxia.feature.docscan.cv.HomographyPerspectiveWarp
import com.liuxia.feature.docscan.cv.Point2D
import com.liuxia.feature.docscan.cv.Quad
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs
import kotlin.math.pow

class DocumentVisionEngineTest {

    @Test
    fun detectsQuadAndWarpsSkewedDocumentBackToFlatRectangle() {
        val w = 160
        val h = 120
        val pixels = IntArray(w * h) { 0xFF181818.toInt() } // dark desk background

        // Draw a bright rectangular document sheet in the center (30..130, 20..100)
        for (y in 20 until 100) {
            for (x in 30 until 130) {
                pixels[y * w + x] = 0xFFF4F4F4.toInt()
            }
        }

        val detected = EdgeAndQuadDetector.detectQuadFromArgb(pixels, w, h)
        assertTrue("topLeft X near 30, got ${detected.topLeft.x}", abs(detected.topLeft.x - 30.0) <= 8.0)
        assertTrue("bottomRight X near 129, got ${detected.bottomRight.x}", abs(detected.bottomRight.x - 129.0) <= 8.0)
        assertTrue("topLeft Y near 20, got ${detected.topLeft.y}", abs(detected.topLeft.y - 20.0) <= 8.0)
        assertTrue("bottomRight Y near 99, got ${detected.bottomRight.y}", abs(detected.bottomRight.y - 99.0) <= 8.0)

        // Verify 8-DOF perspective warp maps skewed quad corners back onto destination plane cleanly
        val skewedQuad = Quad(
            topLeft = Point2D(36.0, 22.0),
            topRight = Point2D(124.0, 26.0),
            bottomRight = Point2D(128.0, 96.0),
            bottomLeft = Point2D(32.0, 94.0)
        )
        val warped = HomographyPerspectiveWarp.warp(pixels, w, h, skewedQuad, dstWidth = 100, dstHeight = 80)
        assertEquals(100 * 80, warped.size)
        // Center pixel of warped flat sheet must be bright white paper
        val centerLuma = ((warped[40 * 100 + 50] shr 16) and 0xFF)
        assertTrue("expected warped center luma > 220, got $centerLuma", centerLuma > 220)
    }

    @Test
    fun shadowRemovalReducesBackgroundVarianceAndBlankImageFallsBackSafely() {
        val w = 120
        val h = 80
        // Synthetic paper with strong uneven shadow gradient (left dark 90 -> right bright 240) + dark text stroke
        val shadowed = IntArray(w * h) { idx ->
            val x = idx % w
            val y = idx / w
            val bg = 90 + (x * 150) / w
            val isText = (y in 35..42 && x in 20..100 && (x % 6 < 3))
            val v = if (isText) (bg - 75).coerceAtLeast(10) else bg
            (0xFF shl 24) or (v shl 16) or (v shl 8) or v
        }

        val enhanced = DocumentEnhancer.enhance(shadowed, w, h, EnhanceMode.SHADOW_REMOVE)
        val bgVarianceBefore = rowVariance(shadowed, w, y = 10)
        val bgVarianceAfter = rowVariance(enhanced, w, y = 10)
        assertTrue(
            "shadow removal must flatten background illumination variance ($bgVarianceBefore -> $bgVarianceAfter)",
            bgVarianceAfter < bgVarianceBefore * 0.4
        )

        val bw = DocumentEnhancer.enhance(shadowed, w, h, EnhanceMode.CRISP_BW)
        assertTrue(bw.all { p -> val r = (p shr 16) and 0xFF; r == 0 || r == 255 })

        // Review Focus #5: completely blank image must fall back to safe 10% inset quad without throwing
        val blank = IntArray(100 * 100) { 0xFFFFFFFF.toInt() }
        val fallback = EdgeAndQuadDetector.detectQuadFromArgb(blank, 100, 100)
        assertEquals(10.0, fallback.topLeft.x, 0.5)
        assertEquals(90.0, fallback.bottomRight.x, 0.5)
    }

    @Test
    fun sauvolaBinarizeHandlesHighResScanViaDownsampledIntegral() {
        val w = 640
        val h = 640
        val img = IntArray(w * h) { idx ->
            val x = idx % w
            val y = idx / w
            val isInk = (y in 200..220 && x in 100..540)
            val v = if (isInk) 32 else 230
            (0xFF shl 24) or (v shl 16) or (v shl 8) or v
        }
        val out = DocumentEnhancer.enhance(img, w, h, EnhanceMode.CRISP_BW)
        assertEquals(w * h, out.size)
        assertTrue(out.all { p -> val r = (p shr 16) and 0xFF; r == 0 || r == 255 })
        assertEquals(0, (out[210 * w + 300] shr 16) and 0xFF)
        assertEquals(255, (out[50 * w + 50] shr 16) and 0xFF)
    }

    private fun rowVariance(pixels: IntArray, w: Int, y: Int): Double {
        val vals = (10 until w - 10).map { x -> ((pixels[y * w + x] shr 16) and 0xFF).toDouble() }
        val mean = vals.average()
        return vals.sumOf { (it - mean).pow(2) } / vals.size
    }
}
