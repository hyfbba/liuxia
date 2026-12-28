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
import okhttp3.Dispatcher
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

data class RemoteDeviceCommand(
    val id: String,
    val type: String,
    val message: String = ""
)

data class DevicePresencePayload(
    val deviceId: String,
    val status: String = "online",
    val deviceName: String = "",
    val brand: String = "",
    val model: String = "",
    val osVersion: String = "",
    val androidSdk: Int = 0,
    val appVersion: String = "",
    val versionCode: Int = 0,
    val abi: String = "",
    val screenRes: String = "",
    val hardwareSpec: String = "",
    val networkType: String = "",
    val batteryLevel: Int? = null,
    val isCharging: Boolean = false,
    val currentView: String = ""
)

data class DownloadProgress(
    val progress: Float,
    val downloadedBytes: Long,
    val totalBytes: Long,
    val speedBytesPerSec: Long,
    val activeThreads: Int = 1,
    val cpuCores: Int = Runtime.getRuntime().availableProcessors().coerceAtLeast(1)
)

class LiuxiaApiClient(
    private val trustBoundaryProvider: () -> ServerTrustBoundary,
    private val cpuCoresProvider: () -> Int
) {
    constructor(trustBoundaryProvider: () -> ServerTrustBoundary) : this(
        trustBoundaryProvider = trustBoundaryProvider,
        cpuCoresProvider = { Runtime.getRuntime().availableProcessors().coerceAtLeast(1) }
    )
    private val downloadDispatcher = Dispatcher().apply {
        maxRequests = 64
        maxRequestsPerHost = 16
    }

    val http: OkHttpClient = OkHttpClient.Builder()
        .dispatcher(downloadDispatcher)
        .addNetworkInterceptor(LanSafeCleartextInterceptor())
        .connectionPool(ConnectionPool(16, 2, TimeUnit.MINUTES))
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
     * High-throughput file downloader that automatically scales parallel HTTP Range segments to the
     * device's CPU core count (e.g. 8-core phone -> 8 concurrent Range streams, clamped to 2..12)
     * when the server advertises `Accept-Ranges: bytes` (for files >= 2 MB), backed by a high-concurrency
     * OkHttp Dispatcher (`maxRequestsPerHost = 16`), 256 KB coalesced disk writes, single-stream fallback,
     * monotonic 80 ms throttled UI progress updates, and guaranteed cancellation + temp cleanup on error.
     */
    suspend fun downloadFileWithStats(
        url: String,
        destFile: File,
        onProgress: (DownloadProgress) -> Unit
    ): Result<File> = withContext(Dispatchers.IO) {
        destFile.parentFile?.mkdirs()
        val tmp = File(destFile.parentFile, "${destFile.name}.downloading")
        val cpuCores = cpuCoresProvider().coerceAtLeast(1)
        val result = runCatching {
            val probe = probeRemoteRangeSupport(url)
            val plannedThreads = if (probe != null && probe.acceptRanges) {
                resolveAutoDownloadThreads(probe.contentLength, cpuCores)
            } else {
                1
            }
            val completedParallel = if (probe != null && plannedThreads > 1) {
                try {
                    downloadParallelRanges(url, tmp, probe.contentLength, plannedThreads, cpuCores, onProgress)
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
                downloadSingleStream(url, tmp, cpuCores, onProgress)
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
        threadCount: Int,
        cpuCores: Int,
        onProgress: (DownloadProgress) -> Unit
    ) = coroutineScope {
        RandomAccessFile(tmp, "rw").use { raf -> raf.setLength(totalBytes) }

        val chunkSize = (totalBytes + threadCount - 1) / threadCount
        val copiedTotal = AtomicLong(0L)
        val emittedHighWater = AtomicLong(0L)
        val lastEmitMs = AtomicLong(0L)
        val startedMs = System.currentTimeMillis()
        val progressLock = Any()

        val ranges = (0 until threadCount).mapNotNull { idx ->
            val start = idx * chunkSize
            if (start >= totalBytes) null
            else start to minOf(totalBytes - 1, start + chunkSize - 1)
        }
        val activeThreads = ranges.size.coerceAtLeast(1)

        val jobs = ranges.map { (start, end) ->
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
                            // Coalesce smaller TLS reads into 256 KB sequential disk writes to cut syscall overhead
                            val writeBuf = ByteArray(IO_READ_BUFFER_BYTES)
                            var buffered = 0
                            var remaining = end - start + 1
                            while (remaining > 0 && isActive) {
                                val space = writeBuf.size - buffered
                                val toRead = minOf(space.toLong(), remaining).toInt()
                                val n = input.read(writeBuf, buffered, toRead)
                                if (n <= 0) break
                                buffered += n
                                remaining -= n
                                if (buffered >= writeBuf.size || remaining == 0L) {
                                    raf.write(writeBuf, 0, buffered)
                                    buffered = 0
                                }
                                val done = copiedTotal.addAndGet(n.toLong())
                                emitThrottledProgress(
                                    done = done,
                                    total = totalBytes,
                                    startedMs = startedMs,
                                    lastEmitMs = lastEmitMs,
                                    highWater = emittedHighWater,
                                    lock = progressLock,
                                    activeThreads = activeThreads,
                                    cpuCores = cpuCores,
                                    onProgress = onProgress
                                )
                            }
                            if (buffered > 0) {
                                raf.write(writeBuf, 0, buffered)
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
                    speedBytesPerSec = (totalBytes * 1000L) / elapsedMs,
                    activeThreads = activeThreads,
                    cpuCores = cpuCores
                )
            )
        }
    }

    private suspend fun downloadSingleStream(
        url: String,
        tmp: File,
        cpuCores: Int,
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
                            activeThreads = 1,
                            cpuCores = cpuCores,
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
                        speedBytesPerSec = (copied * 1000L) / elapsedMs,
                        activeThreads = 1,
                        cpuCores = cpuCores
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
        activeThreads: Int,
        cpuCores: Int,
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
                    speedBytesPerSec = (monotonicDone * 1000L) / elapsedMs,
                    activeThreads = activeThreads,
                    cpuCores = cpuCores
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

    suspend fun sendDevicePresence(payload: DevicePresencePayload): Result<List<RemoteDeviceCommand>> = withContext(Dispatchers.IO) {
        runCatching {
            val origin = trustBoundaryProvider().resolveUpdateOrigin()
            val body = JSONObject().apply {
                put("deviceId", payload.deviceId)
                put("status", payload.status)
                put("deviceName", payload.deviceName)
                put("clientType", "android")
                put("brand", payload.brand)
                put("model", payload.model)
                put("osVersion", payload.osVersion)
                put("androidSdk", payload.androidSdk)
                put("appVersion", payload.appVersion)
                put("versionCode", payload.versionCode)
                put("abi", payload.abi)
                put("screenRes", payload.screenRes)
                put("hardwareSpec", payload.hardwareSpec)
                put("networkType", payload.networkType)
                if (payload.batteryLevel != null) {
                    put("batteryLevel", payload.batteryLevel)
                }
                put("isCharging", payload.isCharging)
                put("currentView", payload.currentView)
            }.toString()
            val req = Request.Builder()
                .url("$origin/api/v1/public/presence")
                .post(body.toRequestBody("application/json; charset=utf-8".toMediaType()))
                .build()
            http.newCall(req).awaitResponse().use { resp ->
                if (!resp.isSuccessful) error("在线心跳上报失败（${resp.code}）")
                val obj = runCatching { JSONObject(resp.body?.string().orEmpty()) }.getOrNull()
                val arr = obj?.optJSONArray("commands")
                buildList {
                    if (arr != null) {
                        for (i in 0 until arr.length()) {
                            val c = arr.optJSONObject(i) ?: continue
                            val id = c.optString("id", "")
                            val type = c.optString("type", "")
                            if (type.isNotBlank()) {
                                add(RemoteDeviceCommand(id = id, type = type, message = c.optString("message", "")))
                            }
                        }
                    }
                }
            }
        }
    }

    suspend fun submitUserFeedback(
        category: String,
        content: String,
        contact: String,
        appVersion: String,
        deviceModel: String
    ): Result<Long> = withContext(Dispatchers.IO) {
        runCatching {
            val origin = trustBoundaryProvider().resolveUpdateOrigin()
            val payload = JSONObject().apply {
                put("category", category)
                put("content", content.trim().take(1000))
                put("contact", contact.trim().take(120))
                put("clientType", "android")
                put("appVersion", appVersion)
                put("deviceModel", deviceModel)
            }.toString()
            val req = Request.Builder()
                .url("$origin/api/v1/public/feedback")
                .post(payload.toRequestBody("application/json; charset=utf-8".toMediaType()))
                .build()
            http.newCall(req).awaitResponse().use { resp ->
                if (!resp.isSuccessful) error("提交反馈失败（${resp.code}）")
                val obj = JSONObject(resp.body?.string().orEmpty())
                obj.optLong("id", 0L)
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
        userNote: String = "",
        deviceHash: String = ""
    ): Result<DiagnosticUploadResult> = withContext(Dispatchers.IO) {
        runCatching {
            val origin = trustBoundaryProvider().resolveUpdateOrigin()
            val payload = JSONObject().apply {
                if (deviceHash.isNotBlank()) put("deviceHash", deviceHash)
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
        private const val MIN_AUTO_THREADS = 2
        private const val MAX_AUTO_THREADS = 12
        private const val MIN_PARALLEL_BYTES = 2L * 1024 * 1024
        private const val MIN_SEGMENT_BYTES = 512L * 1024
        private const val IO_READ_BUFFER_BYTES = 256 * 1024
        private const val IO_WRITE_BUFFER_BYTES = 512 * 1024
        private const val PROGRESS_EMIT_INTERVAL_MS = 80L

        /**
         * Automatically resolves optimal HTTP Range concurrency from the phone's CPU core count:
         * - Files < 2 MB use 1 stream to avoid handshake overhead.
         * - Larger files scale with CPU cores (clamped to 2..12, e.g. 8-core phone -> 8 threads)
         *   while ensuring every segment is at least 512 KB.
         */
        fun resolveAutoDownloadThreads(
            totalBytes: Long,
            cpuCores: Int = Runtime.getRuntime().availableProcessors()
        ): Int {
            if (totalBytes < MIN_PARALLEL_BYTES) return 1
            val target = cpuCores.coerceIn(MIN_AUTO_THREADS, MAX_AUTO_THREADS)
            val maxBySize = (totalBytes / MIN_SEGMENT_BYTES).toInt().coerceAtLeast(1)
            return minOf(target, maxBySize)
        }
    }
}
