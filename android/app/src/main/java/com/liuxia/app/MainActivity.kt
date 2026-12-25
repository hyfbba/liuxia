package com.liuxia.app

import android.graphics.Color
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
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.isNavigationBarContrastEnforced = false
        }

        val app = application as LiuxiaApplication
        setContent {
            var themeMode by remember { mutableStateOf(app.endpointStore.getThemeMode()) }
            var themePreset by remember { mutableStateOf(app.endpointStore.getThemePreset()) }
            var customAccentArgb by remember { mutableStateOf(app.endpointStore.getCustomAccentArgb()) }
            var hapticsEnabled by remember { mutableStateOf(app.endpointStore.isHapticsEnabled()) }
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
}
