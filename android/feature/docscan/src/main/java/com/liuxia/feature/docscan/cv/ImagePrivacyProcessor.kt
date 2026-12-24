package com.liuxia.feature.docscan.cv

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.os.Build
import androidx.exifinterface.media.ExifInterface
import java.io.ByteArrayOutputStream
import java.io.File
import kotlin.math.max
import kotlin.math.min

data class WatermarkConfig(
    val text: String,
    val angleDegrees: Float = -30f,
    val textSizeSp: Float = 36f,
    val alpha: Int = 78,
    val spacingPx: Int = 220
)

enum class TargetImageFormat(val ext: String, val label: String) {
    JPEG("jpg", "JPG"),
    WEBP("webp", "WebP"),
    PNG("png", "PNG")
}

object ImagePrivacyProcessor {

    /**
     * Applies block mosaic redaction over sensitive regions (ID numbers, phone numbers, faces).
     */
    fun applyMosaicRedaction(source: Bitmap, regions: List<Rect>, blockSize: Int = 24): Bitmap {
        val out = source.copy(Bitmap.Config.ARGB_8888, true)
        val step = blockSize.coerceAtLeast(8)
        for (rawRect in regions) {
            val left = rawRect.left.coerceIn(0, out.width - 1)
            val top = rawRect.top.coerceIn(0, out.height - 1)
            val right = rawRect.right.coerceIn(left + 1, out.width)
            val bottom = rawRect.bottom.coerceIn(top + 1, out.height)

            var y = top
            while (y < bottom) {
                var x = left
                while (x < right) {
                    val bx1 = min(x + step, right)
                    val by1 = min(y + step, bottom)
                    var rSum = 0L; var gSum = 0L; var bSum = 0L; var count = 0
                    for (py in y until by1) {
                        for (px in x until bx1) {
                            val c = out.getPixel(px, py)
                            rSum += Color.red(c)
                            gSum += Color.green(c)
                            bSum += Color.blue(c)
                            count++
                        }
                    }
                    val avg = Color.rgb((rSum / max(1, count)).toInt(), (gSum / max(1, count)).toInt(), (bSum / max(1, count)).toInt())
                    for (py in y until by1) {
                        for (px in x until bx1) {
                            out.setPixel(px, py, avg)
                        }
                    }
                    x += step
                }
                y += step
            }
        }
        return out
    }

    /**
     * Renders repeating diagonal anti-theft text watermark across the image (ideal for ID/resume copies).
     */
    fun applyTiledWatermark(source: Bitmap, cfg: WatermarkConfig): Bitmap {
        val out = source.copy(Bitmap.Config.ARGB_8888, true)
        if (cfg.text.isBlank()) return out
        val canvas = Canvas(out)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.argb(cfg.alpha.coerceIn(16, 200), 60, 60, 66)
            textSize = cfg.textSizeSp * (out.width / 720f).coerceIn(0.6f, 3.0f)
            isFakeBoldText = true
        }
        val textW = paint.measureText(cfg.text).toInt().coerceAtLeast(120)
        val stepX = textW + cfg.spacingPx.coerceAtLeast(80)
        val stepY = (paint.textSize * 3.5f).toInt().coerceAtLeast(120)

        canvas.save()
        canvas.rotate(cfg.angleDegrees, out.width / 2f, out.height / 2f)
        val diag = max(out.width, out.height) * 2
        var y = -diag / 2
        while (y < diag) {
            var x = -diag / 2
            while (x < diag) {
                canvas.drawText(cfg.text, x.toFloat(), y.toFloat(), paint)
                x += stepX
            }
            y += stepY
        }
        canvas.restore()
        return out
    }

    /**
     * Strips GPS coordinates, device make/model, timestamps, and camera serial metadata from JPEG/WebP files.
     */
    fun stripAllExifMetadata(file: File) {
        val exif = ExifInterface(file.absolutePath)
        val sensitiveTags = listOf(
            ExifInterface.TAG_GPS_LATITUDE,
            ExifInterface.TAG_GPS_LATITUDE_REF,
            ExifInterface.TAG_GPS_LONGITUDE,
            ExifInterface.TAG_GPS_LONGITUDE_REF,
            ExifInterface.TAG_GPS_ALTITUDE,
            ExifInterface.TAG_GPS_TIMESTAMP,
            ExifInterface.TAG_GPS_DATESTAMP,
            ExifInterface.TAG_MAKE,
            ExifInterface.TAG_MODEL,
            ExifInterface.TAG_SOFTWARE,
            ExifInterface.TAG_DATETIME,
            ExifInterface.TAG_DATETIME_ORIGINAL,
            ExifInterface.TAG_DATETIME_DIGITIZED,
            ExifInterface.TAG_ARTIST,
            ExifInterface.TAG_USER_COMMENT,
            ExifInterface.TAG_CAMERA_OWNER_NAME,
            ExifInterface.TAG_BODY_SERIAL_NUMBER
        )
        sensitiveTags.forEach { tag -> exif.setAttribute(tag, null) }
        exif.saveAttributes()
    }

    /**
     * Compresses bitmap to stay under targetBytes using binary search over quality (and downscaling if needed).
     */
    fun compressToTargetSize(
        source: Bitmap,
        targetBytes: Long,
        format: TargetImageFormat,
        output: File
    ): File {
        val compressFmt = when (format) {
            TargetImageFormat.JPEG -> Bitmap.CompressFormat.JPEG
            TargetImageFormat.PNG -> Bitmap.CompressFormat.PNG
            TargetImageFormat.WEBP -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                Bitmap.CompressFormat.WEBP_LOSSY
            } else {
                @Suppress("DEPRECATION")
                Bitmap.CompressFormat.WEBP
            }
        }

        var working = source
        var bestBytes: ByteArray? = null
        repeat(4) {
            if (format == TargetImageFormat.PNG) {
                val baos = ByteArrayOutputStream()
                working.compress(compressFmt, 100, baos)
                val pngBytes = baos.toByteArray()
                bestBytes = pngBytes
                if (pngBytes.size <= targetBytes) return writeResult(pngBytes, output)
            } else {
                var lo = 20
                var hi = 95
                while (lo <= hi) {
                    val mid = (lo + hi) / 2
                    val baos = ByteArrayOutputStream()
                    working.compress(compressFmt, mid, baos)
                    val arr = baos.toByteArray()
                    if (arr.size <= targetBytes) {
                        bestBytes = arr
                        lo = mid + 1
                    } else {
                        hi = mid - 1
                    }
                }
                bestBytes?.let { return writeResult(it, output) }
            }
            val nextW = (working.width * 0.78f).toInt().coerceAtLeast(320)
            val nextH = (working.height * 0.78f).toInt().coerceAtLeast(320)
            working = Bitmap.createScaledBitmap(working, nextW, nextH, true)
        }

        val fallback = ByteArrayOutputStream()
        working.compress(compressFmt, 60, fallback)
        return writeResult(fallback.toByteArray(), output)
    }

    private fun writeResult(bytes: ByteArray, output: File): File {
        output.parentFile?.mkdirs()
        output.writeBytes(bytes)
        return output
    }
}
