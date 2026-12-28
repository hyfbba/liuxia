package com.liuxia.core.network

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RealtimePushParserTest {

    @Test
    fun parsesAnnouncementsSyncSortsByUrgencyAndFiltersByTargetVersion() {
        val payload = JSONObject(
            """
            {
              "announcements": [
                {"id": 1, "title": "常规公告", "content": "常规内容", "level": "info", "targetVersion": "", "updatedAt": "2026-12-28T10:00:00Z"},
                {"id": 2, "title": "旧版专属", "content": "仅限旧版", "level": "urgent", "targetVersion": "1.2.0", "updatedAt": "2026-12-28T11:00:00Z"},
                {"id": 3, "title": "重要通知", "content": "新版优化", "level": "warning", "targetVersion": "v1.3.5", "updatedAt": "2026-12-28T12:00:00Z"},
                {"id": 4, "title": "紧急维护", "content": "全端紧急", "level": "urgent", "targetVersion": "", "updatedAt": "2026-12-28T09:00:00Z"}
              ]
            }
            """.trimIndent()
        )
        val parsed = RealtimePushParser.parseAnnouncementsPayload(payload, appVersion = "1.3.5")
        assertEquals(listOf(4L, 3L, 1L), parsed.map { it.id })
    }

    @Test
    fun parsesEmptyAnnouncementsSyncWhenAdminDeletesAllNotices() {
        val payload = JSONObject("""{"announcements": []}""")
        val parsed = RealtimePushParser.parseAnnouncementsPayload(payload, appVersion = "1.3.5")
        assertTrue(parsed.isEmpty())
    }

    @Test
    fun parsesRemoteCommandAndSerializesPresenceFrames() {
        val cmdJson = JSONObject("""{"id": "live_1", "type": "toast_notice", "message": "站长秒级测试"}""")
        val cmd = RealtimePushParser.parseRemoteCommand(cmdJson)
        assertNotNull(cmd)
        assertEquals("toast_notice", cmd?.type)
        assertEquals("站长秒级测试", cmd?.message)

        assertNull(RealtimePushParser.parseRemoteCommand(JSONObject("""{"id": "x"}""")))

        val frame = RealtimePushParser.encodePresenceUpdateFrame(
            DevicePresencePayload(
                deviceId = "dev_hash_99",
                status = "online",
                deviceName = "Xiaomi 14",
                brand = "Xiaomi",
                model = "24031PN0DC",
                osVersion = "15",
                androidSdk = 35,
                appVersion = "1.3.5",
                versionCode = 113,
                abi = "arm64-v8a",
                screenRes = "1200×2670",
                hardwareSpec = "8 核 · 16G 内存",
                networkType = "Wi-Fi",
                batteryLevel = 84,
                isCharging = true,
                currentView = "局域网互传"
            )
        )
        assertEquals("PRESENCE_UPDATE", frame.getString("type"))
        val p = frame.getJSONObject("payload")
        assertEquals("dev_hash_99", p.getString("deviceId"))
        assertEquals(84, p.getInt("batteryLevel"))
        assertTrue(p.getBoolean("isCharging"))

        val offFrame = RealtimePushParser.encodeClientOfflineFrame("dev_hash_99")
        assertEquals("CLIENT_OFFLINE", offFrame.getString("type"))
        assertEquals("dev_hash_99", offFrame.getJSONObject("payload").getString("deviceId"))
    }
}
