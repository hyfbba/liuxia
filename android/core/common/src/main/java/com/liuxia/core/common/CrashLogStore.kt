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
 * Lightweight local-only crash diagnostic recorder so unexpected runtime issues can be
 * inspected and copied inside "我的 -> 本地诊断日志" without uploading any private user data.
 */
object CrashLogStore {
    private const val FILE_NAME = "last_crash_diagnostic.txt"
    private const val MAX_CHARS = 8192

    fun installGlobalHandler(context: Context, versionName: String) {
        val appCtx = context.applicationContext
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
            runCatching {
                val sw = StringWriter()
                throwable.printStackTrace(PrintWriter(sw))
                val ts = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.CHINA).format(Date())
                val body = buildString {
                    appendLine("时间：$ts")
                    appendLine("版本：$versionName · Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})")
                    appendLine("设备：${Build.BRAND} ${Build.MODEL}")
                    appendLine("线程：${thread.name}")
                    appendLine("摘要：${throwable::class.java.simpleName}: ${throwable.message.orEmpty()}")
                    appendLine("---")
                    append(sw.toString().take(MAX_CHARS))
                }
                File(appCtx.filesDir, FILE_NAME).writeText(body, Charsets.UTF_8)
            }
            previous?.uncaughtException(thread, throwable)
        }
    }

    fun readLastCrash(context: Context): String? {
        val f = File(context.applicationContext.filesDir, FILE_NAME)
        if (!f.exists() || f.length() == 0L) return null
        return runCatching { f.readText(Charsets.UTF_8) }.getOrNull()
    }

    fun clear(context: Context) {
        runCatching { File(context.applicationContext.filesDir, FILE_NAME).delete() }
    }
}
