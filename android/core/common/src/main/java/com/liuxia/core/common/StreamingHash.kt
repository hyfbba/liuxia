package com.liuxia.core.common

import java.io.File
import java.io.InputStream
import java.security.MessageDigest

object StreamingHash {
    fun sha256Hex(file: File): String = file.inputStream().use { digestHex(it, "SHA-256") }

    fun md5Hex(file: File): String = file.inputStream().use { digestHex(it, "MD5") }

    fun sha256Hex(input: InputStream): String = digestHex(input, "SHA-256")

    fun sha256Hex(bytes: ByteArray): String {
        val md = MessageDigest.getInstance("SHA-256")
        return md.digest(bytes).toHexString()
    }

    fun digestHex(input: InputStream, algorithm: String): String {
        val md = MessageDigest.getInstance(algorithm)
        val buf = ByteArray(64 * 1024)
        while (true) {
            val read = input.read(buf)
            if (read < 0) break
            if (read > 0) md.update(buf, 0, read)
        }
        return md.digest().toHexString()
    }

    fun ByteArray.toHexString(): String = joinToString(separator = "") { "%02x".format(it) }
}
