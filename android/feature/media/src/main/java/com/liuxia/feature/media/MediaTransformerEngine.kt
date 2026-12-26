package com.liuxia.feature.media

import android.content.Context
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.annotation.OptIn
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.Presentation
import androidx.media3.effect.ScaleAndRotateTransformation
import androidx.media3.transformer.Composition
import androidx.media3.transformer.DefaultEncoderFactory
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.EditedMediaItemSequence
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.ProgressHolder
import androidx.media3.transformer.Transformer
import androidx.media3.transformer.VideoEncoderSettings
import com.liuxia.core.network.CloudConfigDto
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean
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
    val sourceBytes: Long = 0L,
    val trimStartMs: Long = 0L,
    val trimEndMs: Long = 0L,
    val rotationDegrees: Float = 0f,
    val cloudConfig: CloudConfigDto? = null
)

class MediaTransformerEngine(private val context: Context) {

    private data class ProbedVideoInfo(val durationMs: Long, val displayWidth: Int, val displayHeight: Int) {
        val shortSide: Int get() = minOf(displayWidth, displayHeight).coerceAtLeast(360)
    }

    private fun probeVideoInfo(uri: Uri): ProbedVideoInfo {
        val retriever = MediaMetadataRetriever()
        return try {
            retriever.setDataSource(context, uri)
            val dur = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
            val rawW = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull() ?: 1920
            val rawH = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull() ?: 1080
            val rot = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION)?.toIntOrNull() ?: 0
            if (rot == 90 || rot == 270) {
                ProbedVideoInfo(dur, rawH.coerceAtLeast(16), rawW.coerceAtLeast(16))
            } else {
                ProbedVideoInfo(dur, rawW.coerceAtLeast(16), rawH.coerceAtLeast(16))
            }
        } catch (_: Throwable) {
            ProbedVideoInfo(0L, 1920, 1080)
        } finally {
            runCatching { retriever.release() }
        }
    }

    fun probeDurationAndHeight(uri: Uri): Pair<Long, Int> {
        val info = probeVideoInfo(uri)
        return info.durationMs to info.shortSide
    }

    @OptIn(UnstableApi::class)
    suspend fun execute(
        req: MediaTransformRequest,
        onProgress: (Float) -> Unit
    ): File {
        withContext(Dispatchers.IO) {
            req.outputFile.parentFile?.mkdirs()
        }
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

        val videoInfo = withContext(Dispatchers.IO) {
            probeVideoInfo(req.sourceUri)
        }
        val durationMs = videoInfo.durationMs
        val srcShortSide = videoInfo.shortSide
        val shouldClip = req.mode == MediaOperationMode.TRIM &&
            req.trimEndMs > req.trimStartMs &&
            (req.trimStartMs > 0L || (durationMs > 0L && req.trimEndMs < durationMs - 100L))
        if (req.mode == MediaOperationMode.TRIM && req.trimEndMs - req.trimStartMs < 200L) {
            error("裁剪片段过短，请至少保留 0.2 秒以上")
        }
        val effectiveDuration = if (shouldClip) req.trimEndMs - req.trimStartMs else durationMs
        val isAudioOnly = req.mode == MediaOperationMode.EXTRACT_AUDIO
        val plan = if (req.mode == MediaOperationMode.COMPRESS) {
            require(effectiveDuration > 0L) { "无法读取视频时长，请换一个本地视频文件" }
            TargetBitrateCalculator.compute(
                durationMs = effectiveDuration,
                targetBytes = req.targetBytes,
                sourceHeight = srcShortSide,
                cloudConfig = req.cloudConfig,
                sourceBytes = req.sourceBytes
            ).getOrThrow()
        } else {
            null
        }

        return suspendCancellableCoroutine { cont ->
            val mainHandler = Handler(Looper.getMainLooper())
            val cancelled = AtomicBoolean(false)
            mainHandler.post {
                if (cancelled.get() || !cont.isActive) return@post
                var poller: Runnable? = null
                var transformer: Transformer? = null
                try {
                    val mediaItemBuilder = MediaItem.Builder().setUri(req.sourceUri)
                    if (shouldClip) {
                        mediaItemBuilder.setClippingConfiguration(
                            MediaItem.ClippingConfiguration.Builder()
                                .setStartPositionMs(req.trimStartMs.coerceAtLeast(0L))
                                .setEndPositionMs(req.trimEndMs)
                                .build()
                        )
                    }

                    val videoEffects = buildList {
                        // Always attach Presentation in COMPRESS mode so Media3 forces real hardware
                        // re-encoding at `plan.videoBitrateBps` instead of transmuxing unchanged!
                        if (!isAudioOnly && plan != null) {
                            val scale = minOf(1.0, plan.targetHeight.toDouble() / srcShortSide.toDouble())
                            val outW = ((videoInfo.displayWidth * scale).toInt() and 0x7FFFFFFE).coerceAtLeast(16)
                            val outH = ((videoInfo.displayHeight * scale).toInt() and 0x7FFFFFFE).coerceAtLeast(16)
                            add(Presentation.createForWidthAndHeight(outW, outH, Presentation.LAYOUT_SCALE_TO_FIT))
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
                    val builder = Transformer.Builder(context)
                    if (isAudioOnly) {
                        // Force AAC so WebM/MKV Opus/Vorbis audio muxes cleanly into .m4a
                        builder.setAudioMimeType(MimeTypes.AUDIO_AAC)
                    } else if (plan != null) {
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
                            .setAudioMimeType(MimeTypes.AUDIO_AAC)
                    } else if (req.mode == MediaOperationMode.TRIM) {
                        // Ensure WebM/MKV Opus/Vorbis audio transcodes cleanly to AAC for MP4 output
                        builder.setAudioMimeType(MimeTypes.AUDIO_AAC)
                    }

                    val builtTransformer = builder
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
                                runCatching { req.outputFile.delete() }
                                val friendly = if (isAudioOnly &&
                                    (exportException.message?.contains("audio", ignoreCase = true) == true ||
                                        exportException.errorCode == ExportException.ERROR_CODE_MUXING_FAILED)
                                ) {
                                    IllegalStateException("该视频不含可提取的音轨或格式不支持", exportException)
                                } else {
                                    exportException
                                }
                                if (cont.isActive) cont.resumeWithException(friendly)
                            }
                        })
                        .build()
                    transformer = builtTransformer

                    poller = object : Runnable {
                        override fun run() {
                            if (cancelled.get() || !cont.isActive) return
                            val state = runCatching { builtTransformer.getProgress(progressHolder) }
                                .getOrDefault(Transformer.PROGRESS_STATE_NOT_STARTED)
                            if (state == Transformer.PROGRESS_STATE_AVAILABLE) {
                                onProgress((progressHolder.progress / 100f).coerceIn(0f, 1f))
                            }
                            if (!cancelled.get() && cont.isActive) {
                                mainHandler.postDelayed(this, 200L)
                            }
                        }
                    }

                    cont.invokeOnCancellation {
                        cancelled.set(true)
                        mainHandler.post {
                            poller?.let(mainHandler::removeCallbacks)
                            runCatching { builtTransformer.cancel() }
                            runCatching { req.outputFile.delete() }
                        }
                    }

                    if (cancelled.get() || !cont.isActive) {
                        runCatching { builtTransformer.cancel() }
                        runCatching { req.outputFile.delete() }
                        return@post
                    }

                    // Tone-map 10-bit HDR / HLG / Dolby Vision to SDR via OpenGL when outputting H.264/SDR so modern flagship videos never throw ExportException
                    if (!isAudioOnly) {
                        val composition = Composition.Builder(
                            EditedMediaItemSequence.Builder(editedItem).build()
                        ).setHdrMode(Composition.HDR_MODE_TONE_MAP_HDR_TO_SDR_USING_OPEN_GL).build()
                        builtTransformer.start(composition, req.outputFile.absolutePath)
                    } else {
                        builtTransformer.start(editedItem, req.outputFile.absolutePath)
                    }
                    mainHandler.postDelayed(poller!!, 200L)
                } catch (t: Throwable) {
                    poller?.let(mainHandler::removeCallbacks)
                    runCatching { transformer?.cancel() }
                    runCatching { req.outputFile.delete() }
                    if (cont.isActive) cont.resumeWithException(t)
                }
            }
        }
    }
}
