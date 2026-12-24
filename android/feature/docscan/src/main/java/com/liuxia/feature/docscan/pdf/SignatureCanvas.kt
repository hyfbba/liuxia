package com.liuxia.feature.docscan.pdf

import android.graphics.Bitmap
import android.graphics.Canvas as AndroidCanvas
import android.graphics.Color as AndroidColor
import android.graphics.Paint as AndroidPaint
import android.graphics.Path as AndroidPath
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp

@Composable
fun SignatureCanvas(
    strokes: List<List<Offset>>,
    onStrokeStart: (Offset) -> Unit,
    onStrokeMove: (Offset) -> Unit,
    onCanvasSizeChanged: (IntSize) -> Unit = {},
    modifier: Modifier = Modifier
) {
    Box(
        modifier = modifier
            .fillMaxWidth()
            .height(164.dp)
            .clip(RoundedCornerShape(16.dp))
            .background(Color(0xFFFCFAF8))
            .border(1.dp, MaterialTheme.colorScheme.outline, RoundedCornerShape(16.dp))
    ) {
        if (strokes.isEmpty()) {
            Text(
                text = "在此区域手写您的电子签名",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.65f),
                modifier = Modifier.align(Alignment.Center)
            )
        }
        Canvas(
            modifier = Modifier
                .fillMaxSize()
                .onSizeChanged(onCanvasSizeChanged)
                .pointerInput(Unit) {
                    detectDragGestures(
                        onDragStart = { onStrokeStart(it) },
                        onDrag = { change, _ ->
                            change.consume()
                            onStrokeMove(change.position)
                        }
                    )
                }
        ) {
            for (stroke in strokes) {
                if (stroke.size < 2) continue
                val path = Path().apply {
                    moveTo(stroke.first().x, stroke.first().y)
                    for (i in 1 until stroke.size) {
                        val prev = stroke[i - 1]
                        val cur = stroke[i]
                        quadraticTo(prev.x, prev.y, (prev.x + cur.x) / 2f, (prev.y + cur.y) / 2f)
                    }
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
    val bmp = Bitmap.createBitmap(widthPx, heightPx, Bitmap.Config.ARGB_8888)
    val canvas = AndroidCanvas(bmp)
    val scaleX = widthPx.toFloat() / sourceWidthPx.coerceAtLeast(1)
    val scaleY = heightPx.toFloat() / sourceHeightPx.coerceAtLeast(1)
    val paint = AndroidPaint(AndroidPaint.ANTI_ALIAS_FLAG).apply {
        color = AndroidColor.rgb(29, 29, 31)
        style = AndroidPaint.Style.STROKE
        strokeWidth = 7f
        strokeCap = AndroidPaint.Cap.ROUND
        strokeJoin = AndroidPaint.Join.ROUND
    }
    for (stroke in strokes) {
        if (stroke.size < 2) continue
        val path = AndroidPath().apply {
            moveTo(stroke.first().x * scaleX, stroke.first().y * scaleY)
            for (i in 1 until stroke.size) {
                lineTo(stroke[i].x * scaleX, stroke[i].y * scaleY)
            }
        }
        canvas.drawPath(path, paint)
    }
    return bmp
}
