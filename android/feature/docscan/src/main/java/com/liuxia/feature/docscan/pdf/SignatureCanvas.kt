package com.liuxia.feature.docscan.pdf

import android.graphics.Bitmap
import android.graphics.Canvas as AndroidCanvas
import android.graphics.Color as AndroidColor
import android.graphics.Paint as AndroidPaint
import android.graphics.Path as AndroidPath
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp

/**
 * Paper-white signature pad that consumes ALL pointer changes immediately in the Initial pass
 * so parent HorizontalPager / LazyColumn never hijack strokes or palm touch.
 */
@Composable
fun SignatureCanvas(
    strokes: List<List<Offset>>,
    onStrokeStart: (Offset) -> Unit,
    onStrokeMove: (Offset) -> Unit,
    onCanvasSizeChanged: (IntSize) -> Unit = {},
    modifier: Modifier = Modifier
) {
    val currentOnStart by rememberUpdatedState(onStrokeStart)
    val currentOnMove by rememberUpdatedState(onStrokeMove)

    Box(
        modifier = modifier
            .fillMaxWidth()
            .height(164.dp)
            .clip(RoundedCornerShape(16.dp))
            .background(Color(0xFFFCFAF8))
            .border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(16.dp))
    ) {
        if (strokes.isEmpty()) {
            Text(
                text = "在此区域手写您的电子签名（不会误滑切页）",
                style = MaterialTheme.typography.bodyMedium,
                color = Color(0xFF7B756E),
                modifier = Modifier.align(Alignment.Center)
            )
        }
        Canvas(
            modifier = Modifier
                .fillMaxSize()
                .onSizeChanged(onCanvasSizeChanged)
                .pointerInput(Unit) {
                    awaitEachGesture {
                        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                        down.consume()
                        val w = size.width.toFloat().coerceAtLeast(1f)
                        val h = size.height.toFloat().coerceAtLeast(1f)
                        fun clamp(p: Offset) = Offset(p.x.coerceIn(0f, w), p.y.coerceIn(0f, h))
                        currentOnStart(clamp(down.position))
                        while (true) {
                            val event = awaitPointerEvent(pass = PointerEventPass.Initial)
                            event.changes.forEach { it.consume() }
                            val change = event.changes.firstOrNull { it.id == down.id } ?: break
                            if (!change.pressed) break
                            currentOnMove(clamp(change.position))
                        }
                    }
                }
        ) {
            for (stroke in strokes) {
                if (stroke.isEmpty()) continue
                if (stroke.size == 1) {
                    drawCircle(color = Color(0xFF141413), radius = 3.2f, center = stroke.first())
                    continue
                }
                val path = Path().apply {
                    moveTo(stroke.first().x, stroke.first().y)
                    for (i in 1 until stroke.size) {
                        val prev = stroke[i - 1]
                        val cur = stroke[i]
                        quadraticTo(prev.x, prev.y, (prev.x + cur.x) / 2f, (prev.y + cur.y) / 2f)
                    }
                    lineTo(stroke.last().x, stroke.last().y)
                }
                drawPath(
                    path = path,
                    color = Color(0xFF141413),
                    style = Stroke(width = 6f, cap = StrokeCap.Round, join = StrokeJoin.Round)
                )
            }
        }
    }
}

fun renderSignatureBitmap(
    strokes: List<List<Offset>>,
    sourceWidthPx: Int = 600,
    sourceHeightPx: Int = 240,
    widthPx: Int = 600,
    heightPx: Int = 240
): Bitmap {
    val srcW = sourceWidthPx.coerceAtLeast(1)
    val srcH = sourceHeightPx.coerceAtLeast(1)
    // Preserve canvas aspect ratio and fit strictly inside output bounds without vertical clipping
    val outW = widthPx.coerceAtLeast(64)
    val outH = (outW * (srcH.toFloat() / srcW.toFloat())).toInt().coerceIn(64, maxOf(heightPx, 480))
    val scale = minOf(outW.toFloat() / srcW.toFloat(), outH.toFloat() / srcH.toFloat())

    val bmp = Bitmap.createBitmap(outW, outH, Bitmap.Config.ARGB_8888)
    val canvas = AndroidCanvas(bmp)
    val paint = AndroidPaint(AndroidPaint.ANTI_ALIAS_FLAG).apply {
        color = AndroidColor.rgb(29, 29, 31)
        style = AndroidPaint.Style.STROKE
        strokeWidth = (6.5f * scale).coerceIn(4f, 10f)
        strokeCap = AndroidPaint.Cap.ROUND
        strokeJoin = AndroidPaint.Join.ROUND
    }
    val dotPaint = AndroidPaint(paint).apply { style = AndroidPaint.Style.FILL }

    for (stroke in strokes) {
        if (stroke.isEmpty()) continue
        if (stroke.size == 1) {
            val pt = stroke.first()
            canvas.drawCircle(pt.x * scale, pt.y * scale, paint.strokeWidth / 2f, dotPaint)
            continue
        }
        val path = AndroidPath().apply {
            moveTo(stroke.first().x * scale, stroke.first().y * scale)
            for (i in 1 until stroke.size) {
                lineTo(stroke[i].x * scale, stroke[i].y * scale)
            }
        }
        canvas.drawPath(path, paint)
    }
    return bmp
}
