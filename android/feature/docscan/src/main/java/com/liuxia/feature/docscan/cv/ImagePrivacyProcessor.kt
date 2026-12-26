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
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.max
import kotlin.math.min

enum class WatermarkStyle(val label: String) {
    TILED("全图平铺"),
    STAMP("居中印章"),
    CORNER("右下角标")
}

enum class WatermarkColorPreset(val label: String, val rgb: Int) {
    GRAPHITE("石墨灰", Color.rgb(60, 60, 66)),
    WHITE("纯白色", Color.rgb(255, 255, 255)),
    CRIMSON("朱砂红", Color.rgb(184, 50, 39)),
    SAGE("黛青色", Color.rgb(47, 82, 51)),
    OBSIDIAN("炭黑色", Color.rgb(18, 18, 18))
}

data class WatermarkConfig(
    val text: String,
    val angleDegrees: Float = -28f,
    val textSizeSp: Float = 32f,
    val alpha: Int = 84,
    val spacingPx: Int = 200,
    val style: WatermarkStyle = WatermarkStyle.TILED,
    val colorRgb: Int = WatermarkColorPreset.GRAPHITE.rgb
)

enum class WatermarkTemplatePreset(
    val label: String,
    val defaultText: String,
    val style: WatermarkStyle,
    val colorPreset: WatermarkColorPreset,
    val alpha: Int,
    val textSizeSp: Float,
    val angleDegrees: Float,
    val spacingPx: Int
) {
    ID_CARD(
        label = "证件专用·斜铺",
        defaultText = "仅供办理相关业务使用 · 复印无效",
        style = WatermarkStyle.TILED,
        colorPreset = WatermarkColorPreset.GRAPHITE,
        alpha = 88,
        textSizeSp = 30f,
        angleDegrees = -28f,
        spacingPx = 190
    ),
    RESUME(
        label = "简历入职·轻雅",
        defaultText = "仅供求职入职审核使用",
        style = WatermarkStyle.TILED,
        colorPreset = WatermarkColorPreset.GRAPHITE,
        alpha = 58,
        textSizeSp = 26f,
        angleDegrees = -24f,
        spacingPx = 240
    ),
    CONTRACT_STAMP(
        label = "合同审阅·印章",
        defaultText = "内部审阅专用 · 他用无效",
        style = WatermarkStyle.STAMP,
        colorPreset = WatermarkColorPreset.CRIMSON,
        alpha = 112,
        textSizeSp = 34f,
        angleDegrees = -16f,
        spacingPx = 180
    ),
    PHOTO_CORNER(
        label = "原创图·角标",
        defaultText = "流匣本地保护",
        style = WatermarkStyle.CORNER,
        colorPreset = WatermarkColorPreset.WHITE,
        alpha = 188,
        textSizeSp = 26f,
        angleDegrees = 0f,
        spacingPx = 140
    ),
    DATE_SECURITY(
        label = "日期防伪·黛青",
        defaultText = "仅限本次核验 · {DATE}",
        style = WatermarkStyle.TILED,
        colorPreset = WatermarkColorPreset.SAGE,
        alpha = 82,
        textSizeSp = 28f,
        angleDegrees = -32f,
        spacingPx = 210
    ),
    CUSTOM(
        label = "自由自定义",
        defaultText = "自定义防盗水印",
        style = WatermarkStyle.TILED,
        colorPreset = WatermarkColorPreset.OBSIDIAN,
        alpha = 84,
        textSizeSp = 30f,
        angleDegrees = -28f,
        spacingPx = 200
    );

    fun resolvedText(): String {
        val today = SimpleDateFormat("yyyy-MM-dd", Locale.CHINA).format(Date())
        return defaultText.replace("{DATE}", today)
    }
}

enum class TargetImageFormat(val ext: String, val label: String) {
    JPEG("jpg", "JPG"),
    WEBP("webp", "WebP"),
    PNG("png", "PNG")
}

object ImagePrivacyProcessor {

    /**
     * Applies fast bulk block mosaic redaction over sensitive regions (ID numbers, phone numbers, faces).
     */
    fun applyMosaicRedaction(source: Bitmap, regions: List<Rect>, blockSize: Int = 24): Bitmap {
        val out = source.copy(Bitmap.Config.ARGB_8888, true) ?: error("内存不足，无法处理图片")
        if (regions.isEmpty()) return out
        val w = out.width
        val h = out.height
        val pixels = IntArray(w * h)
        out.getPixels(pixels, 0, w, 0, 0, w, h)
        val step = blockSize.coerceAtLeast(8)
        for (rawRect in regions) {
            val left = rawRect.left.coerceIn(0, w - 1)
            val top = rawRect.top.coerceIn(0, h - 1)
            val right = rawRect.right.coerceIn(left + 1, w)
            val bottom = rawRect.bottom.coerceIn(top + 1, h)

            var y = top
            while (y < bottom) {
                var x = left
                while (x < right) {
                    val bx1 = min(x + step, right)
                    val by1 = min(y + step, bottom)
                    var rSum = 0L; var gSum = 0L; var bSum = 0L; var count = 0
                    for (py in y until by1) {
                        val row = py * w
                        for (px in x until bx1) {
                            val c = pixels[row + px]
                            rSum += (c ushr 16) and 0xFF
                            gSum += (c ushr 8) and 0xFF
                            bSum += c and 0xFF
                            count++
                        }
                    }
                    val avg = Color.rgb((rSum / max(1, count)).toInt(), (gSum / max(1, count)).toInt(), (bSum / max(1, count)).toInt())
                    for (py in y until by1) {
                        val row = py * w
                        for (px in x until bx1) {
                            pixels[row + px] = avg
                        }
                    }
                    x += step
                }
                y += step
            }
        }
        out.setPixels(pixels, 0, w, 0, 0, w, h)
        return out
    }

    /**
     * Renders watermark across the image according to chosen style (tiled diagonal, centered stamp, or corner badge).
     */
    fun applyTiledWatermark(source: Bitmap, cfg: WatermarkConfig): Bitmap {
        val out = source.copy(Bitmap.Config.ARGB_8888, true) ?: error("内存不足，无法绘制水印")
        val content = cfg.text.trim()
        if (content.isBlank()) return out

        val canvas = Canvas(out)
        val scale = (out.width / 720f).coerceIn(0.6f, 3.2f)
        val alphaClamped = cfg.alpha.coerceIn(16, 235)
        val colorWithAlpha = Color.argb(
            alphaClamped,
            Color.red(cfg.colorRgb),
            Color.green(cfg.colorRgb),
            Color.blue(cfg.colorRgb)
        )
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = colorWithAlpha
            textSize = cfg.textSizeSp * scale
            isFakeBoldText = true
        }

        when (cfg.style) {
            WatermarkStyle.TILED -> {
                val textW = paint.measureText(content).toInt().coerceAtLeast(120)
                val stepX = textW + (cfg.spacingPx * scale).toInt().coerceAtLeast(80)
                val stepY = (paint.textSize * 3.4f).toInt().coerceAtLeast(100)

                canvas.save()
                canvas.rotate(cfg.angleDegrees, out.width / 2f, out.height / 2f)
                val diag = max(out.width, out.height) * 2
                var y = -diag / 2
                while (y < diag) {
                    var x = -diag / 2
                    while (x < diag) {
                        canvas.drawText(content, x.toFloat(), y.toFloat(), paint)
                        x += stepX
                    }
                    y += stepY
                }
                canvas.restore()
            }

            WatermarkStyle.STAMP -> {
                var textW = paint.measureText(content)
                val maxStampWidth = out.width * 0.78f
                if (textW > maxStampWidth && textW > 1f) {
                    paint.textSize = (paint.textSize * (maxStampWidth / textW)).coerceAtLeast(14f)
                    textW = paint.measureText(content)
                }
                val padX = paint.textSize * 0.85f
                val padY = paint.textSize * 0.65f
                val halfW = (textW / 2f + padX).coerceAtMost(out.width * 0.46f)
                val halfH = paint.textSize / 2f + padY
                val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                    color = colorWithAlpha
                    style = Paint.Style.STROKE
                    strokeWidth = max(2.5f, 3.2f * scale)
                }
                val innerBorder = Paint(borderPaint).apply {
                    strokeWidth = max(1.2f, 1.4f * scale)
                }
                paint.textAlign = Paint.Align.CENTER
                val fm = paint.fontMetrics
                val baselineOffset = -(fm.ascent + fm.descent) / 2f

                canvas.save()
                canvas.translate(out.width / 2f, out.height / 2f)
                canvas.rotate(cfg.angleDegrees)
                canvas.drawRect(-halfW, -halfH, halfW, halfH, borderPaint)
                val inset = 6f * scale
                canvas.drawRect(-halfW + inset, -halfH + inset, halfW - inset, halfH - inset, innerBorder)
                canvas.drawText(content, 0f, baselineOffset, paint)
                canvas.restore()
            }

            WatermarkStyle.CORNER -> {
                paint.textAlign = Paint.Align.RIGHT
                paint.setShadowLayer(6f * scale, 0f, 2f * scale, Color.argb(110, 0, 0, 0))
                val marginX = 28f * scale
                val marginY = 26f * scale
                canvas.drawText(content, out.width - marginX, out.height - marginY, paint)
            }
        }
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

        // Flatten transparent PNGs onto white before JPEG export to prevent black backgrounds
        var working = if (format == TargetImageFormat.JPEG && source.hasAlpha()) {
            Bitmap.createBitmap(source.width, source.height, Bitmap.Config.ARGB_8888).also { flat ->
                val c = Canvas(flat)
                c.drawColor(Color.WHITE)
                c.drawBitmap(source, 0f, 0f, null)
            }
        } else {
            source
        }
        var bestBytes: ByteArray? = null
        try {
            if (format == TargetImageFormat.PNG) {
                // Keep lossless PNG crisp (never crush down to 690px); cap only extreme >2048px scans
                val maxSide = max(working.width, working.height)
                if (maxSide > 2048) {
                    val ratio = 2048f / maxSide.toFloat()
                    val scaled = Bitmap.createScaledBitmap(
                        working,
                        (working.width * ratio).toInt().coerceAtLeast(1),
                        (working.height * ratio).toInt().coerceAtLeast(1),
                        true
                    )
                    if (working !== source && working !== scaled) working.recycle()
                    working = scaled
                }
                val baos = ByteArrayOutputStream()
                working.compress(compressFmt, 100, baos)
                return writeResult(baos.toByteArray(), output)
            }
            for (attempt in 0 until 5) {
                run {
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
                val maxSide = max(working.width, working.height)
                if (maxSide <= 360) break
                val factor = 0.78f
                val nextW = (working.width * factor).toInt().coerceAtLeast(1)
                val nextH = (working.height * factor).toInt().coerceAtLeast(1)
                val scaled = Bitmap.createScaledBitmap(working, nextW, nextH, true)
                if (working !== source && working !== scaled) {
                    working.recycle()
                }
                working = scaled
            }

            val fallback = ByteArrayOutputStream()
            working.compress(compressFmt, 20, fallback)
            return writeResult(fallback.toByteArray(), output)
        } finally {
            if (working !== source && !working.isRecycled) {
                working.recycle()
            }
        }
    }

    private fun writeResult(bytes: ByteArray, output: File): File {
        output.parentFile?.mkdirs()
        output.writeBytes(bytes)
        return output
    }
}
