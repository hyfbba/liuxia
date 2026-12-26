package com.liuxia.feature.transfer

import com.liuxia.feature.transfer.engine.OfflineLanHttpServer
import com.liuxia.feature.transfer.engine.RelayE2eeCrypto
import com.liuxia.feature.transfer.picker.SplitApkZipStreamer
import com.liuxia.feature.transfer.protocol.TransferChannelState
import com.liuxia.feature.transfer.protocol.TransferFrameCodec
import com.liuxia.feature.transfer.protocol.TransferProtocol
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayInputStream
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.zip.ZipInputStream

class TransferProtocolTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    @Test
    fun binaryFrameMatchesWeb12ByteBigEndianHeader() {
        val payload = byteArrayOf(1, 2, 3, -6, -5, -1)
        val encoded = TransferFrameCodec.encode(0x1a2b3c4d, 7, 42, payload)

        assertEquals(12 + payload.size, encoded.size)
        assertEquals(0x1a.toByte(), encoded[0])
        assertEquals(0x4d.toByte(), encoded[3])

        val decoded = TransferFrameCodec.decode(encoded)
        assertEquals(0x1a2b3c4d, decoded.transferHash)
        assertEquals(7, decoded.fileId)
        assertEquals(42, decoded.chunkIndex)
        assertArrayEquals(payload, decoded.payload)
    }

    @Test
    fun textMessageRoundTripsAndSendRequiresExplicitAccept() {
        val raw = TransferProtocol.encodeTextMessage("txt_1", "验证码：884210", 1700000000L)
        val parsed = TransferProtocol.parseControl(raw)
        assertTrue(parsed is TransferProtocol.Control.TextMessage)
        val msg = parsed as TransferProtocol.Control.TextMessage
        assertEquals("txt_1", msg.id)
        assertEquals("验证码：884210", msg.text)

        val sm = TransferChannelState()
        assertFalse("must not push chunks before FILE_ACCEPT", sm.canPushChunks("tx_1"))
        sm.registerPendingOffer("tx_1")
        assertFalse(sm.canPushChunks("tx_1"))
        sm.markAccepted("tx_1")
        assertTrue(sm.canPushChunks("tx_1"))
    }

    @Test
    fun iceTimeoutAfterFiveSecondsTransitionsToZeroDiskRelayFallback() {
        val sm = TransferChannelState()
        sm.onPairingStarted(nowMs = 1000L)
        assertFalse(sm.shouldFallbackToRelay(nowMs = 5999L))
        assertTrue(sm.shouldFallbackToRelay(nowMs = 6000L))
    }

    @Test
    fun relayE2eeCryptoMatchesWebWireFormatAndRejectsPlaintextOrTampering() {
        val alice = RelayE2eeCrypto()
        val bob = RelayE2eeCrypto()
        alice.deriveSharedKey(bob.exportPublicJwk())
        bob.deriveSharedKey(alice.exportPublicJwk())
        assertTrue(alice.isReady && bob.isReady)

        val plainControl = TransferProtocol.encodeFileAck("tx_99", 2, true)
        val parsedAck = TransferProtocol.parseControl(plainControl)
        assertTrue(parsedAck is TransferProtocol.Control.FileAck)
        assertEquals(true, (parsedAck as TransferProtocol.Control.FileAck).verified)

        val encText = alice.encryptText(plainControl)
        assertTrue(encText.contains("\"_enc\":1"))
        assertEquals(plainControl, bob.decryptText(encText))

        // Must reject unencrypted plaintext on relay channel
        var rejectedPlainText = false
        try {
            bob.decryptText(plainControl)
        } catch (_: Throwable) {
            rejectedPlainText = true
        }
        assertTrue("relay must reject plaintext control JSON", rejectedPlainText)

        val rawBin = byteArrayOf(10, 20, 30, 40, 50)
        val encBin = alice.encryptBinary(rawBin)
        assertEquals(0xee.toByte(), encBin[0])
        assertArrayEquals(rawBin, bob.decryptBinary(encBin))

        var rejectedPlainBin = false
        try {
            bob.decryptBinary(rawBin)
        } catch (_: Throwable) {
            rejectedPlainBin = true
        }
        assertTrue("relay must reject plaintext binary frame", rejectedPlainBin)
    }

    @Test
    fun offlineLanServerChecksExactPinParamAndEscapesHtmlAndHeaders() {
        assertTrue(OfflineLanHttpServer.verifyPinQuery("/?pin=654321", "654321"))
        assertTrue(OfflineLanHttpServer.verifyPinQuery("/download?foo=1&pin=654321&bar=2", "654321"))
        assertFalse(OfflineLanHttpServer.verifyPinQuery("/?evil=pin=654321", "654321"))
        assertFalse(OfflineLanHttpServer.verifyPinQuery("/?pin=000000", "654321"))

        val escaped = OfflineLanHttpServer.escapeHtml("<script>alert(1)</script>\"&'")
        assertFalse(escaped.contains("<script>"))
        assertTrue(escaped.contains("&lt;script&gt;"))

        val safeHeaderName = OfflineLanHttpServer.sanitizeHeaderFileName("a\"\r\nX-Injected: 1.pdf")
        assertFalse(safeHeaderName.contains("\r"))
        assertFalse(safeHeaderName.contains("\n"))
        assertFalse(safeHeaderName.contains("\""))
    }

    @Test
    fun splitApkZipStreamerProducesValidExactLengthStoredApksArchive() {
        val baseFile = File(tempFolder.root, "base.apk").apply {
            writeBytes(ByteArray(32_768) { (it * 31 and 0xFF).toByte() })
        }
        val splitFile = File(tempFolder.root, "split_config.arm64_v8a.apk").apply {
            writeBytes(ByteArray(49_152) { ((it * 17 + 9) and 0xFF).toByte() })
        }

        val plan = SplitApkZipStreamer.buildPlan(listOf(baseFile, splitFile))
        val archiveBytes = SplitApkZipStreamer.openStream(plan).use { it.readBytes() }
        assertEquals(plan.totalBytes, archiveBytes.size.toLong())

        val extracted = mutableMapOf<String, ByteArray>()
        ZipInputStream(ByteArrayInputStream(archiveBytes)).use { zis ->
            while (true) {
                val entry = zis.nextEntry ?: break
                extracted[entry.name] = zis.readBytes()
                zis.closeEntry()
            }
        }
        assertEquals(setOf("base.apk", "split_config.arm64_v8a.apk"), extracted.keys)
        assertArrayEquals(baseFile.readBytes(), extracted["base.apk"])
        assertArrayEquals(splitFile.readBytes(), extracted["split_config.arm64_v8a.apk"])
    }

    @Test
    fun offlineLanServerSupportsByteRangesZeroCopyStreamsAndClipboard() {
        assertEquals(0L to 9L, OfflineLanHttpServer.parseByteRange("bytes=0-9", 100L))
        assertEquals(10L to 99L, OfflineLanHttpServer.parseByteRange("bytes=10-", 100L))
        assertEquals(95L to 99L, OfflineLanHttpServer.parseByteRange("bytes=-5", 100L))
        assertNull(OfflineLanHttpServer.parseByteRange("bytes=150-200", 100L))

        val payload = ByteArray(100) { it.toByte() }
        var receivedClipboard: String? = null
        val server = OfflineLanHttpServer(
            onClipboardMessage = { _, text -> receivedClipboard = text }
        )
        try {
            val url = server.start(null)!!
            val baseOrigin = url.substringBefore("/?pin=")
            val pin = server.pinCode
            server.addSharedStream("stream.bin", payload.size.toLong(), "k1") {
                ByteArrayInputStream(payload)
            }

            val conn = (URL("$baseOrigin/download?pin=$pin").openConnection() as HttpURLConnection).apply {
                setRequestProperty("Range", "bytes=10-29")
            }
            assertEquals(206, conn.responseCode)
            assertEquals("bytes 10-29/100", conn.getHeaderField("Content-Range"))
            val slice = conn.inputStream.use { it.readBytes() }
            assertArrayEquals(payload.copyOfRange(10, 30), slice)

            val postConn = (URL("$baseOrigin/message?pin=$pin").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
            }
            postConn.outputStream.use { it.write("""{"text":"hello-lan"}""".toByteArray(Charsets.UTF_8)) }
            assertEquals(200, postConn.responseCode)
            assertEquals("hello-lan", receivedClipboard)

            val filesConn = (URL("$baseOrigin/files?pin=$pin").openConnection() as HttpURLConnection)
            assertEquals(200, filesConn.responseCode)
            val filesJson = filesConn.inputStream.bufferedReader().use { it.readText() }
            assertTrue("live /files endpoint should list shared stream", filesJson.contains("stream.bin"))

            val speedConn = (URL("$baseOrigin/speedtest?pin=$pin&mb=4").openConnection() as HttpURLConnection)
            assertEquals(200, speedConn.responseCode)
            val speedBytes = speedConn.inputStream.use { it.readBytes() }
            assertEquals(4 * 1024 * 1024, speedBytes.size)

            // Automatic /favicon.ico requests without PIN must return 204 and never trigger rate-limit 429
            repeat(12) {
                val favConn = (URL("$baseOrigin/favicon.ico").openConnection() as HttpURLConnection)
                assertEquals(204, favConn.responseCode)
                favConn.disconnect()
            }
            val afterFav = (URL("$baseOrigin/files?pin=$pin").openConnection() as HttpURLConnection)
            assertEquals(200, afterFav.responseCode)
        } finally {
            server.stop()
        }
    }

    @Test
    fun lanTurboControlMessagesAnd16KbFrameSweetSpotRoundTrip() {
        assertEquals(16 * 1024 - TransferFrameCodec.HEADER_BYTES, TransferFrameCodec.DEFAULT_CHUNK_SIZE)
        val reqRaw = TransferProtocol.encodeRequestLanTurbo()
        assertEquals(TransferProtocol.Control.RequestLanTurbo, TransferProtocol.parseControl(reqRaw))

        val infoRaw = TransferProtocol.encodeLanTurboInfo("http://192.168.1.50:54321/?pin=123456")
        val parsed = TransferProtocol.parseControl(infoRaw)
        assertTrue(parsed is TransferProtocol.Control.LanTurboInfo)
        assertEquals("http://192.168.1.50:54321/?pin=123456", (parsed as TransferProtocol.Control.LanTurboInfo).url)

        val offerRaw = TransferProtocol.encodeFileOffer(
            transferId = "tx_turbo",
            senderName = "Redmi",
            items = listOf(com.liuxia.feature.transfer.protocol.OfferFileItem(1, "big.apks", 138_000_000L, "application/octet-stream")),
            totalSize = 138_000_000L,
            lanWorkbenchUrl = "http://192.168.1.50:54321/?pin=123456&autodl=s1"
        )
        val parsedOffer = TransferProtocol.parseControl(offerRaw) as TransferProtocol.Control.FileOffer
        assertEquals("http://192.168.1.50:54321/?pin=123456&autodl=s1", parsedOffer.lanWorkbenchUrl)

        val directAcc = TransferProtocol.parseControl(TransferProtocol.encodeLanDirectAccepted("tx_turbo"))
        assertEquals(TransferProtocol.Control.LanDirectAccepted("tx_turbo"), directAcc)
    }
}
