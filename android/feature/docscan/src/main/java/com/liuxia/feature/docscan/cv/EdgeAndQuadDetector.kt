package com.liuxia.feature.docscan.cv

import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

data class Point2D(val x: Double, val y: Double)

data class Quad(
    val topLeft: Point2D,
    val topRight: Point2D,
    val bottomRight: Point2D,
    val bottomLeft: Point2D
) {
    fun area(): Double {
        val pts = arrayOf(topLeft, topRight, bottomRight, bottomLeft)
        var sum = 0.0
        for (i in 0 until 4) {
            val a = pts[i]
            val b = pts[(i + 1) % 4]
            sum += (a.x * b.y - b.x * a.y)
        }
        return abs(sum) * 0.5
    }
}

object EdgeAndQuadDetector {

    fun defaultInsetQuad(width: Int, height: Int): Quad {
        val mx = width * 0.10
        val my = height * 0.10
        return Quad(
            topLeft = Point2D(mx, my),
            topRight = Point2D(width - mx, my),
            bottomRight = Point2D(width - mx, height - my),
            bottomLeft = Point2D(mx, height - my)
        )
    }

    fun detectQuadFromArgb(pixels: IntArray, width: Int, height: Int): Quad {
        if (width < 16 || height < 16 || pixels.size < width * height) {
            return defaultInsetQuad(max(width, 1), max(height, 1))
        }

        // Downsample large scans to <= 360px for edge detection (cuts peak RAM by >95%)
        val maxDim = max(width, height)
        val scale = if (maxDim > 360) 360.0 / maxDim else 1.0
        val dw = max(16, (width * scale).toInt())
        val dh = max(16, (height * scale).toInt())

        // 1. Grayscale conversion on downsampled grid
        val gray = IntArray(dw * dh) { idx ->
            val sx = min(width - 1, ((idx % dw) / scale).toInt())
            val sy = min(height - 1, ((idx / dw) / scale).toInt())
            val c = pixels[sy * width + sx]
            val r = (c ushr 16) and 0xFF
            val g = (c ushr 8) and 0xFF
            val b = c and 0xFF
            (77 * r + 150 * g + 29 * b) ushr 8
        }

        // 2. 3x3 Gaussian blur to suppress sensor noise
        val blurred = IntArray(dw * dh)
        for (y in 1 until dh - 1) {
            val row = y * dw
            for (x in 1 until dw - 1) {
                val sum = gray[row - dw + x - 1] + 2 * gray[row - dw + x] + gray[row - dw + x + 1] +
                    2 * gray[row + x - 1] + 4 * gray[row + x] + 2 * gray[row + x + 1] +
                    gray[row + dw + x - 1] + 2 * gray[row + dw + x] + gray[row + dw + x + 1]
                blurred[row + x] = sum ushr 4
            }
        }

        // 3. Sobel gradient magnitude
        val mag = IntArray(dw * dh)
        var maxMag = 0
        for (y in 2 until dh - 2) {
            val row = y * dw
            for (x in 2 until dw - 2) {
                val gx = -blurred[row - dw + x - 1] + blurred[row - dw + x + 1] -
                    2 * blurred[row + x - 1] + 2 * blurred[row + x + 1] -
                    blurred[row + dw + x - 1] + blurred[row + dw + x + 1]
                val gy = -blurred[row - dw + x - 1] - 2 * blurred[row - dw + x] - blurred[row - dw + x + 1] +
                    blurred[row + dw + x - 1] + 2 * blurred[row + dw + x] + blurred[row + dw + x + 1]
                val m = min(255, sqrt((gx * gx + gy * gy).toDouble()).toInt())
                mag[row + x] = m
                if (m > maxMag) maxMag = m
            }
        }

        // Blank / low-contrast image guard
        if (maxMag < 24) {
            return defaultInsetQuad(width, height)
        }

        // 4. Otsu adaptive threshold over gradient magnitudes
        val threshold = max(24, otsuThreshold(mag))
        var tl: Point2D? = null
        var tr: Point2D? = null
        var br: Point2D? = null
        var bl: Point2D? = null
        var minSum = Double.POSITIVE_INFINITY
        var maxSum = Double.NEGATIVE_INFINITY
        var maxDiff = Double.NEGATIVE_INFINITY
        var minDiff = Double.POSITIVE_INFINITY
        var edgeCount = 0

        for (y in 2 until dh - 2) {
            val row = y * dw
            for (x in 2 until dw - 2) {
                if (mag[row + x] >= threshold) {
                    edgeCount++
                    val xd = x.toDouble()
                    val yd = y.toDouble()
                    val sum = xd + yd
                    val diff = xd - yd
                    if (sum < minSum) {
                        minSum = sum
                        tl = Point2D(xd, yd)
                    }
                    if (sum > maxSum) {
                        maxSum = sum
                        br = Point2D(xd, yd)
                    }
                    if (diff > maxDiff) {
                        maxDiff = diff
                        tr = Point2D(xd, yd)
                    }
                    if (diff < minDiff) {
                        minDiff = diff
                        bl = Point2D(xd, yd)
                    }
                }
            }
        }

        if (edgeCount < 20 || tl == null || tr == null || br == null || bl == null) {
            return defaultInsetQuad(width, height)
        }

        val invScaleX = width.toDouble() / dw.toDouble()
        val invScaleY = height.toDouble() / dh.toDouble()
        val candidate = Quad(
            topLeft = Point2D((tl.x * invScaleX).coerceIn(0.0, width - 1.0), (tl.y * invScaleY).coerceIn(0.0, height - 1.0)),
            topRight = Point2D((tr.x * invScaleX).coerceIn(0.0, width - 1.0), (tr.y * invScaleY).coerceIn(0.0, height - 1.0)),
            bottomRight = Point2D((br.x * invScaleX).coerceIn(0.0, width - 1.0), (br.y * invScaleY).coerceIn(0.0, height - 1.0)),
            bottomLeft = Point2D((bl.x * invScaleX).coerceIn(0.0, width - 1.0), (bl.y * invScaleY).coerceIn(0.0, height - 1.0))
        )
        val totalArea = width.toDouble() * height.toDouble()
        val areaRatio = candidate.area() / totalArea
        val topEdge = hypot(candidate.topRight.x - candidate.topLeft.x, candidate.topRight.y - candidate.topLeft.y)
        val bottomEdge = hypot(candidate.bottomRight.x - candidate.bottomLeft.x, candidate.bottomRight.y - candidate.bottomLeft.y)
        val leftEdge = hypot(candidate.bottomLeft.x - candidate.topLeft.x, candidate.bottomLeft.y - candidate.topLeft.y)
        val rightEdge = hypot(candidate.bottomRight.x - candidate.topRight.x, candidate.bottomRight.y - candidate.topRight.y)
        if (areaRatio < 0.08 ||
            topEdge < width * 0.15 || bottomEdge < width * 0.15 ||
            leftEdge < height * 0.15 || rightEdge < height * 0.15 ||
            !isStrictlyConvex(candidate)
        ) {
            return defaultInsetQuad(width, height)
        }
        return candidate
    }

    private fun isStrictlyConvex(q: Quad): Boolean {
        val pts = arrayOf(q.topLeft, q.topRight, q.bottomRight, q.bottomLeft)
        var sign = 0
        for (i in 0 until 4) {
            val a = pts[i]
            val b = pts[(i + 1) % 4]
            val c = pts[(i + 2) % 4]
            val cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x)
            if (abs(cross) < 1e-3) return false
            val s = if (cross > 0) 1 else -1
            if (sign == 0) sign = s else if (sign != s) return false
        }
        return true
    }

    private fun otsuThreshold(values: IntArray): Int {
        val hist = IntArray(256)
        var nonZero = 0
        for (v in values) {
            val clamped = v.coerceIn(0, 255)
            hist[clamped]++
            if (clamped > 0) nonZero++
        }
        if (nonZero == 0) return 32
        var sumAll = 0.0
        for (i in 1..255) sumAll += i * hist[i]

        var sumB = 0.0
        var wB = 0
        var maxVar = -1.0
        var bestT = 32

        for (t in 1..254) {
            wB += hist[t]
            if (wB == 0) continue
            val wF = nonZero - wB
            if (wF == 0) break
            sumB += t * hist[t]
            val mB = sumB / wB
            val mF = (sumAll - sumB) / wF
            val between = wB.toDouble() * wF.toDouble() * (mB - mF) * (mB - mF)
            if (between > maxVar) {
                maxVar = between
                bestT = t
            }
        }
        return bestT
    }
}
