package com.liuxia.core.network

object PiiScrubber {
    private val androidStoragePath = Regex("""/(?:storage|sdcard|data/user/\d+|data/data|mnt)/[^\s:,'"]+""")
    private val windowsPath = Regex("""[A-Za-z]:\\[^\s:,'"]+""")
    private val cnPhone = Regex("""(?<!\d)1[3-9]\d{9}(?!\d)""")
    private val emailRegex = Regex("""[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}""")

    fun scrubStackTrace(raw: String): String {
        return raw
            .replace(androidStoragePath, "<已脱敏路径>")
            .replace(windowsPath, "<已脱敏路径>")
            .replace(emailRegex, "<已脱敏邮箱>")
            .replace(cnPhone, "<已脱敏号码>")
            .take(8000)
    }
}
