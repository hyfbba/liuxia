package com.liuxia.core.network

object PiiScrubber {
    private val androidStoragePath = Regex("""/(?:storage|sdcard|data/user/\d+|data/data|mnt)/[^\s:,'"]+""")
    private val contentUri = Regex("""content://[^\s:,'"]+""")
    private val windowsPath = Regex("""[A-Za-z]:\\[^\s:,'"]+""")
    private val querySecret = Regex("""(?i)([?&](?:pin|token|password|secret)=)[^&\s'"]+""")
    private val cnPhone = Regex("""(?<!\d)1[3-9]\d{9}(?!\d)""")
    private val emailRegex = Regex("""[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}""")

    fun scrubStackTrace(raw: String): String {
        val scrubbed = raw
            .replace(androidStoragePath, "<已脱敏路径>")
            .replace(contentUri, "<已脱敏URI>")
            .replace(windowsPath, "<已脱敏路径>")
            .replace(querySecret, "$1<已脱敏>")
            .replace(emailRegex, "<已脱敏邮箱>")
            .replace(cnPhone, "<已脱敏号码>")
        if (scrubbed.length <= 8000) return scrubbed
        // Preserve head stack trace (6000 chars) + tail recent breadcrumbs (1900 chars)
        return scrubbed.take(6000) + "\n...<已省略中间日志>...\n" + scrubbed.takeLast(1900)
    }
}
