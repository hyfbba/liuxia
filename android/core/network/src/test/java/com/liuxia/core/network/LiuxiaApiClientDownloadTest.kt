package com.liuxia.core.network

import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.net.InetSocketAddress
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

class LiuxiaApiClientDownloadTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    @Test
    fun autoThreadResolutionScalesWithCpuCoresAndClampsSafely() {
        assertEquals(1, LiuxiaApiClient.resolveAutoDownloadThreads(512 * 1024L, cpuCores = 8))
        assertEquals(4, LiuxiaApiClient.resolveAutoDownloadThreads(29 * 1024 * 1024L, cpuCores = 4))
        assertEquals(8, LiuxiaApiClient.resolveAutoDownloadThreads(29 * 1024 * 1024L, cpuCores = 8))
        assertEquals(12, LiuxiaApiClient.resolveAutoDownloadThreads(29 * 1024 * 1024L, cpuCores = 16))
        assertEquals(2, LiuxiaApiClient.resolveAutoDownloadThreads(29 * 1024 * 1024L, cpuCores = 1))
        // 3 MB file on 8-core device caps at 6 segments (512 KB floor per segment)
        assertEquals(6, LiuxiaApiClient.resolveAutoDownloadThreads(3 * 1024 * 1024L, cpuCores = 8))
    }

    @Test
    fun parallelRangeDownloadScalesToOctaCoreProducesExactBytesAndThrottlesProgress() = runBlocking {
        val payload = ByteArray(5 * 1024 * 1024 + 137) { idx -> ((idx * 31 + 17) and 0xFF).toByte() }
        val rangeCalls = AtomicInteger(0)

        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.executor = Executors.newFixedThreadPool(10)
        server.createContext("/apk") { ex ->
            ex.responseHeaders.add("Accept-Ranges", "bytes")
            if (ex.requestMethod.equals("HEAD", ignoreCase = true)) {
                ex.responseHeaders.add("Content-Length", payload.size.toString())
                ex.sendResponseHeaders(200, -1)
                ex.close()
                return@createContext
            }
            val range = ex.requestHeaders.getFirst("Range")
            if (range != null && range.startsWith("bytes=")) {
                rangeCalls.incrementAndGet()
                val parts = range.removePrefix("bytes=").split("-")
                val start = parts[0].toInt()
                val end = parts[1].toInt()
                val len = end - start + 1
                ex.responseHeaders.add("Content-Range", "bytes $start-$end/${payload.size}")
                ex.sendResponseHeaders(206, len.toLong())
                ex.responseBody.use { out -> out.write(payload, start, len) }
            } else {
                ex.sendResponseHeaders(200, payload.size.toLong())
                ex.responseBody.use { out -> out.write(payload) }
            }
        }
        server.start()
        try {
            val port = server.address.port
            val client = LiuxiaApiClient(
                trustBoundaryProvider = { ServerTrustBoundary("http://127.0.0.1:$port") },
                cpuCoresProvider = { 8 }
            )
            val dest = File(tempFolder.root, "liuxia-update-109-arm64-v8a.apk")
            val progressCount = AtomicInteger(0)
            var lastProgress = 0f
            var reportedThreads = 0
            var reportedCores = 0

            val res = client.downloadFileWithStats("http://127.0.0.1:$port/apk", dest) { p ->
                progressCount.incrementAndGet()
                lastProgress = p.progress
                reportedThreads = p.activeThreads
                reportedCores = p.cpuCores
            }

            assertTrue("parallel download should succeed: ${res.exceptionOrNull()}", res.isSuccess)
            assertEquals("expected 8 parallel Range requests for 8-core phone", 8, rangeCalls.get())
            assertEquals(8, reportedThreads)
            assertEquals(8, reportedCores)
            assertArrayEquals(payload, dest.readBytes())
            assertEquals(1f, lastProgress, 0.001f)
            assertTrue("progress callbacks should be throttled", progressCount.get() in 1..60)
            assertFalse(File(dest.parentFile, "${dest.name}.downloading").exists())
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun singleStreamFallbackAndErrorCleanupWorkCleanly() = runBlocking {
        val payload = ByteArray(128 * 1024 + 19) { idx -> (idx and 0xFF).toByte() }
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/small") { ex ->
            ex.sendResponseHeaders(200, payload.size.toLong())
            ex.responseBody.use { out -> out.write(payload) }
        }
        server.createContext("/fail") { ex ->
            ex.sendResponseHeaders(500, -1)
            ex.close()
        }
        server.start()
        try {
            val port = server.address.port
            val client = LiuxiaApiClient { ServerTrustBoundary("http://127.0.0.1:$port") }

            val okDest = File(tempFolder.root, "small.bin")
            val okRes = client.downloadFileWithStats("http://127.0.0.1:$port/small", okDest) {}
            assertTrue(okRes.isSuccess)
            assertArrayEquals(payload, okDest.readBytes())

            val failDest = File(tempFolder.root, "fail.bin")
            val failRes = client.downloadFileWithStats("http://127.0.0.1:$port/fail", failDest) {}
            assertTrue(failRes.isFailure)
            assertFalse(failDest.exists())
            assertFalse(File(failDest.parentFile, "${failDest.name}.downloading").exists())
        } finally {
            server.stop(0)
        }
    }
}
