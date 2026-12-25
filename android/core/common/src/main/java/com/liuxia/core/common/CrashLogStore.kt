package com.liuxia.core.common

import android.content.Context
import android.os.Build
import java.io.File
import java.io.PrintWriter
import java.io.StringWriter
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Unified local crash & runtime breadcrumb diagnostic store (strictly size-bounded so the
 * app never grows in storage). Powers both local inspection and one-click scrubbed diagnostic
 * upload to the LiuXia Admin Smart Log Parser.
 */
object CrashLogStore {
    private const val CRASH_FILE = "last_crash_diagnostic.txt"
    private const val RUNTIME_FILE = "runtime_breadcrumbs.log"
    private const val MAX_CRASH_CHARS = 12_000
    private const val MAX_RUNTIME_BYTES = 24 * 1024

    @Volatile
    private var appVersion: String = "1.2.0"

    fun installGlobalHandler(context: Context, versionName: String) {
        appVersion = versionName
        val appCtx = context.applicationContext
        logEvent(appCtx, "app", "INFO", "流匣启动完成 · v$versionName · Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})")

        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
            runCatching {
                val sw = StringWriter()
                throwable.printStackTrace(PrintWriter(sw))
                val ts = nowStamp()
                val body = buildString {
                    appendLine("时间：$ts")
                    appendLine("版本：$versionName · Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})")
                    appendLine("设备：${Build.BRAND} ${Build.MODEL}")
                    appendLine("线程：${thread.name}")
                    appendLine("摘要：${throwable::class.java.simpleName}: ${throwable.message.orEmpty()}")
                    appendLine("---")
                    append(sw.toString().take(MAX_CRASH_CHARS))
                }
                File(appCtx.filesDir, CRASH_FILE).writeText(body, Charsets.UTF_8)
                logEvent(appCtx, "crash", "FATAL", "${throwable::class.java.simpleName}: ${throwable.message.orEmpty()}")
            }
            previous?.uncaughtException(thread, throwable)
        }
    }

    @Synchronized
    fun logEvent(context: Context, module: String, level: String, message: String) {
        runCatching {
            val file = File(context.applicationContext.filesDir, RUNTIME_FILE)
            val line = "[${nowStamp()}] [$level] [$module] ${message.replace('\n', ' ').take(320)}\n"
            file.appendText(line, Charsets.UTF_8)
            if (file.length() > MAX_RUNTIME_BYTES) {
                val text = file.readText(Charsets.UTF_8)
                val trimmed = text.takeLast(MAX_RUNTIME_BYTES / 2)
                val cleanStart = trimmed.indexOf('\n').let { if (it > 0) trimmed.substring(it + 1) else trimmed }
                file.writeText(cleanStart, Charsets.UTF_8)
            }
        }
    }

    fun readLastCrash(context: Context): String? {
        val f = File(context.applicationContext.filesDir, CRASH_FILE)
        if (!f.exists() || f.length() == 0L) return null
        return runCatching { f.readText(Charsets.UTF_8) }.getOrNull()
    }

    fun readRecentBreadcrumbs(context: Context, maxLines: Int = 60): String {
        val f = File(context.applicationContext.filesDir, RUNTIME_FILE)
        if (!f.exists() || f.length() == 0L) return ""
        return runCatching {
            f.readLines(Charsets.UTF_8).takeLast(maxLines).joinToString("\n")
        }.getOrDefault("")
    }

    fun buildDiagnosticBundle(context: Context, includeBreadcrumbs: Boolean = true): String {
        val crash = readLastCrash(context)
        val crumbs = if (includeBreadcrumbs) readRecentBreadcrumbs(context, 70) else ""
        return buildString {
            appendLine("=== 流匣客户端运行环境 ===")
            appendLine("应用版本：$appVersion | 设备：${Build.BRAND} ${Build.MODEL} | Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})")
            appendLine("ABI：${Build.SUPPORTED_ABIS.joinToString(",")}")
            if (!crash.isNullOrBlank()) {
                appendLine()
                appendLine("=== 最近未捕获异常堆栈 ===")
                appendLine(crash)
            }
            if (crumbs.isNotBlank()) {
                appendLine()
                appendLine("=== 最近运行轨迹（已自动限制体积） ===")
                appendLine(crumbs)
            }
        }.trim()
    }

    fun clear(context: Context) {
        runCatching { File(context.applicationContext.filesDir, CRASH_FILE).delete() }
    }

    fun clearAll(context: Context) {
        runCatching { File(context.applicationContext.filesDir, CRASH_FILE).delete() }
        runCatching { File(context.applicationContext.filesDir, RUNTIME_FILE).delete() }
    }

    private fun nowStamp(): String = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.CHINA).format(Date())
}
