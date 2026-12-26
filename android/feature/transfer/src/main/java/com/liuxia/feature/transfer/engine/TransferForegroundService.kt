package com.liuxia.feature.transfer.engine

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * Android 14/15/16 (targetSdk 36) compliant dataSync foreground service for transfer keep-alive.
 * Handles Android 15+ dataSync `onTimeout`, avoids start/stop notification races, and throttles
 * progress refreshes via NotificationManager once running.
 */
class TransferForegroundService : Service() {

    override fun onCreate() {
        super.onCreate()
        ensureChannel(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val title = intent?.getStringExtra(EXTRA_TITLE) ?: "流匣正在传输文件"
        val progress = intent?.getIntExtra(EXTRA_PROGRESS, 0) ?: 0
        val notification = buildNotification(this, title, progress)

        // Always satisfy startForegroundService() contract first before deciding to stop
        val started = runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ServiceCompat.startForeground(
                    this,
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
                )
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
            true
        }.getOrDefault(false)

        if (!started || intent?.action == ACTION_STOP || !startRequested.get()) {
            isRunning.set(false)
            startRequested.set(false)
            runCatching { ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE) }
            stopSelf(startId)
            return START_NOT_STICKY
        }

        isRunning.set(true)
        return START_NOT_STICKY
    }

    override fun onTimeout(startId: Int) {
        handleFgsTimeout(startId)
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        handleFgsTimeout(startId)
    }

    private fun handleFgsTimeout(startId: Int) {
        isRunning.set(false)
        startRequested.set(false)
        runCatching { ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE) }
        stopSelf(startId)
    }

    override fun onDestroy() {
        isRunning.set(false)
        startRequested.set(false)
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        private const val CHANNEL_ID = "liuxia_transfer_channel"
        private const val NOTIFICATION_ID = 2048
        const val ACTION_STOP = "com.liuxia.transfer.STOP"
        const val EXTRA_TITLE = "title"
        const val EXTRA_PROGRESS = "progress"

        private val isRunning = AtomicBoolean(false)
        private val startRequested = AtomicBoolean(false)
        private val lastNotifyAtMs = AtomicLong(0L)
        private val fgsBlockedUntilMs = AtomicLong(0L)

        private fun ensureChannel(context: Context) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val mgr = context.getSystemService(NotificationManager::class.java) ?: return
                if (mgr.getNotificationChannel(CHANNEL_ID) == null) {
                    val ch = NotificationChannel(
                        CHANNEL_ID,
                        "文件跨端传输进度",
                        NotificationManager.IMPORTANCE_LOW
                    )
                    mgr.createNotificationChannel(ch)
                }
            }
        }

        private fun buildNotification(context: Context, title: String, progress: Int): Notification {
            val pct = progress.coerceIn(0, 100)
            return NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.stat_sys_upload)
                .setContentTitle(title)
                .setContentText(if (pct in 1..99) "传输进度 $pct%" else "局域网加密通道已保活")
                .setProgress(100, pct, pct <= 0)
                .setOnlyAlertOnce(true)
                .setOngoing(true)
                .build()
        }

        fun update(context: Context, title: String, progress: Int) {
            val now = System.currentTimeMillis()
            val prev = lastNotifyAtMs.get()
            if (isRunning.get() || !startRequested.compareAndSet(false, true)) {
                if (progress in 1..99 && now - prev < 400L) return
                lastNotifyAtMs.set(now)
                if (isRunning.get()) {
                    runCatching {
                        ensureChannel(context)
                        val mgr = context.getSystemService(NotificationManager::class.java)
                        mgr?.notify(NOTIFICATION_ID, buildNotification(context, title, progress))
                    }
                }
                return
            }

            if (now < fgsBlockedUntilMs.get()) {
                startRequested.set(false)
                return
            }

            lastNotifyAtMs.set(now)
            val launched = runCatching {
                val i = Intent(context, TransferForegroundService::class.java).apply {
                    putExtra(EXTRA_TITLE, title)
                    putExtra(EXTRA_PROGRESS, progress)
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(i)
                } else {
                    context.startService(i)
                }
                true
            }.getOrDefault(false)
            if (!launched) {
                startRequested.set(false)
                // Avoid spamming startForegroundService() every 120ms if Android blocked background FGS launch
                fgsBlockedUntilMs.set(now + 10_000L)
            }
        }

        fun stop(context: Context) {
            fgsBlockedUntilMs.set(0L)
            val wasRequested = startRequested.getAndSet(false)
            val wasRunning = isRunning.getAndSet(false)
            if (!wasRequested && !wasRunning) return
            // Only call stopService() if onStartCommand() already satisfied startForeground();
            // otherwise let the queued onStartCommand() satisfy startForeground() and immediately stopSelf()
            // so Android never throws ForegroundServiceDidNotStartInTimeException on fast transfers!
            if (wasRunning) {
                runCatching {
                    context.stopService(Intent(context, TransferForegroundService::class.java))
                }
                runCatching {
                    val mgr = context.getSystemService(NotificationManager::class.java)
                    mgr?.cancel(NOTIFICATION_ID)
                }
            }
        }
    }
}
