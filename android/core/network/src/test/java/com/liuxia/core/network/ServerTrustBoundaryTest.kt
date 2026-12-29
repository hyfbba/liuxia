package com.liuxia.core.network

import okhttp3.OkHttpClient
import okhttp3.Request
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

class ServerTrustBoundaryTest {

    @Test
    fun scanningThirdPartyHttpsQrOnlyChangesTransferOriginAndNeverHijacksUpdates() {
        val boundary = ServerTrustBoundary(officialOrigin = "https://official.liuxia.cn")
        val qrJson = """{"v":1,"origin":"https://selfhost.friend.org","code":"654321"}"""

        val parsed = boundary.parseTransferQr(qrJson)
        assertTrue(parsed.isSuccess)
        val target = parsed.getOrThrow()
        assertEquals("https://selfhost.friend.org", target.origin)
        assertEquals("654321", target.pairCode)

        // Transfer session uses the QR origin
        assertEquals("https://selfhost.friend.org", boundary.resolveTransferOrigin(sessionOverride = target.origin))
        // Update, resources, and cloud-config MUST remain pinned to official origin!
        assertEquals("https://official.liuxia.cn", boundary.resolveUpdateOrigin())
        assertEquals("https://official.liuxia.cn", boundary.resolveResourceOrigin())
    }

    @Test
    fun rejectsPublicCleartextHttpQrButAllowsRfc1918LanAndLocalhost() {
        val boundary = ServerTrustBoundary(officialOrigin = "https://official.liuxia.cn")

        val evilQr = """{"v":1,"origin":"http://evil.public.example","code":"123456"}"""
        assertTrue("public http origin must be rejected", boundary.parseTransferQr(evilQr).isFailure)

        val lanQr = """{"v":1,"origin":"http://192.168.1.25:8080","code":"123456"}"""
        assertTrue("RFC1918 LAN http origin must be allowed", boundary.parseTransferQr(lanQr).isSuccess)

        assertTrue(boundary.isCleartextAllowed("192.168.0.10"))
        assertTrue(boundary.isCleartextAllowed("10.0.2.2"))
        assertTrue(boundary.isCleartextAllowed("172.16.5.9"))
        assertTrue(boundary.isCleartextAllowed("127.0.0.1"))
        assertTrue(boundary.isCleartextAllowed("localhost"))
        assertFalse(boundary.isCleartextAllowed("evil.public.example"))
        assertFalse(boundary.isCleartextAllowed("172.32.0.1"))
    }

    @Test
    fun piiScrubberRemovesLocalFilePathsPhonesAndEmails() {
        val raw = """
            java.io.IOException: Failed at /storage/emulated/0/Download/私密简历_张三_13800138000.pdf
            Contact: zhangsan@example.com from /data/user/0/com.liuxia.app/files/secret.txt
        """.trimIndent()

        val scrubbed = PiiScrubber.scrubStackTrace(raw)
        assertFalse(scrubbed.contains("私密简历"))
        assertFalse(scrubbed.contains("13800138000"))
        assertFalse(scrubbed.contains("zhangsan@example.com"))
        assertTrue(scrubbed.contains("IOException"))
    }

    @Test
    fun okHttpCleartextInterceptorRejectsPublicHttpBeforeNetworkCall() {
        val client = OkHttpClient.Builder()
            .addInterceptor(LanSafeCleartextInterceptor())
            .build()
        val req = Request.Builder().url("http://evil.public.example/api/v1/health").build()
        val thrown = runCatching { client.newCall(req).execute() }.exceptionOrNull()
        assertTrue("expected IOException security block, got $thrown", thrown is IOException)
        assertTrue(thrown?.message?.contains("HTTPS") == true)
    }

    @Test
    fun blocksLinkLocalMetadataAndUnspecifiedHostsAgainstRedirectSsrf() {
        assertTrue(ServerTrustBoundary.isPrivateOrSensitiveRedirectHost("169.254.169.254"))
        assertTrue(ServerTrustBoundary.isPrivateOrSensitiveRedirectHost("0.0.0.0"))
        assertTrue(ServerTrustBoundary.isPrivateOrSensitiveRedirectHost("fe80::1"))
        assertTrue(ServerTrustBoundary.isPrivateOrSensitiveRedirectHost("fc00::1"))
        assertTrue(ServerTrustBoundary.isPrivateOrSensitiveRedirectHost("fd12:3456::1"))
        assertTrue(ServerTrustBoundary.isPrivateOrSensitiveRedirectHost("100.100.100.200"))
        assertTrue(ServerTrustBoundary.isPrivateOrSensitiveRedirectHost("127.0.0.1"))
        assertTrue(ServerTrustBoundary.isPrivateOrSensitiveRedirectHost("192.168.1.1"))
        assertFalse(ServerTrustBoundary.isPrivateOrSensitiveRedirectHost("bbaai.top"))
        assertFalse(ServerTrustBoundary.isPrivateOrSensitiveRedirectHost("60.205.223.8"))
    }
}
