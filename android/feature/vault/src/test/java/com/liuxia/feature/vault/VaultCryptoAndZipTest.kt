package com.liuxia.feature.vault

import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

class VaultCryptoAndZipTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    @Test
    fun matchesWebCrossLanguageGoldenVectorByteForByteAndRejectsTampering() {
        // Locate shared docs/test-vectors/lxvault-golden.json from module working directory
        val goldenFile = listOf(
            File("../../../docs/test-vectors/lxvault-golden.json"),
            File("../../docs/test-vectors/lxvault-golden.json"),
            File("docs/test-vectors/lxvault-golden.json")
        ).first { it.exists() }

        val golden = JSONObject(goldenFile.readText(Charsets.UTF_8))
        val password = golden.getString("password")
        val salt = hexToBytes(golden.getString("saltHex"))
        val baseNonce = hexToBytes(golden.getString("baseNonceHex"))
        val chunkSize = golden.getInt("chunkSize")
        val metaObj = golden.getJSONObject("meta")
        val meta = LxVaultMeta(
            fileName = metaObj.getString("fileName"),
            mimeType = metaObj.getString("mimeType"),
            originalSize = metaObj.getLong("originalSize")
        )
        val plaintext = golden.getString("plaintextUtf8").toByteArray(Charsets.UTF_8)
        val expectedCipher = hexToBytes(golden.getString("ciphertextHex"))

        // 1. Encrypt with deterministic golden params -> exact byte-for-byte match with TypeScript WebCrypto!
        val encOut = ByteArrayOutputStream()
        LxVaultCrypto.encrypt(
            input = ByteArrayInputStream(plaintext),
            output = encOut,
            meta = meta,
            password = password,
            salt = salt,
            baseNonce = baseNonce,
            chunkSize = chunkSize
        )
        assertArrayEquals(expectedCipher, encOut.toByteArray())

        // 2. Decrypt TypeScript-generated golden vector in Kotlin
        val decOut = ByteArrayOutputStream()
        val decodedMeta = LxVaultCrypto.decrypt(ByteArrayInputStream(expectedCipher), decOut, password)
        assertEquals(meta, decodedMeta)
        assertArrayEquals(plaintext, decOut.toByteArray())

        // 3. Review Focus #3: tampered byte and truncated trailer must fail cleanly
        val tampered = expectedCipher.copyOf()
        tampered[tampered.size - 10] = (tampered[tampered.size - 10].toInt() xor 0x01).toByte()
        var tamperedRejected = false
        try {
            LxVaultCrypto.decrypt(ByteArrayInputStream(tampered), ByteArrayOutputStream(), password)
        } catch (_: Throwable) {
            tamperedRejected = true
        }
        assertTrue("tampered ciphertext must fail authentication", tamperedRejected)

        val truncated = expectedCipher.copyOf(expectedCipher.size - 4)
        var truncatedRejected = false
        try {
            LxVaultCrypto.decrypt(ByteArrayInputStream(truncated), ByteArrayOutputStream(), password)
        } catch (_: Throwable) {
            truncatedRejected = true
        }
        assertTrue("truncated final marker must fail", truncatedRejected)
    }

    @Test
    fun safeZipBlocksZipSlipTraversalAttacks() {
        val maliciousZip = tempFolder.newFile("evil.zip")
        ZipOutputStream(maliciousZip.outputStream()).use { zos ->
            zos.putNextEntry(ZipEntry("../../evil.txt"))
            zos.write("pwned".toByteArray())
            zos.closeEntry()
        }

        val targetDir = tempFolder.newFolder("extract_here")
        var blocked = false
        try {
            SafeZipManager.unzipSafely(maliciousZip.inputStream(), targetDir)
        } catch (_: SecurityException) {
            blocked = true
        }
        assertTrue("Zip Slip traversal MUST throw SecurityException", blocked)
        assertFalse(File(tempFolder.root, "evil.txt").exists())
    }

    private fun hexToBytes(hex: String): ByteArray {
        return ByteArray(hex.length / 2) { i ->
            hex.substring(i * 2, i * 2 + 2).toInt(16).toByte()
        }
    }
}
