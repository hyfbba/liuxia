package com.liuxia.core.network

import org.json.JSONObject

object RealtimePushParser {

    fun parseAnnouncementsPayload(payload: JSONObject?, appVersion: String): List<AnnouncementDto> {
        if (payload == null) return emptyList()
        val arr = payload.optJSONArray("announcements") ?: return emptyList()
        val out = mutableListOf<AnnouncementDto>()
        val ver = appVersion.trim()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val id = o.optLong("id", 0L)
            if (id <= 0L) continue
            val targetVer = o.optString("targetVersion", "").trim()
            if (targetVer.isNotEmpty() && ver.isNotEmpty()) {
                val matches = targetVer.equals(ver, ignoreCase = true) ||
                    targetVer.equals("v$ver", ignoreCase = true) ||
                    "v$targetVer".equals(ver, ignoreCase = true)
                if (!matches) continue
            }
            out.add(
                AnnouncementDto(
                    id = id,
                    title = o.optString("title", ""),
                    content = o.optString("content", ""),
                    level = o.optString("level", "info"),
                    targetVersion = targetVer,
                    updatedAt = o.optString("updatedAt", o.optString("createdAt", ""))
                )
            )
        }
        return out.sortedWith(
            compareBy<AnnouncementDto> { levelRank(it.level) }
                .thenByDescending { it.updatedAt }
                .thenByDescending { it.id }
        )
    }

    fun parseRemoteCommand(payload: JSONObject?): RemoteDeviceCommand? {
        if (payload == null) return null
        val type = payload.optString("type", "").trim()
        if (type.isEmpty()) return null
        return RemoteDeviceCommand(
            id = payload.optString("id", ""),
            type = type,
            message = payload.optString("message", "")
        )
    }

    fun encodePresenceUpdateFrame(payload: DevicePresencePayload): JSONObject {
        val inner = JSONObject().apply {
            put("deviceId", payload.deviceId)
            put("status", payload.status)
            put("deviceName", payload.deviceName)
            put("clientType", "android")
            put("brand", payload.brand)
            put("model", payload.model)
            put("osVersion", payload.osVersion)
            put("androidSdk", payload.androidSdk)
            put("appVersion", payload.appVersion)
            put("versionCode", payload.versionCode)
            put("abi", payload.abi)
            put("screenRes", payload.screenRes)
            put("hardwareSpec", payload.hardwareSpec)
            put("networkType", payload.networkType)
            if (payload.batteryLevel != null) {
                put("batteryLevel", payload.batteryLevel)
            }
            put("isCharging", payload.isCharging)
            put("currentView", payload.currentView)
        }
        return JSONObject().apply {
            put("type", "PRESENCE_UPDATE")
            put("payload", inner)
        }
    }

    fun encodeClientOfflineFrame(deviceId: String): JSONObject {
        return JSONObject().apply {
            put("type", "CLIENT_OFFLINE")
            put("payload", JSONObject().apply {
                put("deviceId", deviceId)
                put("status", "offline")
            })
        }
    }

    private fun levelRank(level: String): Int = when (level.lowercase()) {
        "urgent" -> 0
        "warning" -> 1
        else -> 2
    }
}
