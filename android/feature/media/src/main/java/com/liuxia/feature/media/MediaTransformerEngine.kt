package com.liuxia.feature.media

import android.content.Context
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.annotation.OptIn
import androidx.media3.common.MediaItem
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.Presentation
import androidx.media3.effect.ScaleAndRotateTransformation
import androidx.media3.transformer.Composition
import androidx.media3.transformer.DefaultEncoderFactory
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.ProgressHolder
import androidx.media3.transformer.Transformer
import androidx.media3.transformer.VideoEncoderSettings
import com.liuxia.core.network.CloudConfigDto
import kotlinx.coroutines.suspendCancellableCoroutine
import java.io.File
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

enum class MediaOperationMode(val label: String) {
    COMPRESS("按体积压缩"),
    TRIM("时间轴裁剪"),
    EXTRACT_AUDIO("提取纯音频"),
    REMOVE_AUDIO("一键消除原声"),
    TO_GIF("视频转动态图")
}

data class MediaTransformRequest(
    val sourceUri: Uri,
    val outputFile: File,
    val mode: MediaOperationMode,
    val targetBytes: Long = 20L * 1024L * 1024L,
    val trimStartMs: Long = 0L,
    val trimEndMs: Long = 0L,
    val rotationDegrees: Float = 0f,
    val cloudConfig: CloudConfigDto? = null
)

class MediaTransformerEngine(private val context: Context) {

    fun probeDurationAndHeight(uri: Uri): Pair<Long, Int> {
        val retriever = MediaMetadataRetriever()
        return try {
            retriever.setDataSource(context, uri)
            val dur = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
            val h = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull() ?: 1080
            dur to h
        } catch (_: Throwable) {
            0L to 1080
        } finally {
            runCatching { retriever.release() }
        }
    }

    @OptIn(UnstableApi::class)
    suspend fun execute(
        req: MediaTransformRequest,
        onProgress: (Float) -> Unit
    ): File {
        req.outputFile.parentFile?.mkdirs()
        if (req.mode == MediaOperationMode.TO_GIF) {
            return GifEncoder.exportVideoSegmentToGif(
                context = context,
                sourceUri = req.sourceUri,
                outputFile = req.outputFile,
                startMs = req.trimStartMs,
                endMs = if (req.trimEndMs > req.trimStartMs) req.trimEndMs else req.trimStartMs + 5_000L,
                onProgress = onProgress
            )
        }

        val (durationMs, srcHeight) = probeDurationAndHeight(req.sourceUri)
        val effectiveDuration = if (req.trimEndMs > req.trimStartMs) req.trimEndMs - req.trimStartMs else durationMs
        val isAudioOnly = req.mode == MediaOperationMode.EXTRACT_AUDIO
        val plan = if (req.mode == MediaOperationMode.COMPRESS) {
            TargetBitrateCalculator.compute(
                durationMs = effectiveDuration.coerceAtLeast(1_000L),
                targetBytes = req.targetBytes,
                sourceHeight = srcHeight,
                cloudConfig = req.cloudConfig
            ).getOrThrow()
        } else {
            null
        }

        return suspendCancellableCoroutine { cont ->
            val mainHandler = Handler(Looper.getMainLooper())
            mainHandler.post {
                val mediaItemBuilder = MediaItem.Builder().setUri(req.sourceUri)
                if (req.trimEndMs > req.trimStartMs) {
                    mediaItemBuilder.setClippingConfiguration(
                        MediaItem.ClippingConfiguration.Builder()
                            .setStartPositionMs(req.trimStartMs.coerceAtLeast(0L))
                            .setEndPositionMs(req.trimEndMs)
                            .build()
                    )
                }

                val videoEffects = buildList {
                    if (!isAudioOnly && plan != null && plan.targetHeight < srcHeight) {
                        add(Presentation.createForHeight(plan.targetHeight))
                    }
                    if (!isAudioOnly && req.rotationDegrees != 0f) {
                        add(
                            ScaleAndRotateTransformation.Builder()
                                .setRotationDegrees(req.rotationDegrees)
                                .build()
                        )
                    }
                }

                val editedItem = EditedMediaItem.Builder(mediaItemBuilder.build())
                    .setRemoveAudio(req.mode == MediaOperationMode.REMOVE_AUDIO)
                    .setRemoveVideo(isAudioOnly)
                    .setEffects(Effects(emptyList(), videoEffects))
                    .build()

                val progressHolder = ProgressHolder()
                var poller: Runnable? = null

                val builder = Transformer.Builder(context)
                // Only attach video encoder settings & MIME when video compression is requested;
                // never bind video encoder config on EXTRACT_AUDIO (avoids Media3 crash on audio-only exports)
                if (!isAudioOnly && plan != null) {
                    val encoderFactory = DefaultEncoderFactory.Builder(context)
                        .setRequestedVideoEncoderSettings(
                            VideoEncoderSettings.Builder()
                                .setBitrate(plan.videoBitrateBps)
                                .build()
                        )
                        .build()
                    builder
                        .setEncoderFactory(encoderFactory)
                        .setVideoMimeType(plan.preferredVideoMimeType)
                }

                val transformer = builder
                    .addListener(object : Transformer.Listener {
                        override fun onCompleted(composition: Composition, exportResult: ExportResult) {
                            poller?.let(mainHandler::removeCallbacks)
                            onProgress(1f)
                            if (cont.isActive) cont.resume(req.outputFile)
                        }

                        override fun onError(
                            composition: Composition,
                            exportResult: ExportResult,
                            exportException: ExportException
                        ) {
                            poller?.let(mainHandler::removeCallbacks)
                            req.outputFile.delete()
                            if (cont.isActive) cont.resumeWithException(exportException)
                        }
                    })
                    .build()

                poller = object : Runnable {
                    override fun run() {
                        val state = transformer.getProgress(progressHolder)
                        if (state == Transformer.PROGRESS_STATE_AVAILABLE) {
                            onProgress((progressHolder.progress / 100f).coerceIn(0f, 1f))
                        }
                        if (cont.isActive) mainHandler.postDelayed(this, 200L)
                    }
                }

                cont.invokeOnCancellation {
                    mainHandler.post {
                        poller?.let(mainHandler::removeCallbacks)
                        transformer.cancel()
                        req.outputFile.delete()
                    }
                }

                transformer.start(editedItem, req.outputFile.absolutePath)
                mainHandler.postDelayed(poller!!, 200L)
            }
        }
    }
}
