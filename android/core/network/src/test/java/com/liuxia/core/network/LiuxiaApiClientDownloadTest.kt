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
    fun parallelRangeDownloadProducesExactBytesAndThrottlesProgress() = runBlocking {
        val payload = ByteArray(3 * 1024 * 1024 + 137) { idx -> ((idx * 31 + 17) and 0xFF).toByte() }
        val rangeCalls = AtomicInteger(0)

        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.executor = Executors.newFixedThreadPool(6)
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
            val client = LiuxiaApiClient { ServerTrustBoundary("http://127.0.0.1:$port") }
            val dest = File(tempFolder.root, "liuxia-update-103-arm64-v8a.apk")
            val progressCount = AtomicInteger(0)
            var lastProgress = 0f

            val res = client.downloadFileWithStats("http://127.0.0.1:$port/apk", dest) { p ->
                progressCount.incrementAndGet()
                lastProgress = p.progress
            }

            assertTrue("parallel download should succeed: ${res.exceptionOrNull()}", res.isSuccess)
            assertEquals("expected 4 parallel Range requests", 4, rangeCalls.get())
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
