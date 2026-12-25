package com.liuxia.core.network

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.File
import java.net.URLEncoder
import java.util.concurrent.TimeUnit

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
    val maxVideoHeight: Int?
)

data class AnnouncementDto(
    val id: Long,
    val title: String,
    val content: String,
    val level: String
)

data class DiagnosticUploadResult(
    val reportId: Long,
    val fingerprint: String,
    val category: String,
    val severity: String,
    val diagnosisSummary: String,
    val suggestedFix: String
)

class LiuxiaApiClient(
    private val trustBoundaryProvider: () -> ServerTrustBoundary
) {
    val http: OkHttpClient = OkHttpClient.Builder()
        .addInterceptor(LanSafeCleartextInterceptor())
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .build()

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
            http.newCall(req).execute().use { resp ->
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
            http.newCall(req).execute().use { resp ->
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
                http.newCall(req).execute().use { resp ->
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
                        maxVideoHeight = if (cfg.has("maxVideoHeight")) cfg.optInt("maxVideoHeight") else null
                    )
                }
            }
        }

    suspend fun downloadFileWithProgress(
        url: String,
        destFile: File,
        onProgress: (Float) -> Unit
    ): Result<File> = withContext(Dispatchers.IO) {
        runCatching {
            val req = Request.Builder().url(url).get().build()
            http.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) error("下载失败（${resp.code}）")
                val body = resp.body ?: error("响应体为空")
                val total = body.contentLength()
                destFile.parentFile?.mkdirs()
                val tmp = File(destFile.parentFile, "${destFile.name}.downloading")
                body.byteStream().use { input ->
                    tmp.outputStream().use { output ->
                        val buf = ByteArray(64 * 1024)
                        var copied = 0L
                        while (true) {
                            val n = input.read(buf)
                            if (n <= 0) break
                            output.write(buf, 0, n)
                            copied += n
                            if (total > 0L) onProgress((copied.toFloat() / total).coerceIn(0f, 1f))
                        }
                    }
                }
                if (destFile.exists()) destFile.delete()
                if (!tmp.renameTo(destFile)) {
                    tmp.copyTo(destFile, overwrite = true)
                    tmp.delete()
                }
                destFile
            }
        }
    }

    suspend fun fetchActiveAnnouncements(): Result<List<AnnouncementDto>> = withContext(Dispatchers.IO) {
        runCatching {
            val origin = trustBoundaryProvider().resolveCloudConfigOrigin()
            val req = Request.Builder().url("$origin/api/v1/client/announcements").get().build()
            http.newCall(req).execute().use { resp ->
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
                                level = o.optString("level", "info")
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
                put("userNote", userNote.take(800))
                put("stackTrace", PiiScrubber.scrubStackTrace(rawStackTrace))
                put("durationMs", durationMs)
            }.toString()
            val req = Request.Builder()
                .url("$origin/api/v1/client/telemetry")
                .post(payload.toRequestBody("application/json; charset=utf-8".toMediaType()))
                .build()
            http.newCall(req).execute().use { resp ->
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
}
