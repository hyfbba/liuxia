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

    @Test
    fun decryptFileDeletesPartialPlaintextOnMidStreamTamperAndSafeZipRollsBackAndBlocksZipBomb() {
        // 1. Multi-chunk .lxvault tampered in chunk 2 -> decryptFile MUST delete partial dest file!
        val src = tempFolder.newFile("secret_multi.bin")
        src.writeBytes(ByteArray(150 * 1024) { (it * 13 + 7).toByte() })
        val vault = tempFolder.newFile("secret_multi.lxvault")
        LxVaultCrypto.encryptFile(src, vault, LxVaultMeta(src.name, "application/octet-stream", src.length()), "Pass#2026")

        val encBytes = vault.readBytes()
        encBytes[encBytes.size - 24] = (encBytes[encBytes.size - 24].toInt() xor 0xFF).toByte()
        val tamperedVault = tempFolder.newFile("tampered.lxvault").apply { writeBytes(encBytes) }
        val destPlain = File(tempFolder.root, "partial_should_be_deleted.tmp")

        var decFailed = false
        try {
            LxVaultCrypto.decryptFile(tamperedVault, destPlain, "Pass#2026")
        } catch (_: Throwable) {
            decFailed = true
        }
        assertTrue("tampered multi-chunk file must fail decryption", decFailed)
        assertFalse("partial plaintext MUST be deleted on decryption failure", destPlain.exists())

        // 2. SafeZipManager rolls back earlier valid files if a later entry triggers Zip Slip
        val mixedZip = tempFolder.newFile("mixed_slip.zip")
        ZipOutputStream(mixedZip.outputStream()).use { zos ->
            zos.putNextEntry(ZipEntry("good.txt"))
            zos.write("valid-first-entry".toByteArray())
            zos.closeEntry()
            zos.putNextEntry(ZipEntry("../../escape.txt"))
            zos.write("bad".toByteArray())
            zos.closeEntry()
        }
        val rollDir = tempFolder.newFolder("rollback_dir")
        var slipThrown = false
        try {
            SafeZipManager.unzipSafely(mixedZip.inputStream(), rollDir)
        } catch (_: SecurityException) {
            slipThrown = true
        }
        assertTrue(slipThrown)
        assertFalse("good.txt must be rolled back when Zip Slip aborts extraction", File(rollDir, "good.txt").exists())

        // 3. Zip bomb exceeding maxTotalBytes must fail and roll back
        val bombZip = tempFolder.newFile("bomb.zip")
        ZipOutputStream(bombZip.outputStream()).use { zos ->
            zos.putNextEntry(ZipEntry("huge.bin"))
            zos.write(ByteArray(32 * 1024))
            zos.closeEntry()
        }
        val bombDir = tempFolder.newFolder("bomb_dir")
        var bombBlocked = false
        try {
            SafeZipManager.unzipSafely(bombZip.inputStream(), bombDir, maxTotalBytes = 4096L)
        } catch (_: SecurityException) {
            bombBlocked = true
        }
        assertTrue("zip bomb over maxTotalBytes must be blocked", bombBlocked)
        assertFalse(File(bombDir, "huge.bin").exists())
    }

    private fun hexToBytes(hex: String): ByteArray {
        return ByteArray(hex.length / 2) { i ->
            hex.substring(i * 2, i * 2 + 2).toInt(16).toByte()
        }
    }
}
