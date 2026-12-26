package com.liuxia.feature.vault.ui

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import android.util.Size
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.FlashlightOff
import androidx.compose.material.icons.rounded.FlashlightOn
import androidx.compose.material.icons.rounded.PhotoLibrary
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.MultiFormatReader
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.common.HybridBinarizer
import com.liuxia.core.ui.LiuxiaColors
import com.liuxia.core.ui.LiuxiaOutlineButton
import com.liuxia.core.ui.LiuxiaPrimaryButton
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Full-screen edge-to-edge live CameraX + ZXing QR code scanner with proper lifecycle unbinding,
 * guaranteed ImageProxy closure, flash capability check, Settings fallback, and gallery picker.
 */
@Composable
fun QrCameraScannerDialog(
    onResult: (String) -> Unit,
    onPickFromGallery: () -> Unit,
    onDismiss: () -> Unit
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current

    var hasCameraPermission by remember {
        mutableStateOf(
            ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
                PackageManager.PERMISSION_GRANTED
        )
    }
    var permissionDeniedOnce by remember { mutableStateOf(false) }
    var torchEnabled by remember { mutableStateOf(false) }
    var boundCamera by remember { mutableStateOf<Camera?>(null) }
    var cameraProviderRef by remember { mutableStateOf<ProcessCameraProvider?>(null) }
    var imageAnalysisRef by remember { mutableStateOf<ImageAnalysis?>(null) }
    var cameraError by remember { mutableStateOf<String?>(null) }
    var retryTick by remember { mutableIntStateOf(0) }
    val delivered = remember { AtomicBoolean(false) }
    val disposed = remember { AtomicBoolean(false) }

    val permLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        hasCameraPermission = granted
        if (!granted) permissionDeniedOnce = true
    }

    LaunchedEffect(Unit) {
        if (!hasCameraPermission) {
            permLauncher.launch(Manifest.permission.CAMERA)
        }
    }

    // Re-check camera permission & sync torch icon when returning from background/Settings
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                torchEnabled = false
                val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
                    PackageManager.PERMISSION_GRANTED
                if (granted && !hasCameraPermission) {
                    hasCameraPermission = true
                    cameraError = null
                    retryTick++
                }
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    val analyzerExecutor = remember { Executors.newSingleThreadExecutor() }
    DisposableEffect(Unit) {
        onDispose {
            disposed.set(true)
            runCatching { imageAnalysisRef?.clearAnalyzer() }
            runCatching { boundCamera?.cameraControl?.enableTorch(false) }
            runCatching { cameraProviderRef?.unbindAll() }
            imageAnalysisRef = null
            boundCamera = null
            cameraProviderRef = null
            analyzerExecutor.shutdown()
        }
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(
            usePlatformDefaultWidth = false,
            decorFitsSystemWindows = false
        )
    ) {
        val dialogView = LocalView.current
        DisposableEffect(dialogView) {
            val win = (dialogView.parent as? DialogWindowProvider)?.window
            if (win != null) {
                WindowCompat.getInsetsController(win, dialogView).apply {
                    isAppearanceLightStatusBars = false
                    isAppearanceLightNavigationBars = false
                }
            }
            onDispose {}
        }

        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color(0xFF0D0D0C))
        ) {
            if (hasCameraPermission && cameraError == null) {
                key(retryTick) {
                    AndroidView(
                        modifier = Modifier.fillMaxSize(),
                        factory = { ctx ->
                            val previewView = PreviewView(ctx).apply {
                                scaleType = PreviewView.ScaleType.FILL_CENTER
                            }
                            val future = ProcessCameraProvider.getInstance(ctx)
                            future.addListener(
                                {
                                    if (disposed.get()) return@addListener
                                    runCatching {
                                        val provider = future.get()
                                        if (disposed.get()) return@addListener
                                        cameraProviderRef = provider
                                        val preview = Preview.Builder().build().also {
                                            it.surfaceProvider = previewView.surfaceProvider
                                        }
                                        val reader = MultiFormatReader().apply {
                                            setHints(
                                                mapOf(
                                                    DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE),
                                                    DecodeHintType.CHARACTER_SET to "UTF-8",
                                                    DecodeHintType.TRY_HARDER to true,
                                                    DecodeHintType.ALSO_INVERTED to true
                                                )
                                            )
                                        }
                                        val analysis = ImageAnalysis.Builder()
                                            .setTargetResolution(Size(960, 720))
                                            .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                                            .build()
                                        imageAnalysisRef = analysis
                                        analysis.setAnalyzer(analyzerExecutor) { proxy ->
                                            val decoded = try {
                                                if (disposed.get()) null else decodeQrFromImageProxy(proxy, reader)
                                            } catch (_: Throwable) {
                                                null
                                            } finally {
                                                runCatching { proxy.close() }
                                            }
                                            if (decoded != null && !disposed.get() && delivered.compareAndSet(false, true)) {
                                                previewView.post {
                                                    if (!disposed.get()) onResult(decoded)
                                                }
                                            }
                                        }
                                        val selector = when {
                                            provider.hasCamera(CameraSelector.DEFAULT_BACK_CAMERA) -> CameraSelector.DEFAULT_BACK_CAMERA
                                            provider.hasCamera(CameraSelector.DEFAULT_FRONT_CAMERA) -> CameraSelector.DEFAULT_FRONT_CAMERA
                                            else -> error("未检测到可用摄像头")
                                        }
                                        provider.unbindAll()
                                        boundCamera = provider.bindToLifecycle(
                                            lifecycleOwner,
                                            selector,
                                            preview,
                                            analysis
                                        )
                                    }.onFailure { err ->
                                        cameraError = err.message ?: "无法打开后置相机"
                                    }
                                },
                                ContextCompat.getMainExecutor(ctx)
                            )
                            previewView
                        }
                    )
                }
            } else {
                Column(
                    modifier = Modifier
                        .align(Alignment.Center)
                        .padding(32.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(14.dp)
                ) {
                    Text(
                        text = cameraError ?: "需要相机权限才能扫描电脑端配对二维码",
                        color = Color(0xFFFAF8F5),
                        style = MaterialTheme.typography.titleMedium
                    )
                    if (cameraError != null) {
                        LiuxiaPrimaryButton(
                            text = "重新打开相机",
                            onClick = {
                                cameraError = null
                                retryTick++
                            },
                            onDarkSurface = true
                        )
                    } else if (permissionDeniedOnce) {
                        LiuxiaPrimaryButton(
                            text = "前往系统设置开启相机权限",
                            onClick = {
                                runCatching {
                                    context.startActivity(
                                        Intent(
                                            Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                            Uri.parse("package:${context.packageName}")
                                        )
                                    )
                                }
                            },
                            onDarkSurface = true
                        )
                    } else {
                        LiuxiaPrimaryButton(
                            text = "授权相机权限",
                            onClick = { permLauncher.launch(Manifest.permission.CAMERA) },
                            onDarkSurface = true
                        )
                    }
                    LiuxiaOutlineButton(
                        text = "改从相册选取二维码",
                        icon = Icons.Rounded.PhotoLibrary,
                        onClick = {
                            onDismiss()
                            onPickFromGallery()
                        },
                        onDarkSurface = true
                    )
                }
            }

            // Top bar
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .statusBarsPadding()
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Surface(shape = CircleShape, color = Color.Black.copy(alpha = 0.48f)) {
                    IconButton(onClick = onDismiss) {
                        Icon(Icons.Rounded.Close, contentDescription = "关闭扫码", tint = Color.White)
                    }
                }
                Text(
                    text = "扫描配对二维码",
                    color = Color.White,
                    style = MaterialTheme.typography.titleMedium
                )
                val hasFlash = boundCamera?.cameraInfo?.hasFlashUnit() == true
                if (hasFlash) {
                    Surface(shape = CircleShape, color = Color.Black.copy(alpha = 0.48f)) {
                        IconButton(
                            onClick = {
                                val next = !torchEnabled
                                torchEnabled = next
                                val future = boundCamera?.cameraControl?.enableTorch(next)
                                future?.addListener(
                                    {
                                        runCatching { future.get() }.onFailure { torchEnabled = !next }
                                    },
                                    ContextCompat.getMainExecutor(context)
                                )
                            }
                        ) {
                            Icon(
                                imageVector = if (torchEnabled) Icons.Rounded.FlashlightOff else Icons.Rounded.FlashlightOn,
                                contentDescription = "切换照明",
                                tint = if (torchEnabled) LiuxiaColors.SageLight else Color.White
                            )
                        }
                    }
                } else {
                    Box(modifier = Modifier.size(48.dp))
                }
            }

            // Clean scanning reticle
            if (hasCameraPermission && cameraError == null) {
                val infinite = rememberInfiniteTransition(label = "qr_scan_beam")
                val beamRatio by infinite.animateFloat(
                    initialValue = 0f,
                    targetValue = 1f,
                    animationSpec = infiniteRepeatable(
                        animation = tween(durationMillis = 2200, easing = LinearEasing),
                        repeatMode = RepeatMode.Reverse
                    ),
                    label = "qr_beam_y"
                )

                Column(
                    modifier = Modifier.align(Alignment.Center),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(20.dp)
                ) {
                    Box(
                        modifier = Modifier
                            .size(248.dp)
                            .clip(RoundedCornerShape(26.dp))
                            .border(2.dp, Color.White.copy(alpha = 0.85f), RoundedCornerShape(26.dp))
                            .background(Color.White.copy(alpha = 0.04f))
                    ) {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp)
                                .offset(y = (18 + 210 * beamRatio).dp)
                                .height(2.5.dp)
                                .background(
                                    Brush.horizontalGradient(
                                        listOf(Color.Transparent, LiuxiaColors.SageLight, Color.Transparent)
                                    )
                                )
                        )
                    }
                    Surface(
                        shape = CircleShape,
                        color = Color.Black.copy(alpha = 0.56f)
                    ) {
                        Text(
                            text = "对准电脑网页上的流匣二维码即可自动连接",
                            color = Color.White.copy(alpha = 0.92f),
                            style = MaterialTheme.typography.bodyMedium,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp)
                        )
                    }
                }
            }

            // Bottom gallery fallback button
            Box(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .navigationBarsPadding()
                    .padding(bottom = 28.dp)
            ) {
                LiuxiaOutlineButton(
                    text = "从相册识别二维码",
                    icon = Icons.Rounded.PhotoLibrary,
                    onClick = {
                        onDismiss()
                        onPickFromGallery()
                    },
                    onDarkSurface = true
                )
            }
        }
    }
}

private fun decodeQrFromImageProxy(proxy: ImageProxy, reader: MultiFormatReader): String? {
    val plane = proxy.planes.firstOrNull() ?: return null
    val buffer = plane.buffer
    val data = ByteArray(buffer.remaining())
    buffer.get(data)
    val rowStride = plane.rowStride
    val width = proxy.width
    val height = proxy.height
    if (width <= 0 || height <= 0) return null

    val expectedSize = width * height
    val packed = if (rowStride == width && data.size >= expectedSize) {
        data
    } else {
        ByteArray(expectedSize).also { out ->
            for (y in 0 until height) {
                val srcOffset = y * rowStride
                if (srcOffset >= data.size) break
                val copyLen = minOf(width, data.size - srcOffset)
                if (copyLen > 0) System.arraycopy(data, srcOffset, out, y * width, copyLen)
            }
        }
    }
    if (packed.size < expectedSize) return null

    fun tryDecode(buf: ByteArray, w: Int, h: Int): String? = runCatching {
        val source = PlanarYUVLuminanceSource(buf, w, h, 0, 0, w, h, false)
        val bitmap = BinaryBitmap(HybridBinarizer(source))
        reader.decodeWithState(bitmap).text
    }.getOrNull().also { reader.reset() }

    tryDecode(packed, width, height)?.let { return it }

    // Rotate 90 degrees clockwise for portrait camera sensors when horizontal decode misses
    val rotated = ByteArray(expectedSize)
    for (y in 0 until height) {
        val rowOff = y * width
        for (x in 0 until width) {
            rotated[x * height + (height - 1 - y)] = packed[rowOff + x]
        }
    }
    return tryDecode(rotated, height, width)
}
