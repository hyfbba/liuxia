package com.liuxia.app

import android.content.ContentResolver
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import com.liuxia.core.ui.LiuxiaTheme

class MainActivity : ComponentActivity() {
    private var incomingShareUrisState = mutableStateOf<List<Uri>>(emptyList())
    private var incomingShareTextState = mutableStateOf<String?>(null)
    private var shortcutActionState = mutableStateOf<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.isNavigationBarContrastEnforced = false
        }
        if (savedInstanceState == null) {
            handleIncomingShareIntent(intent)
        } else {
            val savedUris = savedInstanceState.getStringArrayList(KEY_SHARE_URIS)?.map(Uri::parse).orEmpty()
            if (savedUris.isNotEmpty()) incomingShareUrisState.value = savedUris
            savedInstanceState.getString(KEY_SHARE_TEXT)?.takeIf { it.isNotBlank() }?.let {
                incomingShareTextState.value = it
            }
        }

        val app = application as LiuxiaApplication
        setContent {
            var themeMode by remember { mutableStateOf(app.endpointStore.getThemeMode()) }
            var themePreset by remember { mutableStateOf(app.endpointStore.getThemePreset()) }
            var customAccentArgb by remember { mutableStateOf(app.endpointStore.getCustomAccentArgb()) }
            var hapticsEnabled by remember { mutableStateOf(app.endpointStore.isHapticsEnabled()) }
            val incomingShares by incomingShareUrisState
            val incomingShareText by incomingShareTextState
            val shortcutAction by shortcutActionState
            val systemDark = isSystemInDarkTheme()
            val resolvedDark = when (themeMode) {
                "dark" -> true
                "light" -> false
                else -> systemDark
            }

            // Keep system status-bar & navigation-bar icon luminance in sync with manual theme override
            LaunchedEffect(resolvedDark) {
                enableEdgeToEdge(
                    statusBarStyle = if (resolvedDark) {
                        SystemBarStyle.dark(Color.TRANSPARENT)
                    } else {
                        SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT)
                    },
                    navigationBarStyle = if (resolvedDark) {
                        SystemBarStyle.dark(Color.TRANSPARENT)
                    } else {
                        SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT)
                    }
                )
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    window.isNavigationBarContrastEnforced = false
                }
            }

            LiuxiaTheme(
                darkTheme = resolvedDark,
                presetKey = themePreset,
                customAccentArgb = customAccentArgb,
                hapticsEnabled = hapticsEnabled
            ) {
                LiuxiaAppShell(
                    coordinator = app.transferCoordinator,
                    endpointStore = app.endpointStore,
                    cacheGovernance = app.cacheGovernance,
                    apiClient = app.apiClient,
                    processingWorkDir = app.processingWorkDir,
                    ocrRootDir = app.ocrRootDir,
                    externalIncomingUris = incomingShares,
                    onConsumeExternalIncomingUris = {
                        incomingShareUrisState.value = emptyList()
                        clearConsumedShareIntent()
                    },
                    externalIncomingText = incomingShareText,
                    onConsumeExternalIncomingText = {
                        incomingShareTextState.value = null
                        clearConsumedShareIntent()
                    },
                    shortcutAction = shortcutAction,
                    onConsumeShortcutAction = {
                        shortcutActionState.value = null
                    },
                    themeMode = themeMode,
                    themePreset = themePreset,
                    customAccentArgb = customAccentArgb,
                    resolvedDarkTheme = resolvedDark,
                    hapticsEnabled = hapticsEnabled,
                    onHapticsChanged = { enabled ->
                        hapticsEnabled = enabled
                        app.endpointStore.setHapticsEnabled(enabled)
                    },
                    onThemeModeChanged = { next ->
                        themeMode = next
                        app.endpointStore.setThemeMode(next)
                    },
                    onThemePresetChanged = { next ->
                        themePreset = next
                        app.endpointStore.setThemePreset(next)
                    },
                    onCustomAccentChanged = { argb ->
                        customAccentArgb = argb
                        app.endpointStore.setCustomAccentArgb(argb)
                    }
                )
            }
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        val uris = incomingShareUrisState.value
        if (uris.isNotEmpty()) {
            outState.putStringArrayList(KEY_SHARE_URIS, ArrayList(uris.map(Uri::toString)))
        }
        incomingShareTextState.value?.let { outState.putString(KEY_SHARE_TEXT, it) }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIncomingShareIntent(intent)
    }

    private fun clearConsumedShareIntent() {
        intent?.let { cur ->
            if (cur.action == Intent.ACTION_SEND || cur.action == Intent.ACTION_SEND_MULTIPLE) {
                cur.action = Intent.ACTION_MAIN
                cur.removeExtra(Intent.EXTRA_STREAM)
                cur.removeExtra(Intent.EXTRA_TEXT)
            }
        }
    }

    private fun handleIncomingShareIntent(intent: Intent?) {
        if (intent == null) return
        when (intent.action) {
            ACTION_SCAN_TRANSFER, ACTION_DOC_STUDIO, ACTION_TRANSFER -> {
                shortcutActionState.value = intent.action
                return
            }
        }
        val extracted: List<Uri> = when (intent.action) {
            Intent.ACTION_SEND -> {
                val single = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    intent.getParcelableExtra(Intent.EXTRA_STREAM)
                }
                listOfNotNull(single)
            }
            Intent.ACTION_SEND_MULTIPLE -> {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
                } else {
                    @Suppress("DEPRECATION")
                    intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM).orEmpty()
                }
            }
            else -> emptyList()
        }.filter { uri ->
            ShareIntentValidator.isSafeExternalShareUri(uri.scheme, uri.authority, packageName)
        }
        if (extracted.isNotEmpty()) {
            incomingShareUrisState.value = extracted
            return
        }
        if (intent.action == Intent.ACTION_SEND) {
            val sharedText = intent.getStringExtra(Intent.EXTRA_TEXT)?.trim()
            if (!sharedText.isNullOrBlank()) {
                incomingShareTextState.value = sharedText
            }
        }
    }

    companion object {
        private const val KEY_SHARE_URIS = "liuxia_pending_share_uris"
        private const val KEY_SHARE_TEXT = "liuxia_pending_share_text"
        const val ACTION_SCAN_TRANSFER = "com.liuxia.app.action.SCAN_TRANSFER"
        const val ACTION_DOC_STUDIO = "com.liuxia.app.action.DOC_STUDIO"
        const val ACTION_TRANSFER = "com.liuxia.app.action.TRANSFER"
    }
}

object ShareIntentValidator {
    /**
     * Strictly accepts external `content://` URIs while rejecting `file://` URIs and self-owned
     * FileProvider URIs so malicious apps cannot trick MainActivity into reading internal app data.
     */
    fun isSafeExternalShareUri(scheme: String?, authority: String?, ownPackageName: String): Boolean {
        if (!scheme.equals(ContentResolver.SCHEME_CONTENT, ignoreCase = true)) {
            return false
        }
        val auth = authority?.trim().orEmpty()
        if (auth.isEmpty()) return false
        val ownProvider = "${ownPackageName.trim()}.fileprovider"
        if (auth.equals(ownProvider, ignoreCase = true)) {
            return false
        }
        return true
    }
}
