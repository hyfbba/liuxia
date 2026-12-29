package com.liuxia.core.network

import okhttp3.Interceptor
import okhttp3.Response
import org.json.JSONObject
import java.io.IOException
import java.net.URI

data class TransferQrTarget(
    val origin: String,
    val pairCode: String
)

/**
 * Runtime OkHttp transport guard enforcing HTTPS/WSS for all public internet hosts while
 * permitting cleartext HTTP/WS exclusively for loopback and RFC1918 private LAN addresses.
 * Also blocks public-host redirects pointing into private/loopback networks (SSRF protection).
 */
class LanSafeCleartextInterceptor : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val req = chain.request()
        val url = req.url
        if (!url.isHttps && !ServerTrustBoundary.isCleartextHostAllowed(url.host)) {
            throw IOException("安全拦截：公网地址仅允许 HTTPS/WSS 加密连接（${url.host}）")
        }
        val resp = chain.proceed(req)
        if (resp.isRedirect && !ServerTrustBoundary.isPrivateOrSensitiveRedirectHost(url.host)) {
            val loc = resp.header("Location")
            if (!loc.isNullOrBlank()) {
                val target = url.resolve(loc)
                if (target != null && ServerTrustBoundary.isPrivateOrSensitiveRedirectHost(target.host)) {
                    resp.close()
                    throw IOException("安全拦截：禁止公网地址重定向到内网或敏感地址（${target.host}）")
                }
            }
        }
        return resp
    }
}

/**
 * Enforces strict origin separation so scanning an external transfer QR code or switching
 * transfer servers NEVER silently hijacks official APK update, resource pack, or cloud-config origins.
 */
class ServerTrustBoundary(
    officialOrigin: String,
    private var userCustomTransferOrigin: String? = null,
    private var explicitCustomUpdateOrigin: String? = null
) {
    private val normalizedOfficialOrigin: String = normalizeOrigin(officialOrigin)

    fun parseTransferQr(rawPayload: String): Result<TransferQrTarget> {
        return runCatching {
            val trimmed = rawPayload.trim()
            val obj = JSONObject(trimmed)
            val code = obj.optString("code", "").trim()
            require(code.length == 6 && code.all { it.isDigit() }) { "配对码格式无效" }

            val rawOrigin = obj.optString("origin", "").trim()
            val origin = if (rawOrigin.isEmpty()) normalizedOfficialOrigin else validateOrigin(rawOrigin)
            TransferQrTarget(origin = origin, pairCode = code)
        }
    }

    fun resolveTransferOrigin(sessionOverride: String? = null): String {
        val candidate = sessionOverride?.takeIf { it.isNotBlank() }
            ?: userCustomTransferOrigin?.takeIf { it.isNotBlank() }
            ?: normalizedOfficialOrigin
        return validateOrigin(candidate)
    }

    fun resolveUpdateOrigin(): String {
        val custom = explicitCustomUpdateOrigin?.takeIf { it.isNotBlank() }
        return if (custom != null) validateOrigin(custom) else normalizedOfficialOrigin
    }

    fun resolveResourceOrigin(): String = resolveUpdateOrigin()

    fun resolveCloudConfigOrigin(): String = resolveUpdateOrigin()

    fun setCustomTransferOrigin(origin: String?) {
        userCustomTransferOrigin = origin?.takeIf { it.isNotBlank() }?.let(::validateOrigin)
    }

    fun setExplicitCustomUpdateOrigin(origin: String?) {
        explicitCustomUpdateOrigin = origin?.takeIf { it.isNotBlank() }?.let(::validateOrigin)
    }

    fun isCleartextAllowed(host: String): Boolean = isCleartextHostAllowed(host)

    private fun validateOrigin(raw: String): String {
        val uri = URI(raw.trim())
        val scheme = uri.scheme?.lowercase() ?: throw IllegalArgumentException("缺少协议头")
        val host = uri.host ?: throw IllegalArgumentException("服务器地址缺少主机名")
        when (scheme) {
            "https" -> Unit
            "http" -> require(isCleartextAllowed(host)) { "公网服务器仅允许 HTTPS 安全连接" }
            else -> throw IllegalArgumentException("不支持的协议：$scheme")
        }
        val portPart = if (uri.port != -1) ":${uri.port}" else ""
        return "$scheme://$host$portPart"
    }

    private fun normalizeOrigin(raw: String): String = raw.trim().trimEnd('/')

    companion object {
        fun isCleartextHostAllowed(host: String): Boolean {
            val h = host.trim().lowercase().removeSurrounding("[", "]")
            if (h == "localhost" || h == "127.0.0.1" || h == "::1") return true
            val parts = h.split('.')
            if (parts.size != 4) return false
            val octets = parts.map { it.toIntOrNull() ?: return false }
            if (octets.any { it !in 0..255 }) return false
            return when {
                octets[0] == 10 -> true
                octets[0] == 192 && octets[1] == 168 -> true
                octets[0] == 172 && octets[1] in 16..31 -> true
                else -> false
            }
        }

        /**
         * Defense-in-depth SSRF redirect filter: rejects loopback, RFC1918 LAN, link-local / cloud metadata
         * (169.254.0.0/16, 100.64.0.0/10 including Aliyun 100.100.100.200), unspecified (0.0.0.0 / ::),
         * and IPv6 link-local (fe80::) or unique-local (fc00::/fd00::) hosts.
         */
        fun isPrivateOrSensitiveRedirectHost(host: String): Boolean {
            if (isCleartextHostAllowed(host)) return true
            val h = host.trim().lowercase().removeSurrounding("[", "]")
            if (h.isEmpty() || h == "::" || h.endsWith(".local") || h.endsWith(".internal")) return true
            if (h.startsWith("fe80:") || h.startsWith("fe9") || h.startsWith("fea") || h.startsWith("feb") ||
                h.startsWith("fc") || h.startsWith("fd")
            ) {
                return true
            }
            val parts = h.split('.')
            if (parts.size == 4) {
                val octets = parts.map { it.toIntOrNull() ?: return false }
                if (octets.any { it !in 0..255 }) return false
                return when {
                    octets[0] == 0 -> true
                    octets[0] == 127 -> true
                    octets[0] == 169 && octets[1] == 254 -> true
                    octets[0] == 100 && octets[1] in 64..127 -> true
                    else -> false
                }
            }
            return false
        }
    }
}
