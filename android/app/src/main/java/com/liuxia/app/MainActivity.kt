package com.liuxia.app

import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.isSystemInDarkTheme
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
            val systemDark = isSystemInDarkTheme()
            val resolvedDark = when (themeMode) {
                "dark" -> true
                "light" -> false
                else -> systemDark
            }
            LiuxiaTheme(darkTheme = resolvedDark) {
                LiuxiaAppShell(
                    endpointStore = app.endpointStore,
                    cacheGovernance = app.cacheGovernance,
                    apiClient = app.apiClient,
                    processingWorkDir = app.processingWorkDir,
                    ocrRootDir = app.ocrRootDir,
                    themeMode = themeMode,
                    resolvedDarkTheme = resolvedDark,
                    onThemeModeChanged = { next ->
                        themeMode = next
                        app.endpointStore.setThemeMode(next)
                    }
                )
            }
        }
    }
}
