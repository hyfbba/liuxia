package com.liuxia.app

import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.Build
import com.liuxia.core.network.DevicePresencePayload
import com.liuxia.core.network.EndpointStore
import kotlin.math.roundToInt

/**
 * Privacy-respecting foreground device metadata collector (zero sensitive permissions).
 * Reads only standard Build/Display/Memory/Connectivity/Battery sticky properties so the
 * administrator console can observe real online Android devices in real time.
 */
object DevicePresenceCollector {
    fun collect(
        context: Context,
        endpointStore: EndpointStore,
        currentView: String,
        status: String = "online"
    ): DevicePresencePayload {
        val brand = Build.BRAND.orEmpty().trim()
        val model = Build.MODEL.orEmpty().trim()
        val customName = endpointStore.getCustomDeviceName().trim()
        val deviceName = when {
            customName.isNotBlank() -> customName
            brand.isNotBlank() && model.isNotBlank() && !model.contains(brand, ignoreCase = true) ->
                "${brand.replaceFirstChar { it.uppercase() }} $model"
            model.isNotBlank() -> model
            else -> "安卓手机"
        }

        val dm = context.resources.displayMetrics
        val screenRes = if (dm.widthPixels > 0 && dm.heightPixels > 0) {
            "${dm.widthPixels}×${dm.heightPixels}"
        } else {
            ""
        }

        val cores = Runtime.getRuntime().availableProcessors().coerceAtLeast(1)
        val totalRamGb = runCatching {
            val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
            val memInfo = ActivityManager.MemoryInfo()
            am?.getMemoryInfo(memInfo)
            if (memInfo.totalMem > 0L) {
                (memInfo.totalMem.toDouble() / (1024.0 * 1024.0 * 1024.0)).roundToInt().coerceAtLeast(1)
            } else {
                0
            }
        }.getOrDefault(0)
        val hardwareSpec = buildString {
            append("${cores} 核")
            if (totalRamGb > 0) append(" · ${totalRamGb}G 内存")
        }

        val networkType = resolveNetworkType(context)
        val (batteryLevel, isCharging) = readBatteryState(context)
        val primaryAbi = Build.SUPPORTED_ABIS.firstOrNull().orEmpty().ifBlank { "arm64-v8a" }

        return DevicePresencePayload(
            deviceId = endpointStore.getDeviceHash(),
            status = status,
            deviceName = deviceName,
            brand = brand,
            model = model,
            osVersion = Build.VERSION.RELEASE.orEmpty(),
            androidSdk = Build.VERSION.SDK_INT,
            appVersion = BuildConfig.VERSION_NAME,
            versionCode = BuildConfig.VERSION_CODE,
            abi = primaryAbi,
            screenRes = screenRes,
            hardwareSpec = hardwareSpec,
            networkType = networkType,
            batteryLevel = batteryLevel,
            isCharging = isCharging,
            currentView = currentView
        )
    }

    private fun resolveNetworkType(context: Context): String {
        return runCatching {
            val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
                ?: return@runCatching ""
            val caps = cm.getNetworkCapabilities(cm.activeNetwork) ?: return@runCatching ""
            when {
                caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "Wi-Fi"
                caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "有线网络"
                caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "移动网络"
                else -> "在线网络"
            }
        }.getOrDefault("")
    }

    private fun readBatteryState(context: Context): Pair<Int?, Boolean> {
        return runCatching {
            val sticky = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
                ?: return@runCatching (null to false)
            val level = sticky.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
            val scale = sticky.getIntExtra(BatteryManager.EXTRA_SCALE, -1)
            val status = sticky.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
            val pct = if (level >= 0 && scale > 0) ((level * 100f) / scale).roundToInt().coerceIn(0, 100) else null
            val charging = status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL
            pct to charging
        }.getOrDefault(null to false)
    }
}
