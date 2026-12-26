package com.liuxia.core.network

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.isActive
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.Callback
import okhttp3.ConnectionPool
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONObject
import java.io.BufferedOutputStream
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.net.URLEncoder
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

data class ReleaseDto(
    val id: Long,
    val versionName: String,
    val versionCode: Int,
    val abi: String,
    val fileSize: Long,
    val sha256: String,
    val changelog: String,
    val forceUpdate: Boolean,
    val downloadUrl: String
)

data class ResourcePackDto(
    val packKey: String,
    val name: String,
    val category: String,
    val version: String,
    val fileSize: Long,
    val sha256: String,
    val downloadUrl: String
)

data class CloudConfigDto(
    val matchedRules: List<String>,
    val disableHevcHardware: Boolean,
    val maxVideoHeight: Int?,
    val lowPowerGlass: Boolean = false
)

data class AnnouncementDto(
    val id: Long,
    val title: String,
    val content: String,
    val level: String,
    val targetVersion: String = "",
    val updatedAt: String = ""
) {
    val signature: String get() = "$id:${updatedAt.ifBlank { "$title|$content" }}"
}

data class DiagnosticUploadResult(
    val reportId: Long,
    val fingerprint: String,
    val category: String,
    val severity: String,
    val diagnosisSummary: String,
    val suggestedFix: String
)

data class DownloadProgress(
    val progress: Float,
    val downloadedBytes: Long,
    val totalBytes: Long,
    val speedBytesPerSec: Long
)

class LiuxiaApiClient(
    private val trustBoundaryProvider: () -> ServerTrustBoundary
) {
    val http: OkHttpClient = OkHttpClient.Builder()
        .addNetworkInterceptor(LanSafeCleartextInterceptor())
        .connectionPool(ConnectionPool(8, 2, TimeUnit.MINUTES))
        .connectTimeout(12, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .build()

    private suspend fun Call.awaitResponse(): Response = suspendCancellableCoroutine { cont ->
        cont.invokeOnCancellation { runCatching { cancel() } }
        enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                if (!cont.isCancelled) cont.resumeWithException(e)
            }
            override fun onResponse(call: Call, response: Response) {
                if (cont.isCancelled) {
                    response.close()
                } else {
                    cont.resume(response)
                }
            }
        })
    }

    suspend fun checkUpdate(
        versionCode: Int,
        deviceHash: String,
        model: String,
        sdk: Int,
        abi: String,
        channel: String = "stable"
    ): Result<ReleaseDto?> = withContext(Dispatchers.IO) {
        runCatching {
            val origin = trustBoundaryProvider().resolveUpdateOrigin()
            val url = "$origin/api/v1/client/check-update?" +
                "versionCode=$versionCode&deviceHash=${enc(deviceHash)}&model=${enc(model)}" +
                "&sdk=$sdk&abi=${enc(abi)}&channel=${enc(channel)}"
            val req = Request.Builder().url(url).get().build()
            http.newCall(req).awaitResponse().use { resp ->
                if (!resp.isSuccessful) error("检查更新失败（${resp.code}）")
                val body = JSONObject(resp.body?.string().orEmpty())
                if (!body.optBoolean("hasUpdate", false)) return@use null
                val r = body.getJSONObject("release")
                ReleaseDto(
                    id = r.getLong("id"),
                    versionName = r.getString("versionName"),
                    versionCode = r.getInt("versionCode"),
                    abi = r.optString("abi", abi),
                    fileSize = r.getLong("fileSize"),
                    sha256 = r.getString("sha256"),
                    changelog = r.optString("changelog", ""),
                    forceUpdate = r.optBoolean("forceUpdate", false),
                    downloadUrl = resolveUrl(origin, r.getString("downloadUrl"))
                )
            }
        }
    }

    suspend fun listResources(): Result<List<ResourcePackDto>> = withContext(Dispatchers.IO) {
        runCatching {
            val origin = trustBoundaryProvider().resolveResourceOrigin()
            val req = Request.Builder().url("$origin/api/v1/client/resources").get().build()
            http.newCall(req).awaitResponse().use { resp ->
                if (!resp.isSuccessful) error("获取资源列表失败（${resp.code}）")
                val arr = JSONObject(resp.body?.string().orEmpty()).optJSONArray("resources")
                val out = mutableListOf<ResourcePackDto>()
                if (arr != null) {
                    for (i in 0 until arr.length()) {
                        val o = arr.getJSONObject(i)
                        out.add(
                            ResourcePackDto(
                                packKey = o.getString("packKey"),
                                name = o.getString("name"),
                                category = o.optString("category", "ocr"),
                                version = o.optString("version", "1.0.0"),
                                fileSize = o.getLong("fileSize"),
                                sha256 = o.getString("sha256"),
                                downloadUrl = resolveUrl(origin, o.getString("downloadUrl"))
                            )
                        )
                    }
                }
                out
            }
        }
    }

    suspend fun fetchCloudConfig(brand: String, model: String, sdk: Int): Result<CloudConfigDto> =
        withContext(Dispatchers.IO) {
            runCatching {
                val origin = trustBoundaryProvider().resolveCloudConfigOrigin()
                val url = "$origin/api/v1/client/cloud-config?brand=${enc(brand)}&model=${enc(model)}&sdk=$sdk"
                val req = Request.Builder().url(url).get().build()
                http.newCall(req).awaitResponse().use { resp ->
                    if (!resp.isSuccessful) error("拉取云控配置失败（${resp.code}）")
                    val root = JSONObject(resp.body?.string().orEmpty())
                    val rulesArr = root.optJSONArray("matchedRules")
                    val rules = buildList {
                        if (rulesArr != null) {
                            for (i in 0 until rulesArr.length()) add(rulesArr.getString(i))
                        }
                    }
                    val cfg = root.optJSONObject("config") ?: JSONObject()
                    CloudConfigDto(
                        matchedRules = rules,
                        disableHevcHardware = cfg.optBoolean("disableHevcHardware", false),
                        maxVideoHeight = if (!cfg.isNull("maxVideoHeight")) cfg.optInt("maxVideoHeight").takeIf { it > 0 } else null,
                        lowPowerGlass = cfg.optBoolean("lowPowerGlass", false)
                    )
                }
            }
        }

    suspend fun downloadFileWithProgress(
        url: String,
        destFile: File,
        onProgress: (Float) -> Unit
    ): Result<File> = downloadFileWithStats(url, destFile) { onProgress(it.progress) }

    /**
     * High-throughput file downloader using 4-way parallel HTTP Range segments when the server
     * advertises `Accept-Ranges: bytes` (for files >= 2 MB), with automatic single-stream
     * 512 KB buffered fallback, monotonic throttled 80 ms UI progress updates, and guaranteed
     * cancellation + temp cleanup on error.
     */
    suspend fun downloadFileWithStats(
        url: String,
        destFile: File,
        onProgress: (DownloadProgress) -> Unit
    ): Result<File> = withContext(Dispatchers.IO) {
        destFile.parentFile?.mkdirs()
        val tmp = File(destFile.parentFile, "${destFile.name}.downloading")
        val result = runCatching {
            val probe = probeRemoteRangeSupport(url)
            val completedParallel = if (probe != null && probe.acceptRanges && probe.contentLength >= MIN_PARALLEL_BYTES) {
                try {
                    downloadParallelRanges(url, tmp, probe.contentLength, onProgress)
                    true
                } catch (ce: CancellationException) {
                    tmp.delete()
                    throw ce
                } catch (_: Throwable) {
                    tmp.delete()
                    false
                }
            } else {
                false
            }

            if (!completedParallel) {
                downloadSingleStream(url, tmp, onProgress)
            }

            if (destFile.exists()) destFile.delete()
            if (!tmp.renameTo(destFile)) {
                tmp.copyTo(destFile, overwrite = true)
                tmp.delete()
            }
            destFile
        }
        if (result.isFailure) {
            runCatching { tmp.delete() }
        }
        result
    }

    private data class HeadProbe(val contentLength: Long, val acceptRanges: Boolean)

    private suspend fun probeRemoteRangeSupport(url: String): HeadProbe? = runCatching {
        val req = Request.Builder()
            .url(url)
            .head()
            .header("Accept-Encoding", "identity")
            .build()
        http.newCall(req).awaitResponse().use { resp ->
            if (!resp.isSuccessful) return@use null
            val len = resp.header("Content-Length")?.toLongOrNull() ?: -1L
            val acceptRanges = resp.header("Accept-Ranges")?.contains("bytes", ignoreCase = true) == true
            if (len > 0L) HeadProbe(len, acceptRanges) else null
        }
    }.getOrNull()

    private suspend fun downloadParallelRanges(
        url: String,
        tmp: File,
        totalBytes: Long,
        onProgress: (DownloadProgress) -> Unit
    ) = coroutineScope {
        RandomAccessFile(tmp, "rw").use { raf -> raf.setLength(totalBytes) }

        val chunkSize = (totalBytes + PARALLEL_SEGMENTS - 1) / PARALLEL_SEGMENTS
        val copiedTotal = AtomicLong(0L)
        val emittedHighWater = AtomicLong(0L)
        val lastEmitMs = AtomicLong(0L)
        val startedMs = System.currentTimeMillis()
        val progressLock = Any()

        val jobs = (0 until PARALLEL_SEGMENTS).mapNotNull { idx ->
            val start = idx * chunkSize
            if (start >= totalBytes) return@mapNotNull null
            val end = minOf(totalBytes - 1, start + chunkSize - 1)
            async(Dispatchers.IO) {
                val req = Request.Builder()
                    .url(url)
                    .get()
                    .header("Range", "bytes=$start-$end")
                    .header("Accept-Encoding", "identity")
                    .build()
                http.newCall(req).awaitResponse().use { resp ->
                    if (resp.code != 206) error("服务器未返回分段响应（${resp.code}）")
                    val body = resp.body ?: error("分段响应体为空")
                    RandomAccessFile(tmp, "rw").use { raf ->
                        raf.seek(start)
                        body.byteStream().use { input ->
                            val buf = ByteArray(IO_READ_BUFFER_BYTES)
                            var remaining = end - start + 1
                            while (remaining > 0 && isActive) {
                                val toRead = minOf(buf.size.toLong(), remaining).toInt()
                                val n = input.read(buf, 0, toRead)
                                if (n <= 0) break
                                raf.write(buf, 0, n)
                                remaining -= n
                                val done = copiedTotal.addAndGet(n.toLong())
                                emitThrottledProgress(
                                    done = done,
                                    total = totalBytes,
                                    startedMs = startedMs,
                                    lastEmitMs = lastEmitMs,
                                    highWater = emittedHighWater,
                                    lock = progressLock,
                                    onProgress = onProgress
                                )
                            }
                            if (!isActive) throw CancellationException("下载已取消")
                            if (remaining != 0L) error("分段下载提前中断")
                        }
                    }
                }
            }
        }
        jobs.awaitAll()
        val elapsedMs = maxOf(1L, System.currentTimeMillis() - startedMs)
        synchronized(progressLock) {
            onProgress(
                DownloadProgress(
                    progress = 1f,
                    downloadedBytes = totalBytes,
                    totalBytes = totalBytes,
                    speedBytesPerSec = (totalBytes * 1000L) / elapsedMs
                )
            )
        }
    }

    private suspend fun downloadSingleStream(
        url: String,
        tmp: File,
        onProgress: (DownloadProgress) -> Unit
    ) = coroutineScope {
        val req = Request.Builder()
            .url(url)
            .get()
            .header("Accept-Encoding", "identity")
            .build()
        http.newCall(req).awaitResponse().use { resp ->
            if (!resp.isSuccessful) error("下载失败（${resp.code}）")
            val body = resp.body ?: error("响应体为空")
            val total = body.contentLength()
            val startedMs = System.currentTimeMillis()
            val lastEmitMs = AtomicLong(0L)
            val highWater = AtomicLong(0L)
            val progressLock = Any()
            var copied = 0L
            body.byteStream().use { input ->
                BufferedOutputStream(tmp.outputStream(), IO_WRITE_BUFFER_BYTES).use { output ->
                    val buf = ByteArray(IO_READ_BUFFER_BYTES)
                    while (isActive) {
                        val n = input.read(buf)
                        if (n <= 0) break
                        output.write(buf, 0, n)
                        copied += n
                        emitThrottledProgress(
                            done = copied,
                            total = total,
                            startedMs = startedMs,
                            lastEmitMs = lastEmitMs,
                            highWater = highWater,
                            lock = progressLock,
                            onProgress = onProgress
                        )
                    }
                    if (!isActive) throw CancellationException("下载已取消")
                    output.flush()
                }
            }
            val elapsedMs = maxOf(1L, System.currentTimeMillis() - startedMs)
            val finalTotal = if (total > 0L) total else copied
            synchronized(progressLock) {
                onProgress(
                    DownloadProgress(
                        progress = 1f,
                        downloadedBytes = copied,
                        totalBytes = finalTotal,
                        speedBytesPerSec = (copied * 1000L) / elapsedMs
                    )
                )
            }
        }
    }

    private fun emitThrottledProgress(
        done: Long,
        total: Long,
        startedMs: Long,
        lastEmitMs: AtomicLong,
        highWater: AtomicLong,
        lock: Any,
        onProgress: (DownloadProgress) -> Unit
    ) {
        val now = System.currentTimeMillis()
        val prev = lastEmitMs.get()
        if ((total <= 0L || done < total) && now - prev < PROGRESS_EMIT_INTERVAL_MS) return
        synchronized(lock) {
            if ((total <= 0L || done < total) && now - lastEmitMs.get() < PROGRESS_EMIT_INTERVAL_MS) return
            val monotonicDone = maxOf(done, highWater.get())
            highWater.set(monotonicDone)
            lastEmitMs.set(now)
            val elapsedMs = maxOf(50L, now - startedMs)
            val progressRatio = if (total > 0L) {
                (monotonicDone.toFloat() / total).coerceIn(0f, 1f)
            } else {
                0f
            }
            onProgress(
                DownloadProgress(
                    progress = progressRatio,
                    downloadedBytes = monotonicDone,
                    totalBytes = if (total > 0L) total else 0L,
                    speedBytesPerSec = (monotonicDone * 1000L) / elapsedMs
                )
            )
        }
    }

    suspend fun fetchActiveAnnouncements(appVersion: String = ""): Result<List<AnnouncementDto>> = withContext(Dispatchers.IO) {
        runCatching {
            val origin = trustBoundaryProvider().resolveCloudConfigOrigin()
            val query = if (appVersion.isNotBlank()) "?version=${enc(appVersion)}" else ""
            val req = Request.Builder().url("$origin/api/v1/client/announcements$query").get().build()
            http.newCall(req).awaitResponse().use { resp ->
                if (!resp.isSuccessful) error("拉取公告失败（${resp.code}）")
                val arr = JSONObject(resp.body?.string().orEmpty()).optJSONArray("announcements")
                val out = mutableListOf<AnnouncementDto>()
                if (arr != null) {
                    for (i in 0 until arr.length()) {
                        val o = arr.getJSONObject(i)
                        out.add(
                            AnnouncementDto(
                                id = o.getLong("id"),
                                title = o.optString("title", ""),
                                content = o.optString("content", ""),
                                level = o.optString("level", "info"),
                                targetVersion = o.optString("targetVersion", ""),
                                updatedAt = o.optString("updatedAt", o.optString("createdAt", ""))
                            )
                        )
                    }
                }
                out
            }
        }
    }

    suspend fun submitOptInTelemetry(
        appVersion: String,
        versionCode: Int,
        brand: String,
        model: String,
        sdk: Int,
        module: String,
        errorType: String,
        rawStackTrace: String,
        durationMs: Long,
        severity: String = "error",
        userNote: String = ""
    ): Result<DiagnosticUploadResult> = withContext(Dispatchers.IO) {
        runCatching {
            val origin = trustBoundaryProvider().resolveUpdateOrigin()
            val payload = JSONObject().apply {
                put("appVersion", appVersion)
                put("versionCode", versionCode)
                put("deviceBrand", brand)
                put("deviceModel", model)
                put("androidSdk", sdk)
                put("module", module)
                put("errorType", errorType)
                put("severity", severity)
                put("userNote", PiiScrubber.scrubStackTrace(userNote).take(800))
                put("stackTrace", PiiScrubber.scrubStackTrace(rawStackTrace))
                put("durationMs", durationMs)
            }.toString()
            val req = Request.Builder()
                .url("$origin/api/v1/client/telemetry")
                .post(payload.toRequestBody("application/json; charset=utf-8".toMediaType()))
                .build()
            http.newCall(req).awaitResponse().use { resp ->
                if (!resp.isSuccessful) error("上报诊断失败（${resp.code}）")
                val body = JSONObject(resp.body?.string().orEmpty())
                DiagnosticUploadResult(
                    reportId = body.optLong("reportId", 0L),
                    fingerprint = body.optString("fingerprint", ""),
                    category = body.optString("category", "已收录"),
                    severity = body.optString("severity", severity),
                    diagnosisSummary = body.optString("diagnosisSummary", "服务端已完成日志解析归档"),
                    suggestedFix = body.optString("suggestedFix", "")
                )
            }
        }
    }

    private fun enc(v: String): String = URLEncoder.encode(v, "UTF-8")

    private fun resolveUrl(origin: String, pathOrUrl: String): String {
        return if (pathOrUrl.startsWith("http://") || pathOrUrl.startsWith("https://")) {
            pathOrUrl
        } else {
            origin.trimEnd('/') + "/" + pathOrUrl.trimStart('/')
        }
    }

    companion object {
        private const val PARALLEL_SEGMENTS = 4
        private const val MIN_PARALLEL_BYTES = 2L * 1024 * 1024
        private const val IO_READ_BUFFER_BYTES = 256 * 1024
        private const val IO_WRITE_BUFFER_BYTES = 512 * 1024
        private const val PROGRESS_EMIT_INTERVAL_MS = 80L
    }
}
