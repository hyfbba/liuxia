package com.liuxia.feature.docscan.cv

import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Pure-Kotlin 8-DOF Projective Homography solver (Gaussian elimination with partial pivoting)
 * and bilinear pixel sampler. Maps a skewed document quad onto an upright flat rectangle
 * without bundling a 30MB OpenCV native binary.
 */
object HomographyPerspectiveWarp {

    fun suggestedOutputSize(quad: Quad, maxDim: Int = 2200): Pair<Int, Int> {
        val wTop = hypot(quad.topRight.x - quad.topLeft.x, quad.topRight.y - quad.topLeft.y)
        val wBot = hypot(quad.bottomRight.x - quad.bottomLeft.x, quad.bottomRight.y - quad.bottomLeft.y)
        val hLeft = hypot(quad.bottomLeft.x - quad.topLeft.x, quad.bottomLeft.y - quad.topLeft.y)
        val hRight = hypot(quad.bottomRight.x - quad.topRight.x, quad.bottomRight.y - quad.topRight.y)
        var outW = max(wTop, wBot).roundToInt().coerceAtLeast(16)
        var outH = max(hLeft, hRight).roundToInt().coerceAtLeast(16)
        val longest = max(outW, outH)
        if (longest > maxDim) {
            val scale = maxDim.toDouble() / longest
            outW = (outW * scale).roundToInt().coerceAtLeast(16)
            outH = (outH * scale).roundToInt().coerceAtLeast(16)
        }
        return outW to outH
    }

    /**
     * Computes 3x3 homography H mapping destination rectangle coordinates (u, v)
     * directly back to source image coordinates (x, y) for clean inverse bilinear sampling.
     */
    fun computeInverseMatrix(srcQuad: Quad, dstWidth: Int, dstHeight: Int): DoubleArray {
        val dstPts = arrayOf(
            Point2D(0.0, 0.0),
            Point2D((dstWidth - 1).toDouble(), 0.0),
            Point2D((dstWidth - 1).toDouble(), (dstHeight - 1).toDouble()),
            Point2D(0.0, (dstHeight - 1).toDouble())
        )
        val srcPts = arrayOf(srcQuad.topLeft, srcQuad.topRight, srcQuad.bottomRight, srcQuad.bottomLeft)

        val a = Array(8) { DoubleArray(9) }
        for (i in 0 until 4) {
            val u = dstPts[i].x
            val v = dstPts[i].y
            val x = srcPts[i].x
            val y = srcPts[i].y

            val r1 = 2 * i
            a[r1][0] = u; a[r1][1] = v; a[r1][2] = 1.0
            a[r1][3] = 0.0; a[r1][4] = 0.0; a[r1][5] = 0.0
            a[r1][6] = -u * x; a[r1][7] = -v * x; a[r1][8] = x

            val r2 = r1 + 1
            a[r2][0] = 0.0; a[r2][1] = 0.0; a[r2][2] = 0.0
            a[r2][3] = u; a[r2][4] = v; a[r2][5] = 1.0
            a[r2][6] = -u * y; a[r2][7] = -v * y; a[r2][8] = y
        }

        val h = solveLinear8x8(a)
        return doubleArrayOf(h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1.0)
    }

    fun warp(
        srcPixels: IntArray,
        srcWidth: Int,
        srcHeight: Int,
        srcQuad: Quad,
        dstWidth: Int,
        dstHeight: Int
    ): IntArray {
        require(dstWidth > 0 && dstHeight > 0) { "输出尺寸必须大于 0" }
        val h = computeInverseMatrix(srcQuad, dstWidth, dstHeight)
        val out = IntArray(dstWidth * dstHeight)

        for (v in 0 until dstHeight) {
            val rowOffset = v * dstWidth
            val h1v = h[1] * v + h[2]
            val h4v = h[4] * v + h[5]
            val h7v = h[7] * v + h[8]

            for (u in 0 until dstWidth) {
                val denom = h[6] * u + h7v
                if (abs(denom) < 1e-9) {
                    out[rowOffset + u] = 0xFFFFFFFF.toInt()
                    continue
                }
                val sx = (h[0] * u + h1v) / denom
                val sy = (h[3] * u + h4v) / denom
                out[rowOffset + u] = sampleBilinear(srcPixels, srcWidth, srcHeight, sx, sy)
            }
        }
        return out
    }

    private fun sampleBilinear(pixels: IntArray, w: Int, h: Int, x: Double, y: Double): Int {
        val cx = x.coerceIn(0.0, (w - 1).toDouble())
        val cy = y.coerceIn(0.0, (h - 1).toDouble())
        val x0 = floor(cx).toInt().coerceIn(0, w - 1)
        val y0 = floor(cy).toInt().coerceIn(0, h - 1)
        val x1 = (x0 + 1).coerceAtMost(w - 1)
        val y1 = (y0 + 1).coerceAtMost(h - 1)
        val dx = cx - x0
        val dy = cy - y0

        val c00 = pixels[y0 * w + x0]
        val c10 = pixels[y0 * w + x1]
        val c01 = pixels[y1 * w + x0]
        val c11 = pixels[y1 * w + x1]

        val w00 = (1.0 - dx) * (1.0 - dy)
        val w10 = dx * (1.0 - dy)
        val w01 = (1.0 - dx) * dy
        val w11 = dx * dy

        val r = (((c00 ushr 16) and 0xFF) * w00 + ((c10 ushr 16) and 0xFF) * w10 +
            ((c01 ushr 16) and 0xFF) * w01 + ((c11 ushr 16) and 0xFF) * w11).roundToInt().coerceIn(0, 255)
        val g = (((c00 ushr 8) and 0xFF) * w00 + ((c10 ushr 8) and 0xFF) * w10 +
            ((c01 ushr 8) and 0xFF) * w01 + ((c11 ushr 8) and 0xFF) * w11).roundToInt().coerceIn(0, 255)
        val b = ((c00 and 0xFF) * w00 + (c10 and 0xFF) * w10 +
            (c01 and 0xFF) * w01 + (c11 and 0xFF) * w11).roundToInt().coerceIn(0, 255)
        return (0xFF shl 24) or (r shl 16) or (g shl 8) or b
    }

    private fun solveLinear8x8(mat: Array<DoubleArray>): DoubleArray {
        val n = 8
        for (col in 0 until n) {
            var pivot = col
            var maxVal = abs(mat[col][col])
            for (row in col + 1 until n) {
                val v = abs(mat[row][col])
                if (v > maxVal) {
                    maxVal = v
                    pivot = row
                }
            }
            if (pivot != col) {
                val tmp = mat[col]
                mat[col] = mat[pivot]
                mat[pivot] = tmp
            }
            val diag = mat[col][col]
            if (abs(diag) < 1e-12) {
                return doubleArrayOf(1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0)
            }
            for (j in col..n) mat[col][j] /= diag
            for (row in 0 until n) {
                if (row == col) continue
                val factor = mat[row][col]
                if (factor == 0.0) continue
                for (j in col..n) {
                    mat[row][j] -= factor * mat[col][j]
                }
            }
        }
        return DoubleArray(n) { i -> mat[i][n] }
    }
}
