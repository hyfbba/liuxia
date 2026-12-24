package com.liuxia.feature.transfer.engine

import org.json.JSONObject
import java.math.BigInteger
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.KeyFactory
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECPoint
import java.security.spec.ECPublicKeySpec
import java.util.Base64
import java.util.concurrent.atomic.AtomicInteger
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * End-to-end encryption for zero-disk relay fallback, 100% wire-compatible with Web `relayCrypto.ts`:
 * - Ephemeral ECDH P-256 (`secp256r1`) JWK key exchange over signaling
 * - KDF: SHA-256(32-byte raw shared secret || "LIUXIA-RELAY-E2EE-V1") -> AES-256-GCM key
 * - Text control frames: `{"_enc":1,"iv":"<std-b64-12B>","ct":"<std-b64-ct+tag>"}`
 * - Binary chunk frames: `[0xee][12B IV][AES-256-GCM ciphertext + 16B tag]`
 * - Zero plaintext fallback: unencrypted or tampered relay frames always throw SecurityException.
 */
class RelayE2eeCrypto {
    private val keyPair: KeyPair
    private val random = SecureRandom()
    private val counter = AtomicInteger(1)
    @Volatile
    private var aesKey: SecretKeySpec? = null

    val isReady: Boolean
        get() = aesKey != null

    init {
        val kpg = KeyPairGenerator.getInstance("EC")
        kpg.initialize(ECGenParameterSpec("secp256r1"), random)
        keyPair = kpg.generateKeyPair()
    }

    fun exportPublicJwk(): JSONObject {
        val pub = keyPair.public as ECPublicKey
        val xBytes = toFixed32Unsigned(pub.w.affineX)
        val yBytes = toFixed32Unsigned(pub.w.affineY)
        val b64Url = Base64.getUrlEncoder().withoutPadding()
        return JSONObject().apply {
            put("kty", "EC")
            put("crv", "P-256")
            put("x", b64Url.encodeToString(xBytes))
            put("y", b64Url.encodeToString(yBytes))
            put("ext", true)
        }
    }

    fun deriveSharedKey(remoteJwk: JSONObject) {
        val kty = remoteJwk.optString("kty")
        val crv = remoteJwk.optString("crv")
        require(kty == "EC" && crv == "P-256") { "不支持的端到端密钥参数：$kty/$crv" }

        val b64UrlDec = Base64.getUrlDecoder()
        val xBytes = b64UrlDec.decode(remoteJwk.getString("x"))
        val yBytes = b64UrlDec.decode(remoteJwk.getString("y"))
        val params = (keyPair.public as ECPublicKey).params
        val pubSpec = ECPublicKeySpec(ECPoint(BigInteger(1, xBytes), BigInteger(1, yBytes)), params)
        val remotePub = KeyFactory.getInstance("EC").generatePublic(pubSpec)

        val ka = KeyAgreement.getInstance("ECDH")
        ka.init(keyPair.private)
        ka.doPhase(remotePub, true)
        val sharedRaw = toFixed32Unsigned(BigInteger(1, ka.generateSecret()))

        val md = MessageDigest.getInstance("SHA-256")
        md.update(sharedRaw)
        md.update(KDF_DOMAIN)
        aesKey = SecretKeySpec(md.digest(), "AES")
    }

    fun encryptText(plain: String): String {
        val key = aesKey ?: throw SecurityException("端到端密钥尚未协商完成，禁止明文转发")
        val iv = ByteArray(12).also { random.nextBytes(it) }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(128, iv))
        val ct = cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
        val b64 = Base64.getEncoder()
        return JSONObject().apply {
            put("_enc", 1)
            put("iv", b64.encodeToString(iv))
            put("ct", b64.encodeToString(ct))
        }.toString()
    }

    fun decryptText(raw: String): String {
        val key = aesKey ?: throw SecurityException("端到端密钥尚未协商完成，拒绝接收明文控制帧")
        val obj = runCatching { JSONObject(raw) }.getOrNull()
            ?: throw SecurityException("转发控制帧格式非法")
        if (obj.optInt("_enc", 0) != 1 || !obj.has("iv") || !obj.has("ct")) {
            throw SecurityException("转发通道拒绝未加密的控制消息")
        }
        val b64Dec = Base64.getDecoder()
        val iv = b64Dec.decode(obj.getString("iv"))
        val ct = b64Dec.decode(obj.getString("ct"))
        if (iv.size != 12 || ct.size < 16) {
            throw SecurityException("转发密文长度异常")
        }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
        val pt = cipher.doFinal(ct)
        return String(pt, Charsets.UTF_8)
    }

    fun encryptBinary(plain: ByteArray): ByteArray {
        val key = aesKey ?: throw SecurityException("端到端密钥尚未协商完成，禁止明文转发二进制分片")
        val iv = ByteArray(12)
        val randPrefix = ByteArray(8).also { random.nextBytes(it) }
        System.arraycopy(randPrefix, 0, iv, 0, 8)
        ByteBuffer.wrap(iv, 8, 4).order(ByteOrder.BIG_ENDIAN).putInt(counter.getAndIncrement())

        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(128, iv))
        val ct = cipher.doFinal(plain)
        val out = ByteArray(1 + 12 + ct.size)
        out[0] = BINARY_PREFIX
        System.arraycopy(iv, 0, out, 1, 12)
        System.arraycopy(ct, 0, out, 13, ct.size)
        return out
    }

    fun decryptBinary(raw: ByteArray): ByteArray {
        val key = aesKey ?: throw SecurityException("端到端密钥尚未协商完成，拒绝接收明文二进制分片")
        if (raw.size < 29 || raw[0] != BINARY_PREFIX) {
            throw SecurityException("转发通道拒绝未加密的二进制数据帧")
        }
        val iv = raw.copyOfRange(1, 13)
        val ct = raw.copyOfRange(13, raw.size)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
        return cipher.doFinal(ct)
    }

    private fun toFixed32Unsigned(v: BigInteger): ByteArray {
        val raw = v.toByteArray()
        val out = ByteArray(32)
        if (raw.size == 32) return raw
        if (raw.size > 32) {
            System.arraycopy(raw, raw.size - 32, out, 0, 32)
        } else {
            System.arraycopy(raw, 0, out, 32 - raw.size, raw.size)
        }
        return out
    }

    companion object {
        private const val BINARY_PREFIX: Byte = 0xee.toByte()
        private val KDF_DOMAIN = "LIUXIA-RELAY-E2EE-V1".toByteArray(Charsets.US_ASCII)
    }
}
