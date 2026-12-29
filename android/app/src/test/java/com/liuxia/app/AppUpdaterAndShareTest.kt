package com.liuxia.app

import com.liuxia.app.profile.AppUpdateIntegrityVerifier
import com.liuxia.app.profile.ShareAppLinkBuilder
import com.liuxia.core.common.StreamingHash
import com.liuxia.core.ui.LiuxiaThemePreset
import com.liuxia.core.ui.colorToHsl
import com.liuxia.core.ui.hslToArgb
import com.liuxia.core.ui.hslToColor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class AppUpdaterAndShareTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    @Test
    fun shareLinkBuilderUsesOfficialDownloadRouteAndFallsBackToLanUrl() {
        val official = ShareAppLinkBuilder.buildSharePayload(
            officialOrigin = "https://liuxia.example.com",
            offlineLanUrl = null
        )
        assertEquals("https://liuxia.example.com/dl/latest", official.downloadUrl)
        assertTrue(official.shareText.contains("流匣"))
        assertTrue(official.shareText.contains("https://liuxia.example.com/dl/latest"))

        val fallback = ShareAppLinkBuilder.buildSharePayload(
            officialOrigin = "",
            offlineLanUrl = "http://192.168.1.9:45678/?pin=123456"
        )
        assertEquals("http://192.168.1.9:45678/?pin=123456", fallback.downloadUrl)
    }

    @Test
    fun apkIntegrityVerifierDeletesCorruptFileOnSha256Mismatch() {
        val apk = File(tempFolder.root, "update.apk").apply { writeBytes("PK\u0003\u0004valid-apk".toByteArray()) }
        val expected = StreamingHash.sha256Hex(apk)

        assertTrue(AppUpdateIntegrityVerifier.verifyOrDelete(apk, expected))
        assertTrue(apk.exists())

        assertFalse(AppUpdateIntegrityVerifier.verifyOrDelete(apk, "0000deadbeef"))
        assertFalse("corrupt APK must be deleted immediately on hash mismatch", apk.exists())
    }

    @Test
    fun themePresetsResolveDefaultsAndHslCustomColorRoundTrips() {
        assertEquals(LiuxiaThemePreset.OBSIDIAN, LiuxiaThemePreset.fromKey(null))
        assertEquals(LiuxiaThemePreset.OBSIDIAN, LiuxiaThemePreset.fromKey("unknown"))
        assertEquals(LiuxiaThemePreset.PINE, LiuxiaThemePreset.fromKey("pine"))
        assertEquals(LiuxiaThemePreset.CELADON, LiuxiaThemePreset.fromKey("celadon"))
        assertEquals(LiuxiaThemePreset.ESPRESSO, LiuxiaThemePreset.fromKey("espresso"))
        assertEquals(LiuxiaThemePreset.OLIVE, LiuxiaThemePreset.fromKey("olive"))
        assertEquals(LiuxiaThemePreset.PLUM, LiuxiaThemePreset.fromKey("plum"))
        assertEquals(LiuxiaThemePreset.CUSTOM, LiuxiaThemePreset.fromKey("custom"))
        assertEquals(11, LiuxiaThemePreset.entries.size)

        val color = hslToColor(156f, 0.56f, 0.36f)
        val (h, s, l) = colorToHsl(color)
        assertEquals(156f, h, 2f)
        assertEquals(0.56f, s, 0.03f)
        assertEquals(0.36f, l, 0.03f)
        assertTrue(hslToArgb(28f, 0.62f, 0.38f) != 0)
    }
}
