package com.liuxia.feature.transfer.lan2

import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.math.BigInteger
import java.nio.ByteBuffer
import java.nio.charset.StandardCharsets
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.SecureRandom
import java.security.Signature
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.security.spec.ECGenParameterSpec
import java.security.spec.PKCS8EncodedKeySpec
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import javax.net.ssl.KeyManager
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLEngine
import javax.net.ssl.TrustManager
import javax.net.ssl.X509ExtendedKeyManager
import javax.net.ssl.X509TrustManager
import java.net.Socket
import java.security.Principal

data class LanV2Identity(
    val deviceId: String,
    val certDer: ByteArray,
    val keyDer: ByteArray,
    val certificate: X509Certificate,
    val privateKey: PrivateKey,
    val certSha256: String,
    val certFp16: String
)

data class LanV2TrustedPeer(
    val deviceId: String,
    val displayName: String,
    val platform: String,
    val certSha256: String,
    val autoAccept: Boolean = false,
    val syncClipboard: Boolean = true,
    val lastSeenMs: Long = System.currentTimeMillis()
)

/**
 * Pure-JDK ECDSA P-256 identity generator, ASN.1 DER X.509 v3 self-signed certificate builder
 * (strictly compliant with Rust `rustls` / `webpki::EndEntityCert`), HKDF-SHA256 6-digit SAS
 * derivation (byte-identical to Desktop `trust.rs`), and TOFU trusted-peer store.
 */
object LanV2CryptoUtil {
    private val SAS_HKDF_INFO = "LIUXIA-LAN2-SAS-V1".toByteArray(StandardCharsets.US_ASCII)

    fun sha256(bytes: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(bytes)

    fun sha256Hex(bytes: ByteArray): String = bytesToHex(sha256(bytes))

    fun bytesToHex(bytes: ByteArray): String {
        val out = CharArray(bytes.size * 2)
        val hex = "0123456789abcdef"
        for (i in bytes.indices) {
            val v = bytes[i].toInt() and 0xFF
            out[i * 2] = hex[v ushr 4]
            out[i * 2 + 1] = hex[v and 0x0F]
        }
        return String(out)
    }

    fun hexToBytes(hex: String): ByteArray {
        val clean = hex.trim()
        require(clean.length % 2 == 0) { "十六进制长度必须为偶数" }
        val out = ByteArray(clean.length / 2)
        for (i in out.indices) {
            val hi = Character.digit(clean[i * 2], 16)
            val lo = Character.digit(clean[i * 2 + 1], 16)
            require(hi >= 0 && lo >= 0) { "包含非法十六进制字符" }
            out[i] = ((hi shl 4) or lo).toByte()
        }
        return out
    }

    fun isSha256Hex(value: String): Boolean =
        value.length == 64 && value.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }

    fun isFp16Hex(value: String): Boolean =
        value.length == 16 && value.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }

    fun constantTimeEquals(a: ByteArray, b: ByteArray): Boolean {
        if (a.size != b.size) return false
        var diff = 0
        for (i in a.indices) {
            diff = diff or (a[i].toInt() xor b[i].toInt())
        }
        return diff == 0
    }

    /**
     * Symmetric 6-digit SAS code matching Desktop `net/trust.rs::derive_sas_6` byte-for-byte.
     */
    fun deriveSas6(
        certSha256A: String,
        certSha256B: String,
        nonceA: ByteArray,
        nonceB: ByteArray
    ): String {
        require(nonceA.size == 32 && nonceB.size == 32) { "握手随机数必须为 32 字节" }
        val fpA = certSha256A.trim().lowercase(Locale.ROOT)
        val fpB = certSha256B.trim().lowercase(Locale.ROOT)
        val aFirst = comparePairs(fpA, nonceA, fpB, nonceB) <= 0
        val firstFp = if (aFirst) fpA else fpB
        val secondFp = if (aFirst) fpB else fpA
        val firstNonce = if (aFirst) nonceA else nonceB
        val secondNonce = if (aFirst) nonceB else nonceA

        val salt = (firstFp + secondFp).toByteArray(StandardCharsets.US_ASCII)
        val ikm = ByteArray(64)
        System.arraycopy(firstNonce, 0, ikm, 0, 32)
        System.arraycopy(secondNonce, 0, ikm, 32, 32)

        val okm = hkdfSha256(salt = salt, ikm = ikm, info = SAS_HKDF_INFO, length = 4)
        val unsigned = ByteBuffer.wrap(okm).int.toLong() and 0xFFFF_FFFFL
        val code = (unsigned % 1_000_000L).toInt()
        return String.format(Locale.ROOT, "%06d", code)
    }

    private fun comparePairs(fpA: String, nonceA: ByteArray, fpB: String, nonceB: ByteArray): Int {
        val cmpFp = fpA.compareTo(fpB)
        if (cmpFp != 0) return cmpFp
        for (i in 0 until 32) {
            val a = nonceA[i].toInt() and 0xFF
            val b = nonceB[i].toInt() and 0xFF
            if (a != b) return a - b
        }
        return 0
    }

    private fun hkdfSha256(salt: ByteArray, ikm: ByteArray, info: ByteArray, length: Int): ByteArray {
        val prk = hmacSha256(if (salt.isEmpty()) ByteArray(32) else salt, ikm)
        val out = ByteArrayOutputStream(length)
        var t = ByteArray(0)
        var counter = 1
        while (out.size() < length) {
            val mac = Mac.getInstance("HmacSHA256")
            mac.init(SecretKeySpec(prk, "HmacSHA256"))
            mac.update(t)
            mac.update(info)
            mac.update(counter.toByte())
            t = mac.doFinal()
            out.write(t)
            counter++
        }
        return out.toByteArray().copyOf(length)
    }

    private fun hmacSha256(key: ByteArray, data: ByteArray): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key, "HmacSHA256"))
        return mac.doFinal(data)
    }

    /**
     * Generates a fresh ECDSA P-256 keypair and self-signed X.509 v3 DER leaf certificate
     * accepted by both Conscrypt TLS 1.3 and Rust `rustls`/`webpki::EndEntityCert`.
     */
    fun generateIdentity(deviceId: String = UUID.randomUUID().toString()): LanV2Identity {
        val kpg = KeyPairGenerator.getInstance("EC")
        kpg.initialize(ECGenParameterSpec("secp256r1"), SecureRandom())
        val kp = kpg.generateKeyPair()
        val certDer = buildSelfSignedX509V3Der(deviceId, kp.public.encoded, kp.private)
        val cert = parseX509(certDer)
        cert.verify(kp.public)
        val keyDer = kp.private.encoded
        val sha = sha256Hex(certDer)
        return LanV2Identity(
            deviceId = deviceId,
            certDer = certDer,
            keyDer = keyDer,
            certificate = cert,
            privateKey = kp.private,
            certSha256 = sha,
            certFp16 = sha.substring(0, 16)
        )
    }

    fun parseX509(certDer: ByteArray): X509Certificate {
        val cf = CertificateFactory.getInstance("X.509")
        return cf.generateCertificate(ByteArrayInputStream(certDer)) as X509Certificate
    }

    fun parseEcPrivateKey(pkcs8Der: ByteArray): PrivateKey {
        val kf = KeyFactory.getInstance("EC")
        return kf.generatePrivate(PKCS8EncodedKeySpec(pkcs8Der))
    }

    /**
     * Builds a mutual-TLS 1.3 SSLContext using our device identity certificate.
     * Cryptographic ownership of the peer's leaf key is proven by TLS 1.3 CertificateVerify,
     * and TOFU fingerprint pinning is enforced immediately post-handshake before any app frame.
     */
    fun buildMutualTlsContext(identity: LanV2Identity): SSLContext {
        // Explicit X509ExtendedKeyManager guarantees Android Conscrypt ALWAYS presents our
        // self-signed ECDSA P-256 leaf cert during TLS 1.3 mTLS even when the Desktop server
        // sends an empty certificate_authorities list.
        val certChain = arrayOf(identity.certificate)
        val directKeyManager = object : X509ExtendedKeyManager() {
            override fun getClientAliases(keyType: String?, issuers: Array<out Principal>?): Array<String> =
                arrayOf("liuxia")

            override fun chooseClientAlias(
                keyType: Array<out String>?,
                issuers: Array<out Principal>?,
                socket: Socket?
            ): String = "liuxia"

            override fun chooseEngineClientAlias(
                keyType: Array<out String>?,
                issuers: Array<out Principal>?,
                engine: SSLEngine?
            ): String = "liuxia"

            override fun getServerAliases(keyType: String?, issuers: Array<out Principal>?): Array<String> =
                arrayOf("liuxia")

            override fun chooseServerAlias(
                keyType: String?,
                issuers: Array<out Principal>?,
                socket: Socket?
            ): String = "liuxia"

            override fun chooseEngineServerAlias(
                keyType: String?,
                issuers: Array<out Principal>?,
                engine: SSLEngine?
            ): String = "liuxia"

            override fun getCertificateChain(alias: String?): Array<X509Certificate> = certChain

            override fun getPrivateKey(alias: String?): PrivateKey = identity.privateKey
        }

        val tofuTrustManager = object : X509TrustManager {
            override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
                if (chain.isNullOrEmpty() || chain[0].encoded.isEmpty()) {
                    throw java.security.cert.CertificateException("对端未提供设备证书")
                }
            }

            override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
                if (chain.isNullOrEmpty() || chain[0].encoded.isEmpty()) {
                    throw java.security.cert.CertificateException("对端未提供设备证书")
                }
            }

            override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
        }

        val ctx = SSLContext.getInstance("TLSv1.3")
        ctx.init(arrayOf<KeyManager>(directKeyManager), arrayOf<TrustManager>(tofuTrustManager), SecureRandom())
        return ctx
    }

    // -------------------------------------------------------------------------
    // Minimal RFC 5280 / RFC 5758 ASN.1 DER X.509 v3 Certificate Encoder
    // -------------------------------------------------------------------------

    private fun buildSelfSignedX509V3Der(
        deviceId: String,
        spkiDer: ByteArray,
        privateKey: PrivateKey
    ): ByteArray {
        val cn = "liuxia-${deviceId.take(8)}"
        val dnsSan = "$deviceId.liuxia.local"

        // Version: [0] EXPLICIT INTEGER 2 (X.509 v3)
        val version = derExplicit(0, derInteger(BigInteger.valueOf(2)))

        // Positive 16-byte random serial number
        val serialBytes = ByteArray(16).also { SecureRandom().nextBytes(it) }
        serialBytes[0] = (serialBytes[0].toInt() and 0x7F).toByte()
        if (serialBytes.all { it == 0.toByte() }) serialBytes[15] = 1
        val serial = derInteger(BigInteger(1, serialBytes))

        // AlgorithmIdentifier: ecdsa-with-SHA256 (1.2.840.10045.4.3.2), NO parameters per RFC 5758!
        val sigAlgId = derSequence(derOid(intArrayOf(1, 2, 840, 10045, 4, 3, 2)))

        // Issuer & Subject: SEQUENCE { SET { SEQUENCE { OID commonName (2.5.4.3), UTF8String cn } } }
        val nameDer = derSequence(
            derSet(
                derSequence(
                    derOid(intArrayOf(2, 5, 4, 3)),
                    derUtf8String(cn)
                )
            )
        )

        // Validity: notBefore = now - 1 day, notAfter = now + 10 years (UTCTime for years <= 2049)
        val cal = Calendar.getInstance(TimeZone.getTimeZone("UTC"))
        cal.add(Calendar.DAY_OF_YEAR, -1)
        val notBefore = derTime(cal.time)
        cal.add(Calendar.DAY_OF_YEAR, 1)
        cal.add(Calendar.YEAR, 10)
        val notAfter = derTime(cal.time)
        val validity = derSequence(notBefore, notAfter)

        // Extensions [3] EXPLICIT SEQUENCE OF Extension:
        // 1. basicConstraints (2.5.29.19), critical=true, value = SEQUENCE {} (cA=FALSE -> end-entity!)
        val extBasicConstraints = derExtension(
            oid = intArrayOf(2, 5, 29, 19),
            critical = true,
            valueDer = derSequence()
        )
        // 2. keyUsage (2.5.29.15), critical=true, BIT STRING digitalSignature (bit 0 = 0x80, 7 unused bits)
        val extKeyUsage = derExtension(
            oid = intArrayOf(2, 5, 29, 15),
            critical = true,
            valueDer = derBitString(byteArrayOf(0x80.toByte()), unusedBits = 7)
        )
        // 3. extKeyUsage (2.5.29.37): serverAuth (1.3.6.1.5.5.7.3.1) + clientAuth (1.3.6.1.5.5.7.3.2)
        val extExtKeyUsage = derExtension(
            oid = intArrayOf(2, 5, 29, 37),
            critical = false,
            valueDer = derSequence(
                derOid(intArrayOf(1, 3, 6, 1, 5, 5, 7, 3, 1)),
                derOid(intArrayOf(1, 3, 6, 1, 5, 5, 7, 3, 2))
            )
        )
        // 4. subjectAltName (2.5.29.17): SEQUENCE { [2] IMPLICIT IA5String dnsSan }
        val sanEntry = derTlv(0x82, dnsSan.toByteArray(StandardCharsets.US_ASCII))
        val extSan = derExtension(
            oid = intArrayOf(2, 5, 29, 17),
            critical = false,
            valueDer = derSequence(sanEntry)
        )

        val extensions = derExplicit(
            3,
            derSequence(extBasicConstraints, extKeyUsage, extExtKeyUsage, extSan)
        )

        val tbsCert = derSequence(
            version,
            serial,
            sigAlgId,
            nameDer,
            validity,
            nameDer,
            spkiDer,
            extensions
        )

        val signer = Signature.getInstance("SHA256withECDSA")
        signer.initSign(privateKey)
        signer.update(tbsCert)
        val signatureBytes = signer.sign()

        return derSequence(
            tbsCert,
            sigAlgId,
            derBitString(signatureBytes, unusedBits = 0)
        )
    }

    private fun derExtension(oid: IntArray, critical: Boolean, valueDer: ByteArray): ByteArray {
        return if (critical) {
            derSequence(derOid(oid), derBoolean(true), derOctetString(valueDer))
        } else {
            derSequence(derOid(oid), derOctetString(valueDer))
        }
    }

    private fun derBoolean(v: Boolean): ByteArray = derTlv(0x01, byteArrayOf(if (v) 0xFF.toByte() else 0x00))

    private fun derInteger(v: BigInteger): ByteArray = derTlv(0x02, v.toByteArray())

    private fun derBitString(bytes: ByteArray, unusedBits: Int): ByteArray {
        val content = ByteArray(1 + bytes.size)
        content[0] = unusedBits.toByte()
        System.arraycopy(bytes, 0, content, 1, bytes.size)
        return derTlv(0x03, content)
    }

    private fun derOctetString(bytes: ByteArray): ByteArray = derTlv(0x04, bytes)

    private fun derUtf8String(text: String): ByteArray =
        derTlv(0x0C, text.toByteArray(StandardCharsets.UTF_8))

    private fun derTime(date: Date): ByteArray {
        val cal = Calendar.getInstance(TimeZone.getTimeZone("UTC")).apply { time = date }
        val year = cal.get(Calendar.YEAR)
        return if (year in 1950..2049) {
            val fmt = SimpleDateFormat("yyMMddHHmmss'Z'", Locale.US).apply {
                timeZone = TimeZone.getTimeZone("UTC")
            }
            derTlv(0x17, fmt.format(date).toByteArray(StandardCharsets.US_ASCII))
        } else {
            val fmt = SimpleDateFormat("yyyyMMddHHmmss'Z'", Locale.US).apply {
                timeZone = TimeZone.getTimeZone("UTC")
            }
            derTlv(0x18, fmt.format(date).toByteArray(StandardCharsets.US_ASCII))
        }
    }

    private fun derOid(arcs: IntArray): ByteArray {
        require(arcs.size >= 2)
        val out = ByteArrayOutputStream()
        out.write(arcs[0] * 40 + arcs[1])
        for (i in 2 until arcs.size) {
            var v = arcs[i]
            val stack = IntArray(5)
            var len = 0
            stack[len++] = v and 0x7F
            v = v ushr 7
            while (v > 0) {
                stack[len++] = (v and 0x7F) or 0x80
                v = v ushr 7
            }
            for (j in len - 1 downTo 0) {
                out.write(stack[j])
            }
        }
        return derTlv(0x06, out.toByteArray())
    }

    private fun derSequence(vararg elements: ByteArray): ByteArray = derConstructed(0x30, elements)

    private fun derSet(vararg elements: ByteArray): ByteArray = derConstructed(0x31, elements)

    private fun derExplicit(tagNumber: Int, inner: ByteArray): ByteArray = derTlv(0xA0 or tagNumber, inner)

    private fun derConstructed(tag: Int, elements: Array<out ByteArray>): ByteArray {
        val out = ByteArrayOutputStream()
        for (el in elements) out.write(el)
        return derTlv(tag, out.toByteArray())
    }

    private fun derTlv(tag: Int, content: ByteArray): ByteArray {
        val out = ByteArrayOutputStream(2 + content.size)
        out.write(tag)
        val len = content.size
        when {
            len < 0x80 -> out.write(len)
            len <= 0xFF -> {
                out.write(0x81)
                out.write(len)
            }
            len <= 0xFFFF -> {
                out.write(0x82)
                out.write((len ushr 8) and 0xFF)
                out.write(len and 0xFF)
            }
            else -> {
                out.write(0x83)
                out.write((len ushr 16) and 0xFF)
                out.write((len ushr 8) and 0xFF)
                out.write(len and 0xFF)
            }
        }
        out.write(content)
        return out.toByteArray()
    }
}

class LanV2IdentityStore(private val dataDir: File) {
    private val identityFile = File(dataDir, "lan2_identity.json")
    private val trustedFile = File(dataDir, "lan2_trusted_peers.json")
    private val lock = Any()

    @Volatile
    private var cachedIdentity: LanV2Identity? = null
    private val trustedPeers = LinkedHashMap<String, LanV2TrustedPeer>()

    init {
        dataDir.mkdirs()
        loadTrustedPeersLocked()
    }

    fun getOrCreateIdentity(): LanV2Identity {
        cachedIdentity?.let { return it }
        synchronized(lock) {
            cachedIdentity?.let { return it }
            val loaded = runCatching {
                if (!identityFile.exists()) return@runCatching null
                val json = JSONObject(identityFile.readText(StandardCharsets.UTF_8))
                val deviceId = json.optString("deviceId").trim()
                val certHex = json.optString("certDerHex").trim()
                val keyHex = json.optString("keyDerHex").trim()
                if (deviceId.isEmpty() || certHex.isEmpty() || keyHex.isEmpty()) return@runCatching null
                val certDer = LanV2CryptoUtil.hexToBytes(certHex)
                val keyDer = LanV2CryptoUtil.hexToBytes(keyHex)
                val cert = LanV2CryptoUtil.parseX509(certDer)
                val key = LanV2CryptoUtil.parseEcPrivateKey(keyDer)
                cert.verify(cert.publicKey)
                val sha = LanV2CryptoUtil.sha256Hex(certDer)
                LanV2Identity(
                    deviceId = deviceId,
                    certDer = certDer,
                    keyDer = keyDer,
                    certificate = cert,
                    privateKey = key,
                    certSha256 = sha,
                    certFp16 = sha.substring(0, 16)
                )
            }.getOrNull()

            val resolved = loaded ?: LanV2CryptoUtil.generateIdentity().also { fresh ->
                persistIdentityLocked(fresh)
            }
            cachedIdentity = resolved
            return resolved
        }
    }

    fun hasTrustedEntry(deviceId: String): Boolean = synchronized(lock) {
        trustedPeers.containsKey(deviceId.trim())
    }

    fun isPeerTrusted(deviceId: String, certSha256: String): Boolean = synchronized(lock) {
        val entry = trustedPeers[deviceId.trim()] ?: return false
        val clean = certSha256.trim().lowercase(Locale.ROOT)
        LanV2CryptoUtil.isSha256Hex(clean) &&
            LanV2CryptoUtil.constantTimeEquals(
                entry.certSha256.toByteArray(StandardCharsets.US_ASCII),
                clean.toByteArray(StandardCharsets.US_ASCII)
            )
    }

    fun checkTrustOrReject(deviceId: String, certSha256: String): Result<Boolean> = synchronized(lock) {
        val cleanId = deviceId.trim()
        val entry = trustedPeers[cleanId] ?: return Result.success(false)
        val cleanSha = certSha256.trim().lowercase(Locale.ROOT)
        if (LanV2CryptoUtil.isSha256Hex(cleanSha) &&
            LanV2CryptoUtil.constantTimeEquals(
                entry.certSha256.toByteArray(StandardCharsets.US_ASCII),
                cleanSha.toByteArray(StandardCharsets.US_ASCII)
            )
        ) {
            Result.success(true)
        } else {
            Result.failure(SecurityException("设备证书指纹不匹配，疑似伪造身份，已拒绝连接"))
        }
    }

    fun upsertTrustedPeer(peer: LanV2TrustedPeer): Result<Unit> = synchronized(lock) {
        val cleanId = peer.deviceId.trim()
        val cleanSha = peer.certSha256.trim().lowercase(Locale.ROOT)
        if (cleanId.isEmpty() || !LanV2CryptoUtil.isSha256Hex(cleanSha)) {
            return Result.failure(IllegalArgumentException("无效的设备信任记录"))
        }
        val existing = trustedPeers[cleanId]
        if (existing != null && !existing.certSha256.equals(cleanSha, ignoreCase = true)) {
            return Result.failure(SecurityException("设备证书指纹变更，已拒绝自动覆盖"))
        }
        trustedPeers[cleanId] = peer.copy(
            deviceId = cleanId,
            certSha256 = cleanSha,
            autoAccept = existing?.autoAccept ?: peer.autoAccept,
            syncClipboard = existing?.syncClipboard ?: peer.syncClipboard,
            lastSeenMs = System.currentTimeMillis()
        )
        persistTrustedPeersLocked()
        Result.success(Unit)
    }

    fun listTrustedPeers(): List<LanV2TrustedPeer> = synchronized(lock) {
        trustedPeers.values.toList()
    }

    private fun loadTrustedPeersLocked() {
        trustedPeers.clear()
        if (!trustedFile.exists()) return
        runCatching {
            val arr = JSONArray(trustedFile.readText(StandardCharsets.UTF_8))
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                val id = o.optString("deviceId").trim()
                val sha = o.optString("certSha256").trim().lowercase(Locale.ROOT)
                if (id.isNotEmpty() && LanV2CryptoUtil.isSha256Hex(sha)) {
                    trustedPeers[id] = LanV2TrustedPeer(
                        deviceId = id,
                        displayName = o.optString("displayName", "电脑设备"),
                        platform = o.optString("platform", "windows"),
                        certSha256 = sha,
                        autoAccept = o.optBoolean("autoAccept", false),
                        syncClipboard = o.optBoolean("syncClipboard", true),
                        lastSeenMs = o.optLong("lastSeenMs", 0L)
                    )
                }
            }
        }
    }

    private fun persistIdentityLocked(id: LanV2Identity) {
        dataDir.mkdirs()
        val json = JSONObject().apply {
            put("deviceId", id.deviceId)
            put("certDerHex", LanV2CryptoUtil.bytesToHex(id.certDer))
            put("keyDerHex", LanV2CryptoUtil.bytesToHex(id.keyDer))
        }.toString(2)
        writeAtomic(identityFile, json.toByteArray(StandardCharsets.UTF_8))
    }

    private fun persistTrustedPeersLocked() {
        dataDir.mkdirs()
        val arr = JSONArray()
        for (p in trustedPeers.values) {
            arr.put(
                JSONObject().apply {
                    put("deviceId", p.deviceId)
                    put("displayName", p.displayName)
                    put("platform", p.platform)
                    put("certSha256", p.certSha256)
                    put("autoAccept", p.autoAccept)
                    put("syncClipboard", p.syncClipboard)
                    put("lastSeenMs", p.lastSeenMs)
                }
            )
        }
        writeAtomic(trustedFile, arr.toString(2).toByteArray(StandardCharsets.UTF_8))
    }

    private fun writeAtomic(target: File, bytes: ByteArray) {
        val tmp = File(target.parentFile, "${target.name}.tmp")
        tmp.writeBytes(bytes)
        if (!tmp.renameTo(target)) {
            target.writeBytes(bytes)
            tmp.delete()
        }
    }
}
