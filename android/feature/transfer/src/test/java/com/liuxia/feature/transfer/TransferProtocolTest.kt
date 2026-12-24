package com.liuxia.feature.transfer

import com.liuxia.feature.transfer.protocol.TransferChannelState
import com.liuxia.feature.transfer.protocol.TransferFrameCodec
import com.liuxia.feature.transfer.protocol.TransferProtocol
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TransferProtocolTest {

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
}
