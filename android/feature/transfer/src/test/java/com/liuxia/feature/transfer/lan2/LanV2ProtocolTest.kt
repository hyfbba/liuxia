package com.liuxia.feature.transfer.lan2

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.OutputStream
import java.security.SecureRandom

class LanV2ProtocolTest {
    @get:Rule
    val tempDir = TemporaryFolder()

    @Test
    fun selfSignedEcP256CertPassesX509AndWebpkiEndEntityConstraints() {
        val id = LanV2CryptoUtil.generateIdentity("11111111-2222-3333-4444-555555555555")
        val cert = id.certificate
        assertEquals(3, cert.version)
        assertEquals(-1, cert.basicConstraints) // cA = FALSE (strictly required by rustls/webpki)
        assertTrue(cert.keyUsage != null && cert.keyUsage[0]) // digitalSignature
        val eku = cert.extendedKeyUsage
        assertNotNull(eku)
        assertTrue(eku.contains("1.3.6.1.5.5.7.3.1")) // serverAuth
        assertTrue(eku.contains("1.3.6.1.5.5.7.3.2")) // clientAuth
        val sans = cert.subjectAlternativeNames
        assertNotNull(sans)
        assertTrue(sans.any { it[0] == 2 && it[1] == "11111111-2222-3333-4444-555555555555.liuxia.local" })
        cert.verify(cert.publicKey)
        assertTrue(LanV2CryptoUtil.isSha256Hex(id.certSha256))
        assertEquals(id.certSha256.substring(0, 16), id.certFp16)
    }

    @Test
    fun deriveSas6IsSymmetricAndDeterministic() {
        val fpA = "a".repeat(64)
        val fpB = "b".repeat(64)
        val nA = ByteArray(32) { (it + 1).toByte() }
        val nB = ByteArray(32) { (it + 99).toByte() }
        val sasAB = LanV2CryptoUtil.deriveSas6(fpA, fpB, nA, nB)
        val sasBA = LanV2CryptoUtil.deriveSas6(fpB, fpA, nB, nA)
        assertEquals(6, sasAB.length)
        assertTrue(sasAB.all { it in '0'..'9' })
        assertEquals(sasAB, sasBA)
    }

    @Test
    fun qrPayloadParsingValidatesDesktopLan2Uri() {
        val raw = "liuxia://lan2?ips=192.168.31.10,10.0.0.5&port=45881&fp=0123456789abcdef&pin=654321"
        assertTrue(LanV2FrameCodec.isLan2Qr(raw))
        val parsed = LanV2FrameCodec.parseQrPayload(raw).getOrThrow()
        assertEquals(listOf("192.168.31.10", "10.0.0.5"), parsed.ips)
        assertEquals(45881, parsed.port)
        assertEquals("0123456789abcdef", parsed.certFp16)
        assertEquals("654321", parsed.pin)

        assertTrue(LanV2FrameCodec.parseQrPayload("https://example.com").isFailure)
        assertTrue(LanV2FrameCodec.parseQrPayload("liuxia://lan2?ips=192.168.1.1&port=45881&fp=short&pin=123456").isFailure)
        assertTrue(LanV2FrameCodec.parseQrPayload("liuxia://lan2?ips=192.168.1.1&port=45881&fp=0123456789abcdef&pin=123").isFailure)
    }

    @Test
    fun discoveryAnnounceAndByeMatchDesktopWireSchema() {
        val pkt = LanV2DiscoveryManager.encodeAnnouncePacket(
            selfId = "phone-1",
            name = "Redmi K80",
            tcpPort = 45881,
            certFp16 = "abcdef0123456789",
            lanIps = listOf("192.168.31.88")
        )
        assertNotNull(pkt)
        assertTrue(pkt!!.size <= LanV2DiscoveryManager.MAX_DISCOVERY_PACKET_BYTES)

        // Self-echo rejected
        assertNull(LanV2DiscoveryManager.parsePacket(pkt, "phone-1", 1000L))

        val parsed = LanV2DiscoveryManager.parsePacket(pkt, "desktop-1", 1000L)
        assertTrue(parsed is LanV2DiscoveryManager.ParsedPacket.Announce)
        val peer = (parsed as LanV2DiscoveryManager.ParsedPacket.Announce).peer
        assertEquals("phone-1", peer.deviceId)
        assertEquals("Redmi K80", peer.name)
        assertEquals("android", peer.platform)
        assertEquals(45881, peer.tcpPort)
        assertEquals("abcdef0123456789", peer.certFp16)
        assertEquals(listOf("192.168.31.88"), peer.lanIps)

        val bye = LanV2DiscoveryManager.encodeByePacket("phone-1")
        val byeParsed = LanV2DiscoveryManager.parsePacket(bye, "desktop-1", 2000L)
        assertEquals(LanV2DiscoveryManager.ParsedPacket.Bye("phone-1"), byeParsed)
    }

    @Test
    fun binaryWireFramesRoundTripCleanly() {
        val out = ByteArrayOutputStream()
        val frames = listOf(
            LanV2FrameCodec.Frame.Hello(
                LanV2FrameCodec.HelloPayload(
                    v = 2,
                    deviceId = "dev-a",
                    name = "测试电脑",
                    platform = "windows",
                    helloNonceHex = "01".repeat(32),
                    caps = listOf("folder", "clipboard", "tls13")
                )
            ),
            LanV2FrameCodec.Frame.PairReq(LanV2FrameCodec.PairReqPayload(pin = "123456")),
            LanV2FrameCodec.Frame.PairAck(LanV2FrameCodec.PairAckPayload(paired = true, sas = "654321")),
            LanV2FrameCodec.Frame.FileData(fileId = 1, offset = 4096L, data = byteArrayOf(1, 2, 3, 4, 5)),
            LanV2FrameCodec.Frame.BlockHash(fileId = 1, blockIndex = 0, sha256 = ByteArray(32) { 0x5A }),
            LanV2FrameCodec.Frame.FileEnd(LanV2FrameCodec.FileEndPayload(1, "f".repeat(64), "e".repeat(64))),
            LanV2FrameCodec.Frame.FileAck(LanV2FrameCodec.FileAckPayload(1, true, "demo.bin")),
            LanV2FrameCodec.Frame.ClipboardSync(LanV2FrameCodec.ClipboardPayload("m1", "你好流匣", 1700000000L)),
            LanV2FrameCodec.Frame.Ping(42L),
            LanV2FrameCodec.Frame.Pong(42L)
        )
        frames.forEach { LanV2FrameCodec.writeFrame(out, it) }

        val input = ByteArrayInputStream(out.toByteArray())
        val decoded = mutableListOf<LanV2FrameCodec.Frame>()
        while (true) {
            val f = LanV2FrameCodec.readFrameOrNull(input) ?: break
            decoded.add(f)
        }
        assertEquals(frames.size, decoded.size)
        val fd = decoded[3] as LanV2FrameCodec.Frame.FileData
        assertEquals(1, fd.fileId)
        assertEquals(4096L, fd.offset)
        assertArrayEquals(byteArrayOf(1, 2, 3, 4, 5), fd.data)
        val clip = decoded[7] as LanV2FrameCodec.Frame.ClipboardSync
        assertEquals("你好流匣", clip.payload.text)
    }

    @Test
    fun liveLoopbackMtls13HandshakeFileTransferAndClipboardRoundTrip() = runBlocking {
        val dirA = tempDir.newFolder("nodeA")
        val dirB = tempDir.newFolder("nodeB")
        val recvDir = tempDir.newFolder("recvB")

        val storeA = LanV2IdentityStore(dirA)
        val storeB = LanV2IdentityStore(dirB)

        val clipReceived = CompletableDeferred<String>()
        val fileReceivedPath = CompletableDeferred<File>()
        val sasInbound = CompletableDeferred<LanV2SasPrompt>()
        lateinit var nodeB: LanV2NodeEngine

        val listenerB = object : LanV2SessionListener {
            override fun onPeerConnected(info: LanV2PeerSessionInfo) = Unit
            override fun onPeerDisconnected(reason: String) = Unit
            override fun onSasConfirmRequired(prompt: LanV2SasPrompt) {
                sasInbound.complete(prompt)
                nodeB.respondInboundSas(true)
            }
            override fun onIncomingOffer(offer: LanV2FrameCodec.TransferOfferPayload) {
                nodeB.respondIncomingOffer(offer.transferId, accept = true)
            }
            override fun onClipboardReceived(senderName: String, text: String, tsMs: Long) {
                clipReceived.complete(text)
            }
            override fun onTransferProgress(
                transferId: String,
                label: String,
                bytesDone: Long,
                totalBytes: Long,
                speedBps: Long,
                isSend: Boolean
            ) = Unit
            override fun onFileReceived(
                transferId: String,
                fileId: Int,
                fileName: String,
                sizeBytes: Long,
                verified: Boolean,
                locationRef: String
            ) {
                if (verified) fileReceivedPath.complete(File(locationRef))
            }
            override fun onTransferCompleted(transferId: String, isSend: Boolean, summary: String) = Unit
            override fun onTransferFailed(transferId: String, isSend: Boolean, reason: String) = Unit
        }

        val listenerA = object : LanV2SessionListener {
            override fun onPeerConnected(info: LanV2PeerSessionInfo) = Unit
            override fun onPeerDisconnected(reason: String) = Unit
            override fun onSasConfirmRequired(prompt: LanV2SasPrompt) = Unit
            override fun onIncomingOffer(offer: LanV2FrameCodec.TransferOfferPayload) = Unit
            override fun onClipboardReceived(senderName: String, text: String, tsMs: Long) = Unit
            override fun onTransferProgress(
                transferId: String,
                label: String,
                bytesDone: Long,
                totalBytes: Long,
                speedBps: Long,
                isSend: Boolean
            ) = Unit
            override fun onFileReceived(
                transferId: String,
                fileId: Int,
                fileName: String,
                sizeBytes: Long,
                verified: Boolean,
                locationRef: String
            ) = Unit
            override fun onTransferCompleted(transferId: String, isSend: Boolean, summary: String) = Unit
            override fun onTransferFailed(transferId: String, isSend: Boolean, reason: String) = Unit
        }

        nodeB = LanV2NodeEngine(
            identityStore = storeB,
            deviceNameProvider = { "测试电脑端" },
            openReceiveSink = { name, _ ->
                val f = File(recvDir, name)
                f.outputStream() as OutputStream to f.absolutePath
            },
            finalizeReceiveSink = { _, _ -> },
            listener = listenerB
        )
        val nodeA = LanV2NodeEngine(
            identityStore = storeA,
            deviceNameProvider = { "测试手机端" },
            openReceiveSink = { _, _ -> null to "" },
            finalizeReceiveSink = { _, _ -> },
            listener = listenerA
        )

        try {
            nodeB.startListener()
            var port = 0
            for (i in 0 until 50) {
                port = nodeB.localPort()
                if (port > 0) break
                Thread.sleep(20)
            }
            assertTrue("listener should bind a port", port > 0)

            val peerInfo = nodeA.connectOutbound(
                ips = listOf("127.0.0.1"),
                port = port,
                expectedFp16 = storeB.getOrCreateIdentity().certFp16,
                pin = null
            ).getOrThrow()

            val inboundPrompt = withTimeout(5_000L) { sasInbound.await() }
            assertEquals(peerInfo.sas6, inboundPrompt.sas6)
            assertTrue(peerInfo.trusted)

            // Test clipboard sync
            assertTrue(nodeA.sendClipboard("千兆局域网直连测试 123"))
            assertEquals("千兆局域网直连测试 123", withTimeout(5_000L) { clipReceived.await() })

            // Test multi-chunk file transfer (~600 KiB) with SHA-256 + Merkle verification
            val payload = ByteArray(600 * 1024).also { SecureRandom().nextBytes(it) }
            val acked = CompletableDeferred<Boolean>()
            nodeA.sendFiles(
                items = listOf(
                    LanV2SendItem(
                        fileId = 1,
                        relPath = "gigabit_sample.bin",
                        sizeBytes = payload.size.toLong(),
                        mtimeMs = System.currentTimeMillis(),
                        openInputStream = { ByteArrayInputStream(payload) }
                    )
                ),
                onFileAck = { _, _, verified, _ -> acked.complete(verified) }
            ).getOrThrow()

            assertTrue(withTimeout(5_000L) { acked.await() })
            val savedFile = withTimeout(5_000L) { fileReceivedPath.await() }
            assertArrayEquals(payload, savedFile.readBytes())
        } finally {
            nodeA.shutdown()
            nodeB.shutdown()
        }
    }
}
