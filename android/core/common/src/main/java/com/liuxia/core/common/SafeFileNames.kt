package com.liuxia.core.common

object SafeFileNames {
    private val invalidChars = Regex("[<>:\"/\\\\|?*\\u0000-\\u001f]")

    fun sanitize(raw: String): String {
        val segments = raw.replace('\\', '/')
            .split('/')
            .filter { it.isNotEmpty() && it != "." && it != ".." }
        val leaf = segments.lastOrNull().orEmpty()
        val cleaned = leaf.replace(invalidChars, "_").trim()
        if (cleaned.isEmpty() || cleaned.all { it == '.' }) {
            return "未命名文件"
        }
        return cleaned.take(180)
    }

    fun resolveUnique(raw: String, existing: Set<String>): String {
        val safe = sanitize(raw)
        if (safe !in existing) return safe
        val dot = safe.lastIndexOf('.')
        val hasExt = dot > 0 && dot < safe.length - 1
        val stem = if (hasExt) safe.substring(0, dot) else safe
        val ext = if (hasExt) safe.substring(dot) else ""

        for (i in 1..9999) {
            val candidate = "$stem ($i)$ext"
            if (candidate !in existing) return candidate
        }
        return "${stem}_${System.currentTimeMillis()}$ext"
    }

    fun formatBytes(bytes: Long): String {
        if (bytes <= 0L) return "0 B"
        val units = arrayOf("B", "KB", "MB", "GB", "TB")
        var v = bytes.toDouble()
        var idx = 0
        while (v >= 1024.0 && idx < units.lastIndex) {
            v /= 1024.0
            idx++
        }
        return if (idx == 0 || v >= 100.0) {
            "${v.toLong()} ${units[idx]}"
        } else {
            String.format("%.1f %s", v, units[idx])
        }
    }
}
