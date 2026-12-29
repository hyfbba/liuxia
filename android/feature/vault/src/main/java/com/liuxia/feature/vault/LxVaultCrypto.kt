package com.liuxia.feature.vault

import org.json.JSONObject
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.EOFException
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.SecureRandom
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec

data class LxVaultMeta(
    val fileName: String,
    val mimeType: String,
    val originalSize: Long
)

/**
 * Streaming AES-256-GCM encrypted container (`.lxvault`, magic `LXV1`) that is byte-for-byte
 * interoperable with `web/src/crypto/lxvault.ts` (PBKDF2-HMAC-SHA256 200,000 iterations).
 */
object LxVaultCrypto {
    private val MAGIC = "LXV1".toByteArray(Charsets.US_ASCII)
    private const val VERSION: Byte = 1
    private const val PBKDF2_ITERATIONS = 200_000
    const val DEFAULT_CHUNK_SIZE = 64 * 1024
    private const val MAX_CHUNK_SIZE = 16 * 1024 * 1024
    private val META_AAD = "LXV1:META".toByteArray(Charsets.US_ASCII)

    fun encrypt(
        input: InputStream,
        output: OutputStream,
        meta: LxVaultMeta,
        password: String,
        salt: ByteArray = randomBytes(16),
        baseNonce: ByteArray = randomBytes(12),
        chunkSize: Int = DEFAULT_CHUNK_SIZE
    ) {
        require(password.isNotEmpty()) { "加密口令不能为空" }
        require(salt.size == 16 && baseNonce.size == 12 && chunkSize >= 16) { "加密参数无效" }

        val key = deriveAesKey(password, salt)
        // Keep exact key ordering matching TypeScript JSON.stringify for deterministic golden vector parity
        val metaJson = buildString {
            append("{\"fileName\":")
            append(JSONObject.quote(meta.fileName))
            append(",\"mimeType\":")
            append(JSONObject.quote(meta.mimeType.ifBlank { "application/octet-stream" }))
            append(",\"originalSize\":")
            append(meta.originalSize)
            append("}")
        }.toByteArray(Charsets.UTF_8)

        val encMeta = aesGcmEncrypt(key, deriveChunkNonce(baseNonce, 0), META_AAD, metaJson)

        val dos = DataOutputStream(output)
        dos.write(MAGIC)
        dos.writeByte(VERSION.toInt())
        dos.write(salt)
        dos.write(baseNonce)
        dos.writeInt(chunkSize)
        dos.writeInt(encMeta.size)
        dos.write(encMeta)

        // Read-ahead 1 chunk so we know accurately whether current chunk is final (for AAD anti-truncation binding)
        var current = readChunk(input, chunkSize)
        var chunkIndex = 0
        var totalEncryptedBytes = 0L
        if (current.isEmpty()) {
            val enc = aesGcmEncrypt(key, deriveChunkNonce(baseNonce, 1), makeChunkAad(0, true), ByteArray(0))
            dos.writeInt(enc.size)
            dos.write(enc)
        } else {
            while (current.isNotEmpty()) {
                val next = readChunk(input, chunkSize)
                val isFinal = next.isEmpty()
                totalEncryptedBytes += current.size
                val enc = aesGcmEncrypt(
                    key,
                    deriveChunkNonce(baseNonce, chunkIndex + 1),
                    makeChunkAad(chunkIndex, isFinal),
                    current
                )
                dos.writeInt(enc.size)
                dos.write(enc)
                chunkIndex++
                current = next
            }
        }
        if (meta.originalSize >= 0L && totalEncryptedBytes != meta.originalSize) {
            throw IllegalStateException("读取源文件字节数（$totalEncryptedBytes）与预期大小（${meta.originalSize}）不一致，加密已中止")
        }
        // Explicit 4-byte end-of-stream marker
        dos.writeInt(0)
        dos.flush()
    }

    fun decrypt(input: InputStream, output: OutputStream, password: String): LxVaultMeta {
        require(password.isNotEmpty()) { "解密口令不能为空" }
        val dis = DataInputStream(input)
        val magic = ByteArray(4)
        readFullyOrThrow(dis, magic)
        require(magic.contentEquals(MAGIC)) { "文件格式不匹配，不是流匣加密包（.lxvault）" }

        val version = try {
            dis.readByte()
        } catch (e: EOFException) {
            throw SecurityException("加密包数据不完整（疑似被截断）", e)
        }
        require(version == VERSION) { "不支持的加密包版本：$version" }

        val salt = ByteArray(16).also { readFullyOrThrow(dis, it) }
        val baseNonce = ByteArray(12).also { readFullyOrThrow(dis, it) }
        val chunkSize = readIntOrThrow(dis)
        val metaLen = readIntOrThrow(dis)
        require(chunkSize in 16..MAX_CHUNK_SIZE && metaLen in 16..(1024 * 1024)) { "加密包元信息长度异常" }

        val key = deriveAesKey(password, salt)
        val encMeta = ByteArray(metaLen).also { readFullyOrThrow(dis, it) }
        val plainMeta = try {
            aesGcmDecrypt(key, deriveChunkNonce(baseNonce, 0), META_AAD, encMeta)
        } catch (e: AEADBadTagException) {
            throw SecurityException("解密口令错误或加密包头已被篡改", e)
        }
        val metaJson = JSONObject(String(plainMeta, Charsets.UTF_8))
        val meta = LxVaultMeta(
            fileName = metaJson.getString("fileName"),
            mimeType = metaJson.optString("mimeType", "application/octet-stream"),
            originalSize = metaJson.optLong("originalSize", -1L)
        )

        var currentLen = readIntOrThrow(dis)
        require(currentLen > 0) { "加密包缺少数据块" }
        var chunkIndex = 0
        var writtenTotal = 0L
        var sawFinalChunk = false

        while (currentLen > 0) {
            require(currentLen <= chunkSize + 64) { "分块密文长度越界" }
            val cipherChunk = ByteArray(currentLen).also { readFullyOrThrow(dis, it) }
            val nextLen = readIntOrThrow(dis)
            require(nextLen >= 0) { "加密包分块长度非法" }
            val isFinal = nextLen == 0

            val plain = try {
                aesGcmDecrypt(
                    key,
                    deriveChunkNonce(baseNonce, chunkIndex + 1),
                    makeChunkAad(chunkIndex, isFinal),
                    cipherChunk
                )
            } catch (e: AEADBadTagException) {
                throw SecurityException("数据完整性校验失败：密文已被篡改或截断", e)
            }
            output.write(plain)
            writtenTotal += plain.size
            if (isFinal) sawFinalChunk = true
            chunkIndex++
            currentLen = nextLen
        }

        if (currentLen != 0 || !sawFinalChunk) {
            throw SecurityException("加密包缺少合法结束标记")
        }
        // Ensure no unexpected trailing bytes after 0x00000000 end marker
        if (dis.read() != -1) {
            throw SecurityException("加密包尾部存在多余字节")
        }
        if (meta.originalSize >= 0L && writtenTotal != meta.originalSize) {
            throw SecurityException("解密后文件大小与元信息不匹配")
        }
        output.flush()
        return meta
    }

    fun encryptFile(
        source: File,
        dest: File,
        meta: LxVaultMeta,
        password: String
    ): File {
        dest.parentFile?.mkdirs()
        try {
            source.inputStream().buffered().use { input ->
                dest.outputStream().buffered().use { output ->
                    encrypt(input, output, meta, password)
                }
            }
            return dest
        } catch (t: Throwable) {
            dest.delete()
            throw t
        }
    }

    fun decryptFile(
        source: File,
        dest: File,
        password: String
    ): LxVaultMeta {
        dest.parentFile?.mkdirs()
        try {
            return source.inputStream().buffered().use { input ->
                dest.outputStream().buffered().use { output ->
                    decrypt(input, output, password)
                }
            }
        } catch (t: Throwable) {
            dest.delete()
            throw t
        }
    }

    private fun readFullyOrThrow(dis: DataInputStream, dst: ByteArray) {
        try {
            dis.readFully(dst)
        } catch (e: EOFException) {
            throw SecurityException("加密包数据不完整（疑似被截断）", e)
        }
    }

    private fun readIntOrThrow(dis: DataInputStream): Int {
        return try {
            dis.readInt()
        } catch (e: EOFException) {
            throw SecurityException("加密包数据不完整（疑似被截断）", e)
        }
    }

    private fun readChunk(input: InputStream, chunkSize: Int): ByteArray {
        val buf = ByteArray(chunkSize)
        var off = 0
        while (off < chunkSize) {
            val n = input.read(buf, off, chunkSize - off)
            if (n <= 0) break
            off += n
        }
        return if (off == chunkSize) buf else buf.copyOf(off)
    }

    private fun deriveAesKey(password: String, salt: ByteArray): SecretKeySpec {
        val spec = PBEKeySpec(password.toCharArray(), salt, PBKDF2_ITERATIONS, 256)
        var keyBytes: ByteArray? = null
        return try {
            val skf = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256")
            keyBytes = skf.generateSecret(spec).encoded
            SecretKeySpec(keyBytes, "AES")
        } finally {
            spec.clearPassword()
            keyBytes?.fill(0)
        }
    }

    private fun deriveChunkNonce(baseNonce: ByteArray, counter: Int): ByteArray {
        val nonce = baseNonce.copyOf()
        val bb = ByteBuffer.wrap(nonce, 8, 4).order(ByteOrder.BIG_ENDIAN)
        val low = bb.int
        ByteBuffer.wrap(nonce, 8, 4).order(ByteOrder.BIG_ENDIAN).putInt(low xor counter)
        return nonce
    }

    private fun makeChunkAad(chunkIndex: Int, isFinal: Boolean): ByteArray {
        val out = ByteArray(9)
        System.arraycopy(MAGIC, 0, out, 0, 4)
        ByteBuffer.wrap(out, 4, 4).order(ByteOrder.BIG_ENDIAN).putInt(chunkIndex)
        out[8] = if (isFinal) 1 else 0
        return out
    }

    private fun aesGcmEncrypt(key: SecretKeySpec, nonce: ByteArray, aad: ByteArray, plain: ByteArray): ByteArray {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(128, nonce))
        cipher.updateAAD(aad)
        return cipher.doFinal(plain)
    }

    private fun aesGcmDecrypt(key: SecretKeySpec, nonce: ByteArray, aad: ByteArray, ct: ByteArray): ByteArray {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, nonce))
        cipher.updateAAD(aad)
        return cipher.doFinal(ct)
    }

    private fun randomBytes(n: Int): ByteArray = ByteArray(n).also { SecureRandom().nextBytes(it) }
}
