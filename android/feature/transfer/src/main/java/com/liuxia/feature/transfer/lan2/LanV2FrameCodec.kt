package com.liuxia.feature.transfer.lan2

import org.json.JSONArray
import org.json.JSONObject
import java.io.EOFException
import java.io.InputStream
import java.io.OutputStream
import java.net.Inet4Address
import java.net.InetAddress
import java.net.URI
import java.net.URLDecoder
import java.nio.ByteBuffer
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.Locale

/**
 * Wire-exact Kotlin implementation of LiuXia LAN v2 binary framing, QR payload parser,
 * and Merkle root calculator — 100% compatible with Desktop `desktop/src-tauri/src/protocol/lan_v2.rs`.
 */
object LanV2FrameCodec {
    const val PROTOCOL_VERSION: Int = 2
    const val DEFAULT_TCP_PORT: Int = 45881
    const val DEFAULT_BLOCK_SIZE: Long = 64L * 1024L * 1024L
    const val MAX_DATA_CHUNK_BYTES: Int = 256 * 1024
    const val MAX_CONTROL_FRAME_BYTES: Int = 1024 * 1024
    const val MAX_CLIPBOARD_BYTES: Int = 256 * 1024

    private const val MAX_DATA_FRAME_PAYLOAD_BYTES: Int = MAX_DATA_CHUNK_BYTES + 64
    private const val FILE_DATA_PREFIX_LEN: Int = 12 // [4B fileId BE][8B offset BE]
    private const val BLOCK_HASH_PAYLOAD_LEN: Int = 40 // [4B fileId BE][4B blockIndex BE][32B sha256]

    const val FRAME_HELLO: Int = 0x01
    const val FRAME_PAIR_REQ: Int = 0x02
    const val FRAME_PAIR_ACK: Int = 0x03
    const val FRAME_TRANSFER_OFFER: Int = 0x10
    const val FRAME_TRANSFER_ACCEPT: Int = 0x11
    const val FRAME_TRANSFER_REJECT: Int = 0x12
    const val FRAME_TRANSFER_CANCEL: Int = 0x13
    const val FRAME_FILE_DATA: Int = 0x20
    const val FRAME_BLOCK_HASH: Int = 0x21
    const val FRAME_FILE_END: Int = 0x22
    const val FRAME_FILE_ACK: Int = 0x23
    const val FRAME_CLIPBOARD_SYNC: Int = 0x30
    const val FRAME_PING: Int = 0x40
    const val FRAME_PONG: Int = 0x41
    const val FRAME_SPEEDTEST_REQ: Int = 0x50
    const val FRAME_SPEEDTEST_DATA: Int = 0x51

    data class HelloPayload(
        val v: Int = PROTOCOL_VERSION,
        val deviceId: String,
        val name: String,
        val platform: String,
        val helloNonceHex: String,
        val caps: List<String>
    )

    data class PairReqPayload(
        val pin: String? = null,
        val sasConfirmed: Boolean? = null
    )

    data class PairAckPayload(
        val paired: Boolean,
        val sas: String? = null,
        val error: String? = null
    )

    data class TransferEntry(
        val fileId: Int,
        val relPath: String,
        val size: Long,
        val mtimeMs: Long,
        val isDir: Boolean
    )

    data class TransferOfferPayload(
        val transferId: String,
        val rootName: String,
        val totalBytes: Long,
        val blockSize: Long,
        val entries: List<TransferEntry>
    )

    data class AcceptedEntry(
        val fileId: Int,
        val resumeOffset: Long
    )

    data class TransferAcceptPayload(
        val transferId: String,
        val accepted: List<AcceptedEntry>
    )

    data class TransferErrorPayload(
        val transferId: String,
        val reasonCode: String,
        val message: String
    )

    data class FileEndPayload(
        val fileId: Int,
        val merkleRootSha256: String,
        val wholeSha256: String? = null
    )

    data class FileAckPayload(
        val fileId: Int,
        val verified: Boolean,
        val savedRelPath: String,
        val error: String? = null
    )

    data class ClipboardPayload(
        val msgId: String,
        val text: String,
        val tsMs: Long
    )

    data class QrTarget(
        val ips: List<String>,
        val port: Int,
        val certFp16: String,
        val pin: String
    )

    sealed interface Frame {
        data class Hello(val payload: HelloPayload) : Frame
        data class PairReq(val payload: PairReqPayload) : Frame
        data class PairAck(val payload: PairAckPayload) : Frame
        data class TransferOffer(val payload: TransferOfferPayload) : Frame
        data class TransferAccept(val payload: TransferAcceptPayload) : Frame
        data class TransferReject(val payload: TransferErrorPayload) : Frame
        data class TransferCancel(val payload: TransferErrorPayload) : Frame
        data class FileData(val fileId: Int, val offset: Long, val data: ByteArray) : Frame
        data class BlockHash(val fileId: Int, val blockIndex: Int, val sha256: ByteArray) : Frame
        data class FileEnd(val payload: FileEndPayload) : Frame
        data class FileAck(val payload: FileAckPayload) : Frame
        data class ClipboardSync(val payload: ClipboardPayload) : Frame
        data class Ping(val ts: Long) : Frame
        data class Pong(val ts: Long) : Frame
        data class SpeedtestReq(val mb: Int) : Frame
        data class SpeedtestData(val data: ByteArray) : Frame
    }

    fun isLan2Qr(raw: String): Boolean =
        raw.trim().startsWith("liuxia://lan2", ignoreCase = true)

    fun parseQrPayload(raw: String): Result<QrTarget> = runCatching {
        val trimmed = raw.trim()
        val uri = URI(trimmed)
        require(uri.scheme.equals("liuxia", ignoreCase = true) && uri.host.equals("lan2", ignoreCase = true)) {
            "配对二维码协议不支持（需为 liuxia://lan2）"
        }
        val query = uri.rawQuery.orEmpty()
        val params = LinkedHashMap<String, String>()
        for (pair in query.split('&')) {
            if (pair.isEmpty()) continue
            val eq = pair.indexOf('=')
            val k = if (eq >= 0) URLDecoder.decode(pair.substring(0, eq), "UTF-8") else URLDecoder.decode(pair, "UTF-8")
            val v = if (eq >= 0) URLDecoder.decode(pair.substring(eq + 1), "UTF-8") else ""
            params[k] = v
        }

        val ipsRaw = params["ips"] ?: error("配对二维码缺少 ips 参数")
        val ips = ipsRaw.split(',')
            .map { it.trim() }
            .filter { it.isNotEmpty() && isValidIpv4(it) }
            .distinct()
        require(ips.isNotEmpty()) { "配对二维码未包含有效局域网 IPv4 地址" }

        val port = params["port"]?.trim()?.toIntOrNull() ?: error("配对二维码端口无效")
        require(port in 1..65535) { "配对二维码端口超出有效范围" }

        val fp = params["fp"]?.trim()?.lowercase(Locale.ROOT) ?: error("配对二维码缺少 fp 参数")
        require(LanV2CryptoUtil.isFp16Hex(fp)) { "配对二维码证书指纹格式无效" }

        val pin = params["pin"]?.trim() ?: error("配对二维码缺少 pin 参数")
        require(pin.length == 6 && pin.all { it in '0'..'9' }) { "配对二维码配对码格式无效（需为 6 位数字）" }

        QrTarget(ips = ips, port = port, certFp16 = fp, pin = pin)
    }

    fun isValidIpv4(ip: String): Boolean {
        val parts = ip.split('.')
        if (parts.size != 4) return false
        return parts.all { part ->
            part.isNotEmpty() && part.all { it in '0'..'9' } &&
                (part.length == 1 || !part.startsWith('0')) &&
                (part.toIntOrNull() ?: -1) in 0..255
        }
    }

    fun isPrivateLanIpv4(addr: InetAddress): Boolean {
        if (addr !is Inet4Address) return false
        val b = addr.address
        val b0 = b[0].toInt() and 0xFF
        val b1 = b[1].toInt() and 0xFF
        return b0 == 10 ||
            (b0 == 172 && b1 in 16..31) ||
            (b0 == 192 && b1 == 168)
    }

    fun computeMerkleRoot(blockHashes: List<ByteArray>): String {
        val md = MessageDigest.getInstance("SHA-256")
        for (h in blockHashes) {
            md.update(h)
        }
        return LanV2CryptoUtil.bytesToHex(md.digest())
    }

    fun writeFrame(out: OutputStream, frame: Frame) {
        when (frame) {
            is Frame.Hello -> writeJsonFrame(out, FRAME_HELLO, encodeHello(frame.payload))
            is Frame.PairReq -> writeJsonFrame(out, FRAME_PAIR_REQ, encodePairReq(frame.payload))
            is Frame.PairAck -> writeJsonFrame(out, FRAME_PAIR_ACK, encodePairAck(frame.payload))
            is Frame.TransferOffer -> writeJsonFrame(out, FRAME_TRANSFER_OFFER, encodeOffer(frame.payload))
            is Frame.TransferAccept -> writeJsonFrame(out, FRAME_TRANSFER_ACCEPT, encodeAccept(frame.payload))
            is Frame.TransferReject -> writeJsonFrame(out, FRAME_TRANSFER_REJECT, encodeError(frame.payload))
            is Frame.TransferCancel -> writeJsonFrame(out, FRAME_TRANSFER_CANCEL, encodeError(frame.payload))
            is Frame.FileData -> {
                require(frame.data.size <= MAX_DATA_CHUNK_BYTES) { "FILE_DATA 分片超过 256 KiB 上限" }
                val payloadLen = FILE_DATA_PREFIX_LEN + frame.data.size
                val header = ByteBuffer.allocate(5 + FILE_DATA_PREFIX_LEN)
                    .put(FRAME_FILE_DATA.toByte())
                    .putInt(payloadLen)
                    .putInt(frame.fileId)
                    .putLong(frame.offset)
                    .array()
                out.write(header)
                if (frame.data.isNotEmpty()) {
                    out.write(frame.data)
                }
                out.flush()
            }
            is Frame.BlockHash -> {
                require(frame.sha256.size == 32) { "BLOCK_HASH 必须为 32 字节" }
                val buf = ByteBuffer.allocate(5 + BLOCK_HASH_PAYLOAD_LEN)
                    .put(FRAME_BLOCK_HASH.toByte())
                    .putInt(BLOCK_HASH_PAYLOAD_LEN)
                    .putInt(frame.fileId)
                    .putInt(frame.blockIndex)
                    .put(frame.sha256)
                    .array()
                out.write(buf)
                out.flush()
            }
            is Frame.FileEnd -> writeJsonFrame(out, FRAME_FILE_END, encodeFileEnd(frame.payload))
            is Frame.FileAck -> writeJsonFrame(out, FRAME_FILE_ACK, encodeFileAck(frame.payload))
            is Frame.ClipboardSync -> {
                val utf8 = frame.payload.text.toByteArray(StandardCharsets.UTF_8)
                require(utf8.size <= MAX_CLIPBOARD_BYTES) { "剪贴板文本超过 256 KiB 上限" }
                writeJsonFrame(out, FRAME_CLIPBOARD_SYNC, encodeClipboard(frame.payload))
            }
            is Frame.Ping -> writeRawFrame(out, FRAME_PING, ByteBuffer.allocate(8).putLong(frame.ts).array())
            is Frame.Pong -> writeRawFrame(out, FRAME_PONG, ByteBuffer.allocate(8).putLong(frame.ts).array())
            is Frame.SpeedtestReq -> writeRawFrame(out, FRAME_SPEEDTEST_REQ, ByteBuffer.allocate(4).putInt(frame.mb).array())
            is Frame.SpeedtestData -> {
                require(frame.data.size <= MAX_DATA_CHUNK_BYTES) { "SPEEDTEST_DATA 超过 256 KiB 上限" }
                writeRawFrame(out, FRAME_SPEEDTEST_DATA, frame.data)
            }
        }
    }

    /** Writes a FILE_DATA slice directly from a caller-owned buffer without copying. */
    fun writeFileDataSlice(out: OutputStream, fileId: Int, offset: Long, buf: ByteArray, length: Int) {
        require(length in 0..MAX_DATA_CHUNK_BYTES) { "FILE_DATA 分片长度非法：$length" }
        val payloadLen = FILE_DATA_PREFIX_LEN + length
        val header = ByteBuffer.allocate(5 + FILE_DATA_PREFIX_LEN)
            .put(FRAME_FILE_DATA.toByte())
            .putInt(payloadLen)
            .putInt(fileId)
            .putLong(offset)
            .array()
        out.write(header)
        if (length > 0) {
            out.write(buf, 0, length)
        }
        out.flush()
    }

    /** Returns null cleanly on EOF before first header byte. */
    fun readFrameOrNull(input: InputStream): Frame? {
        val first = input.read()
        if (first < 0) return null
        val lenBuf = ByteArray(4)
        readFully(input, lenBuf)
        val payloadLenLong = ByteBuffer.wrap(lenBuf).int.toLong() and 0xFFFF_FFFFL

        val maxAllowed = when (first) {
            FRAME_FILE_DATA -> {
                if (payloadLenLong < FILE_DATA_PREFIX_LEN || payloadLenLong > MAX_DATA_FRAME_PAYLOAD_BYTES) {
                    throw IllegalArgumentException("FILE_DATA 帧长度非法：$payloadLenLong")
                }
                MAX_DATA_FRAME_PAYLOAD_BYTES
            }
            FRAME_SPEEDTEST_DATA -> MAX_DATA_FRAME_PAYLOAD_BYTES
            FRAME_BLOCK_HASH -> {
                if (payloadLenLong != BLOCK_HASH_PAYLOAD_LEN.toLong()) {
                    throw IllegalArgumentException("BLOCK_HASH 帧长度非法：$payloadLenLong")
                }
                BLOCK_HASH_PAYLOAD_LEN
            }
            FRAME_PING, FRAME_PONG -> {
                if (payloadLenLong != 8L) throw IllegalArgumentException("心跳帧长度非法：$payloadLenLong")
                8
            }
            FRAME_SPEEDTEST_REQ -> {
                if (payloadLenLong != 4L) throw IllegalArgumentException("测速请求帧长度非法：$payloadLenLong")
                4
            }
            FRAME_HELLO,
            FRAME_PAIR_REQ,
            FRAME_PAIR_ACK,
            FRAME_TRANSFER_OFFER,
            FRAME_TRANSFER_ACCEPT,
            FRAME_TRANSFER_REJECT,
            FRAME_TRANSFER_CANCEL,
            FRAME_FILE_END,
            FRAME_FILE_ACK,
            FRAME_CLIPBOARD_SYNC -> MAX_CONTROL_FRAME_BYTES
            else -> throw IllegalArgumentException("未知 LAN v2 协议帧类型：0x%02x".format(first))
        }

        if (payloadLenLong > maxAllowed) {
            throw IllegalArgumentException("协议帧超过长度上限：$payloadLenLong > $maxAllowed")
        }

        val payload = ByteArray(payloadLenLong.toInt())
        if (payload.isNotEmpty()) {
            readFully(input, payload)
        }

        return when (first) {
            FRAME_HELLO -> Frame.Hello(decodeHello(parseJson(payload)))
            FRAME_PAIR_REQ -> Frame.PairReq(decodePairReq(parseJson(payload)))
            FRAME_PAIR_ACK -> Frame.PairAck(decodePairAck(parseJson(payload)))
            FRAME_TRANSFER_OFFER -> Frame.TransferOffer(decodeOffer(parseJson(payload)))
            FRAME_TRANSFER_ACCEPT -> Frame.TransferAccept(decodeAccept(parseJson(payload)))
            FRAME_TRANSFER_REJECT -> Frame.TransferReject(decodeError(parseJson(payload)))
            FRAME_TRANSFER_CANCEL -> Frame.TransferCancel(decodeError(parseJson(payload)))
            FRAME_FILE_DATA -> {
                val bb = ByteBuffer.wrap(payload)
                val fileId = bb.int
                val offset = bb.long
                val data = payload.copyOfRange(FILE_DATA_PREFIX_LEN, payload.size)
                Frame.FileData(fileId, offset, data)
            }
            FRAME_BLOCK_HASH -> {
                val bb = ByteBuffer.wrap(payload)
                val fileId = bb.int
                val blockIndex = bb.int
                val sha = payload.copyOfRange(8, 40)
                Frame.BlockHash(fileId, blockIndex, sha)
            }
            FRAME_FILE_END -> Frame.FileEnd(decodeFileEnd(parseJson(payload)))
            FRAME_FILE_ACK -> Frame.FileAck(decodeFileAck(parseJson(payload)))
            FRAME_CLIPBOARD_SYNC -> {
                val clip = decodeClipboard(parseJson(payload))
                if (clip.text.toByteArray(StandardCharsets.UTF_8).size > MAX_CLIPBOARD_BYTES) {
                    throw IllegalArgumentException("剪贴板载荷超限")
                }
                Frame.ClipboardSync(clip)
            }
            FRAME_PING -> Frame.Ping(ByteBuffer.wrap(payload).long)
            FRAME_PONG -> Frame.Pong(ByteBuffer.wrap(payload).long)
            FRAME_SPEEDTEST_REQ -> Frame.SpeedtestReq(ByteBuffer.wrap(payload).int)
            FRAME_SPEEDTEST_DATA -> Frame.SpeedtestData(payload)
            else -> error("unreachable")
        }
    }

    private fun writeJsonFrame(out: OutputStream, type: Int, json: JSONObject) {
        val bytes = json.toString().toByteArray(StandardCharsets.UTF_8)
        require(bytes.size <= MAX_CONTROL_FRAME_BYTES) { "控制帧长度超过上限：${bytes.size}" }
        writeRawFrame(out, type, bytes)
    }

    private fun writeRawFrame(out: OutputStream, type: Int, payload: ByteArray) {
        val header = ByteBuffer.allocate(5).put(type.toByte()).putInt(payload.size).array()
        out.write(header)
        if (payload.isNotEmpty()) out.write(payload)
        out.flush()
    }

    private fun readFully(input: InputStream, dest: ByteArray) {
        var offset = 0
        while (offset < dest.size) {
            val n = input.read(dest, offset, dest.size - offset)
            if (n < 0) throw EOFException("LAN v2 协议帧读取提前结束")
            offset += n
        }
    }

    private fun parseJson(bytes: ByteArray): JSONObject =
        JSONObject(String(bytes, StandardCharsets.UTF_8))

    private fun encodeHello(p: HelloPayload): JSONObject = JSONObject().apply {
        put("v", p.v)
        put("deviceId", p.deviceId)
        put("name", p.name)
        put("platform", p.platform)
        put("helloNonceHex", p.helloNonceHex)
        put("caps", JSONArray(p.caps))
    }

    private fun decodeHello(o: JSONObject): HelloPayload {
        val capsArr = o.optJSONArray("caps")
        val caps = buildList {
            if (capsArr != null) {
                for (i in 0 until capsArr.length()) {
                    val s = capsArr.optString(i).trim()
                    if (s.isNotEmpty()) add(s)
                }
            }
        }
        return HelloPayload(
            v = o.getInt("v"),
            deviceId = o.getString("deviceId"),
            name = o.getString("name"),
            platform = o.getString("platform"),
            helloNonceHex = o.getString("helloNonceHex"),
            caps = caps
        )
    }

    private fun encodePairReq(p: PairReqPayload): JSONObject = JSONObject().apply {
        if (p.pin != null) put("pin", p.pin)
        if (p.sasConfirmed != null) put("sasConfirmed", p.sasConfirmed)
    }

    private fun decodePairReq(o: JSONObject): PairReqPayload = PairReqPayload(
        pin = if (o.has("pin") && !o.isNull("pin")) o.getString("pin") else null,
        sasConfirmed = if (o.has("sasConfirmed") && !o.isNull("sasConfirmed")) o.getBoolean("sasConfirmed") else null
    )

    private fun encodePairAck(p: PairAckPayload): JSONObject = JSONObject().apply {
        put("paired", p.paired)
        if (p.sas != null) put("sas", p.sas)
        if (p.error != null) put("error", p.error)
    }

    private fun decodePairAck(o: JSONObject): PairAckPayload = PairAckPayload(
        paired = o.getBoolean("paired"),
        sas = if (o.has("sas") && !o.isNull("sas")) o.getString("sas") else null,
        error = if (o.has("error") && !o.isNull("error")) o.getString("error") else null
    )

    private fun encodeOffer(p: TransferOfferPayload): JSONObject = JSONObject().apply {
        put("transferId", p.transferId)
        put("rootName", p.rootName)
        put("totalBytes", p.totalBytes)
        put("blockSize", p.blockSize)
        val arr = JSONArray()
        for (e in p.entries) {
            arr.put(
                JSONObject().apply {
                    put("fileId", e.fileId)
                    put("relPath", e.relPath)
                    put("size", e.size)
                    put("mtimeMs", e.mtimeMs)
                    put("isDir", e.isDir)
                }
            )
        }
        put("entries", arr)
    }

    private fun decodeOffer(o: JSONObject): TransferOfferPayload {
        val arr = o.getJSONArray("entries")
        val entries = ArrayList<TransferEntry>(arr.length())
        for (i in 0 until arr.length()) {
            val e = arr.getJSONObject(i)
            entries.add(
                TransferEntry(
                    fileId = e.getInt("fileId"),
                    relPath = e.getString("relPath"),
                    size = e.getLong("size"),
                    mtimeMs = e.optLong("mtimeMs", 0L),
                    isDir = e.optBoolean("isDir", false)
                )
            )
        }
        return TransferOfferPayload(
            transferId = o.getString("transferId"),
            rootName = o.getString("rootName"),
            totalBytes = o.getLong("totalBytes"),
            blockSize = o.getLong("blockSize"),
            entries = entries
        )
    }

    private fun encodeAccept(p: TransferAcceptPayload): JSONObject = JSONObject().apply {
        put("transferId", p.transferId)
        val arr = JSONArray()
        for (a in p.accepted) {
            arr.put(
                JSONObject().apply {
                    put("fileId", a.fileId)
                    put("resumeOffset", a.resumeOffset)
                }
            )
        }
        put("accepted", arr)
    }

    private fun decodeAccept(o: JSONObject): TransferAcceptPayload {
        val arr = o.getJSONArray("accepted")
        val list = ArrayList<AcceptedEntry>(arr.length())
        for (i in 0 until arr.length()) {
            val e = arr.getJSONObject(i)
            list.add(AcceptedEntry(fileId = e.getInt("fileId"), resumeOffset = e.optLong("resumeOffset", 0L)))
        }
        return TransferAcceptPayload(transferId = o.getString("transferId"), accepted = list)
    }

    private fun encodeError(p: TransferErrorPayload): JSONObject = JSONObject().apply {
        put("transferId", p.transferId)
        put("reasonCode", p.reasonCode)
        put("message", p.message)
    }

    private fun decodeError(o: JSONObject): TransferErrorPayload = TransferErrorPayload(
        transferId = o.optString("transferId", ""),
        reasonCode = o.optString("reasonCode", ""),
        message = o.optString("message", "")
    )

    private fun encodeFileEnd(p: FileEndPayload): JSONObject = JSONObject().apply {
        put("fileId", p.fileId)
        put("merkleRootSha256", p.merkleRootSha256)
        if (p.wholeSha256 != null) put("wholeSha256", p.wholeSha256)
    }

    private fun decodeFileEnd(o: JSONObject): FileEndPayload = FileEndPayload(
        fileId = o.getInt("fileId"),
        merkleRootSha256 = o.getString("merkleRootSha256"),
        wholeSha256 = if (o.has("wholeSha256") && !o.isNull("wholeSha256")) o.getString("wholeSha256") else null
    )

    private fun encodeFileAck(p: FileAckPayload): JSONObject = JSONObject().apply {
        put("fileId", p.fileId)
        put("verified", p.verified)
        put("savedRelPath", p.savedRelPath)
        if (p.error != null) put("error", p.error)
    }

    private fun decodeFileAck(o: JSONObject): FileAckPayload = FileAckPayload(
        fileId = o.getInt("fileId"),
        verified = o.getBoolean("verified"),
        savedRelPath = o.optString("savedRelPath", ""),
        error = if (o.has("error") && !o.isNull("error")) o.getString("error") else null
    )

    private fun encodeClipboard(p: ClipboardPayload): JSONObject = JSONObject().apply {
        put("msgId", p.msgId)
        put("text", p.text)
        put("tsMs", p.tsMs)
    }

    private fun decodeClipboard(o: JSONObject): ClipboardPayload = ClipboardPayload(
        msgId = o.optString("msgId", ""),
        text = o.getString("text"),
        tsMs = o.optLong("tsMs", System.currentTimeMillis())
    )
}
