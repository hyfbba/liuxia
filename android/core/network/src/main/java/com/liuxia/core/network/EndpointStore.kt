package com.liuxia.core.network

import android.content.Context
import java.util.UUID

class EndpointStore(context: Context, private val defaultOfficialOrigin: String) {
    private val prefs = context.getSharedPreferences("liuxia_settings", Context.MODE_PRIVATE)

    val trustBoundary: ServerTrustBoundary
        get() = ServerTrustBoundary(
            officialOrigin = defaultOfficialOrigin,
            userCustomTransferOrigin = getCustomTransferOrigin(),
            explicitCustomUpdateOrigin = getCustomUpdateOrigin()
        )

    fun getDeviceHash(): String {
        val existing = prefs.getString(KEY_DEVICE_HASH, null)
        if (!existing.isNullOrBlank()) return existing
        val fresh = UUID.randomUUID().toString()
        prefs.edit().putString(KEY_DEVICE_HASH, fresh).apply()
        return fresh
    }

    fun resetDeviceHash(): String {
        val fresh = UUID.randomUUID().toString()
        prefs.edit().putString(KEY_DEVICE_HASH, fresh).apply()
        return fresh
    }

    fun isTelemetryOptIn(): Boolean = prefs.getBoolean(KEY_TELEMETRY_OPT_IN, false)

    fun setTelemetryOptIn(enabled: Boolean) {
        prefs.edit().putBoolean(KEY_TELEMETRY_OPT_IN, enabled).apply()
    }

    fun isAutoCheckUpdateEnabled(): Boolean = prefs.getBoolean(KEY_AUTO_CHECK_UPDATE, true)

    fun setAutoCheckUpdateEnabled(enabled: Boolean) {
        prefs.edit().putBoolean(KEY_AUTO_CHECK_UPDATE, enabled).apply()
    }

    fun hasUserLowPowerGlassPreference(): Boolean = prefs.contains(KEY_LOW_POWER_GLASS)

    fun isLowPowerGlassEnabled(): Boolean = prefs.getBoolean(KEY_LOW_POWER_GLASS, false)

    fun setLowPowerGlassEnabled(enabled: Boolean) {
        prefs.edit().putBoolean(KEY_LOW_POWER_GLASS, enabled).apply()
    }

    fun isStrictLanOnlyEnabled(): Boolean = prefs.getBoolean(KEY_STRICT_LAN_ONLY, true)

    fun setStrictLanOnlyEnabled(enabled: Boolean) {
        prefs.edit().putBoolean(KEY_STRICT_LAN_ONLY, enabled).apply()
    }

    fun getThemeMode(): String = prefs.getString(KEY_THEME_MODE, "system") ?: "system"

    fun setThemeMode(mode: String) {
        val valid = if (mode in setOf("system", "light", "dark")) mode else "system"
        prefs.edit().putString(KEY_THEME_MODE, valid).apply()
    }

    fun getThemePreset(): String = prefs.getString(KEY_THEME_PRESET, "obsidian") ?: "obsidian"

    fun setThemePreset(preset: String) {
        val valid = if (preset in VALID_THEME_PRESETS) preset else "obsidian"
        prefs.edit().putString(KEY_THEME_PRESET, valid).apply()
    }

    fun getCustomAccentArgb(): Int = prefs.getInt(KEY_CUSTOM_ACCENT_ARGB, DEFAULT_CUSTOM_ACCENT_ARGB)

    fun setCustomAccentArgb(argb: Int) {
        prefs.edit().putInt(KEY_CUSTOM_ACCENT_ARGB, argb).apply()
    }

    fun isHapticsEnabled(): Boolean = prefs.getBoolean(KEY_HAPTICS_ENABLED, true)

    fun setHapticsEnabled(enabled: Boolean) {
        prefs.edit().putBoolean(KEY_HAPTICS_ENABLED, enabled).apply()
    }

    fun getCustomDeviceName(): String = prefs.getString(KEY_DEVICE_NAME, "").orEmpty()

    fun setCustomDeviceName(name: String) {
        prefs.edit().putString(KEY_DEVICE_NAME, name.trim().take(28)).apply()
    }

    fun getCustomTransferOrigin(): String? = prefs.getString(KEY_CUSTOM_TRANSFER_ORIGIN, null)

    fun setCustomTransferOrigin(origin: String?) {
        prefs.edit().putString(KEY_CUSTOM_TRANSFER_ORIGIN, origin?.trim()?.takeIf { it.isNotEmpty() }).apply()
    }

    fun getCustomUpdateOrigin(): String? = prefs.getString(KEY_CUSTOM_UPDATE_ORIGIN, null)

    fun setCustomUpdateOrigin(origin: String?) {
        prefs.edit().putString(KEY_CUSTOM_UPDATE_ORIGIN, origin?.trim()?.takeIf { it.isNotEmpty() }).apply()
    }

    fun getSaveTreeUri(): String? = prefs.getString(KEY_SAVE_TREE_URI, null)

    fun setSaveTreeUri(uriString: String?) {
        prefs.edit().putString(KEY_SAVE_TREE_URI, uriString).apply()
    }

    fun isAutoCleanTempEnabled(): Boolean = prefs.getBoolean(KEY_AUTO_CLEAN_TEMP, true)

    fun setAutoCleanTempEnabled(enabled: Boolean) {
        prefs.edit().putBoolean(KEY_AUTO_CLEAN_TEMP, enabled).apply()
    }

    fun isDeleteSourceAfterSendEnabled(): Boolean = prefs.getBoolean(KEY_DELETE_SOURCE_AFTER_SEND, false)

    fun setDeleteSourceAfterSendEnabled(enabled: Boolean) {
        prefs.edit().putBoolean(KEY_DELETE_SOURCE_AFTER_SEND, enabled).apply()
    }

    fun getLastDismissedAnnouncementSig(): String = prefs.getString(KEY_DISMISSED_ANNOUNCEMENT_SIG, "").orEmpty()

    fun setLastDismissedAnnouncementSig(sig: String) {
        prefs.edit().putString(KEY_DISMISSED_ANNOUNCEMENT_SIG, sig).apply()
    }

    fun getTrustedPeerKeys(): Set<String> = prefs.getStringSet(KEY_TRUSTED_PEER_KEYS, emptySet())?.toSet().orEmpty()

    fun addTrustedPeerKey(key: String) {
        val clean = key.trim()
        if (clean.isEmpty()) return
        val next = getTrustedPeerKeys().toMutableSet().apply { add(clean) }
        prefs.edit().putStringSet(KEY_TRUSTED_PEER_KEYS, next).apply()
    }

    fun isAutoAcceptTrustedEnabled(): Boolean = prefs.getBoolean(KEY_AUTO_ACCEPT_TRUSTED, false)

    fun setAutoAcceptTrustedEnabled(enabled: Boolean) {
        prefs.edit().putBoolean(KEY_AUTO_ACCEPT_TRUSTED, enabled).apply()
    }

    fun getLastPhotoSyncSec(): Long = prefs.getLong(KEY_LAST_PHOTO_SYNC_SEC, 0L)

    fun setLastPhotoSyncSec(epochSec: Long) {
        prefs.edit().putLong(KEY_LAST_PHOTO_SYNC_SEC, epochSec).apply()
    }

    companion object {
        private const val KEY_DEVICE_HASH = "anon_device_hash"
        private const val KEY_TELEMETRY_OPT_IN = "telemetry_opt_in"
        private const val KEY_AUTO_CHECK_UPDATE = "auto_check_update"
        private const val KEY_LOW_POWER_GLASS = "low_power_glass"
        private const val KEY_STRICT_LAN_ONLY = "strict_lan_only"
        private const val KEY_THEME_MODE = "theme_mode"
        private const val KEY_THEME_PRESET = "theme_preset"
        private const val KEY_CUSTOM_ACCENT_ARGB = "custom_accent_argb"
        private const val DEFAULT_CUSTOM_ACCENT_ARGB = 0xFF1A5D47.toInt()
        private val VALID_THEME_PRESETS = setOf(
            "obsidian", "pine", "terracotta", "bronze", "slate", "vermilion",
            "celadon", "espresso", "olive", "plum", "custom"
        )
        private const val KEY_HAPTICS_ENABLED = "haptics_enabled"
        private const val KEY_DEVICE_NAME = "custom_device_name"
        private const val KEY_CUSTOM_TRANSFER_ORIGIN = "custom_transfer_origin"
        private const val KEY_CUSTOM_UPDATE_ORIGIN = "custom_update_origin"
        private const val KEY_SAVE_TREE_URI = "save_tree_uri"
        private const val KEY_AUTO_CLEAN_TEMP = "auto_clean_temp"
        private const val KEY_DELETE_SOURCE_AFTER_SEND = "delete_source_after_send"
        private const val KEY_DISMISSED_ANNOUNCEMENT_SIG = "dismissed_announcement_sig"
        private const val KEY_TRUSTED_PEER_KEYS = "trusted_lan_peer_keys"
        private const val KEY_AUTO_ACCEPT_TRUSTED = "auto_accept_trusted_peers"
        private const val KEY_LAST_PHOTO_SYNC_SEC = "last_photo_sync_epoch_sec"
    }
}
