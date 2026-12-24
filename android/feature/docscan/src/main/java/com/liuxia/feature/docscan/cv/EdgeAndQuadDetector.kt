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

        // 1. Grayscale conversion
        val gray = IntArray(width * height) { i ->
            val c = pixels[i]
            val r = (c ushr 16) and 0xFF
            val g = (c ushr 8) and 0xFF
            val b = c and 0xFF
            (77 * r + 150 * g + 29 * b) ushr 8
        }

        // 2. 3x3 Gaussian blur to suppress sensor noise
        val blurred = IntArray(width * height)
        for (y in 1 until height - 1) {
            val row = y * width
            for (x in 1 until width - 1) {
                val sum = gray[row - width + x - 1] + 2 * gray[row - width + x] + gray[row - width + x + 1] +
                    2 * gray[row + x - 1] + 4 * gray[row + x] + 2 * gray[row + x + 1] +
                    gray[row + width + x - 1] + 2 * gray[row + width + x] + gray[row + width + x + 1]
                blurred[row + x] = sum ushr 4
            }
        }

        // 3. Sobel gradient magnitude
        val mag = IntArray(width * height)
        var maxMag = 0
        for (y in 2 until height - 2) {
            val row = y * width
            for (x in 2 until width - 2) {
                val gx = -blurred[row - width + x - 1] + blurred[row - width + x + 1] -
                    2 * blurred[row + x - 1] + 2 * blurred[row + x + 1] -
                    blurred[row + width + x - 1] + blurred[row + width + x + 1]
                val gy = -blurred[row - width + x - 1] - 2 * blurred[row - width + x] - blurred[row - width + x + 1] +
                    blurred[row + width + x - 1] + 2 * blurred[row + width + x] + blurred[row + width + x + 1]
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

        for (y in 2 until height - 2) {
            val row = y * width
            for (x in 2 until width - 2) {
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

        val candidate = Quad(tl, tr, br, bl)
        val totalArea = width.toDouble() * height.toDouble()
        val areaRatio = candidate.area() / totalArea
        val topEdge = hypot(tr.x - tl.x, tr.y - tl.y)
        val leftEdge = hypot(bl.x - tl.x, bl.y - tl.y)
        if (areaRatio < 0.08 || topEdge < width * 0.15 || leftEdge < height * 0.15) {
            return defaultInsetQuad(width, height)
        }
        return candidate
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
