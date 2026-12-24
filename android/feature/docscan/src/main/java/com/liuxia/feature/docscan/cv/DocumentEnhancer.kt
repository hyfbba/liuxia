package com.liuxia.feature.docscan.cv

import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

enum class EnhanceMode(val label: String) {
    ORIGINAL("原图"),
    SHADOW_REMOVE("去阴影提亮"),
    CRISP_BW("高清黑白打印"),
    SHARPEN("锐化增强")
}

object DocumentEnhancer {

    fun enhance(pixels: IntArray, width: Int, height: Int, mode: EnhanceMode): IntArray {
        if (pixels.isEmpty() || width <= 0 || height <= 0) return pixels.copyOf()
        return when (mode) {
            EnhanceMode.ORIGINAL -> pixels.copyOf()
            EnhanceMode.SHADOW_REMOVE -> removeShadowIntegral(pixels, width, height)
            EnhanceMode.CRISP_BW -> sauvolaBinarize(pixels, width, height)
            EnhanceMode.SHARPEN -> unsharpMask(pixels, width, height)
        }
    }

    /**
     * Removes uneven lighting/shadows using O(1)-per-pixel 2D integral image local background division.
     */
    private fun removeShadowIntegral(pixels: IntArray, w: Int, h: Int): IntArray {
        val radius = max(12, min(w, h) / 8)
        val stride = w + 1
        val intR = LongArray((h + 1) * stride)
        val intG = LongArray((h + 1) * stride)
        val intB = LongArray((h + 1) * stride)

        for (y in 0 until h) {
            var rowR = 0L; var rowG = 0L; var rowB = 0L
            val dstRow = (y + 1) * stride
            val prevRow = y * stride
            val srcRow = y * w
            for (x in 0 until w) {
                val c = pixels[srcRow + x]
                rowR += (c ushr 16) and 0xFF
                rowG += (c ushr 8) and 0xFF
                rowB += c and 0xFF
                intR[dstRow + x + 1] = intR[prevRow + x + 1] + rowR
                intG[dstRow + x + 1] = intG[prevRow + x + 1] + rowG
                intB[dstRow + x + 1] = intB[prevRow + x + 1] + rowB
            }
        }

        val out = IntArray(pixels.size)
        for (y in 0 until h) {
            val y0 = max(0, y - radius)
            val y1 = min(h, y + radius + 1)
            val srcRow = y * w
            for (x in 0 until w) {
                val x0 = max(0, x - radius)
                val x1 = min(w, x + radius + 1)
                val area = ((x1 - x0) * (y1 - y0)).toDouble()

                val bgR = max(24.0, rectSum(intR, stride, x0, y0, x1, y1) / area)
                val bgG = max(24.0, rectSum(intG, stride, x0, y0, x1, y1) / area)
                val bgB = max(24.0, rectSum(intB, stride, x0, y0, x1, y1) / area)

                val c = pixels[srcRow + x]
                val r = (((c ushr 16) and 0xFF) / bgR * 246.0).roundToInt().coerceIn(0, 255)
                val g = (((c ushr 8) and 0xFF) / bgG * 246.0).roundToInt().coerceIn(0, 255)
                val b = ((c and 0xFF) / bgB * 246.0).roundToInt().coerceIn(0, 255)
                out[srcRow + x] = (0xFF shl 24) or (r shl 16) or (g shl 8) or b
            }
        }
        return out
    }

    /**
     * Sauvola local adaptive binarization using integral mean and variance images.
     */
    private fun sauvolaBinarize(pixels: IntArray, w: Int, h: Int): IntArray {
        val radius = max(8, min(w, h) / 14)
        val stride = w + 1
        val sum = LongArray((h + 1) * stride)
        val sumSq = LongArray((h + 1) * stride)

        for (y in 0 until h) {
            var rSum = 0L
            var rSq = 0L
            val dstRow = (y + 1) * stride
            val prevRow = y * stride
            val srcRow = y * w
            for (x in 0 until w) {
                val c = pixels[srcRow + x]
                val lum = ((77 * ((c ushr 16) and 0xFF) + 150 * ((c ushr 8) and 0xFF) + 29 * (c and 0xFF)) ushr 8).toLong()
                rSum += lum
                rSq += lum * lum
                sum[dstRow + x + 1] = sum[prevRow + x + 1] + rSum
                sumSq[dstRow + x + 1] = sumSq[prevRow + x + 1] + rSq
            }
        }

        val out = IntArray(pixels.size)
        val k = 0.22
        for (y in 0 until h) {
            val y0 = max(0, y - radius)
            val y1 = min(h, y + radius + 1)
            val srcRow = y * w
            for (x in 0 until w) {
                val x0 = max(0, x - radius)
                val x1 = min(w, x + radius + 1)
                val area = ((x1 - x0) * (y1 - y0)).toDouble()
                val mean = rectSum(sum, stride, x0, y0, x1, y1) / area
                val meanSq = rectSum(sumSq, stride, x0, y0, x1, y1) / area
                val std = sqrt(max(0.0, meanSq - mean * mean))
                val thresh = mean * (1.0 + k * ((std / 128.0) - 1.0))

                val c = pixels[srcRow + x]
                val lum = (77 * ((c ushr 16) and 0xFF) + 150 * ((c ushr 8) and 0xFF) + 29 * (c and 0xFF)) ushr 8
                out[srcRow + x] = if (lum < thresh) 0xFF000000.toInt() else 0xFFFFFFFF.toInt()
            }
        }
        return out
    }

    private fun unsharpMask(pixels: IntArray, w: Int, h: Int): IntArray {
        val out = pixels.copyOf()
        val amount = 0.85
        for (y in 1 until h - 1) {
            val row = y * w
            for (x in 1 until w - 1) {
                var sr = 0; var sg = 0; var sb = 0
                for (dy in -1..1) {
                    val rOff = (y + dy) * w
                    for (dx in -1..1) {
                        val c = pixels[rOff + x + dx]
                        sr += (c ushr 16) and 0xFF
                        sg += (c ushr 8) and 0xFF
                        sb += c and 0xFF
                    }
                }
                val cur = pixels[row + x]
                val r = (((cur ushr 16) and 0xFF) * (1.0 + amount) - (sr / 9.0) * amount).roundToInt().coerceIn(0, 255)
                val g = (((cur ushr 8) and 0xFF) * (1.0 + amount) - (sg / 9.0) * amount).roundToInt().coerceIn(0, 255)
                val b = ((cur and 0xFF) * (1.0 + amount) - (sb / 9.0) * amount).roundToInt().coerceIn(0, 255)
                out[row + x] = (0xFF shl 24) or (r shl 16) or (g shl 8) or b
            }
        }
        return out
    }

    private fun rectSum(integral: LongArray, stride: Int, x0: Int, y0: Int, x1: Int, y1: Int): Long {
        return integral[y1 * stride + x1] - integral[y0 * stride + x1] -
            integral[y1 * stride + x0] + integral[y0 * stride + x0]
    }
}
