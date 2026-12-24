package com.liuxia.app

import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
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
            LiuxiaTheme {
                LiuxiaAppShell(
                    endpointStore = app.endpointStore,
                    cacheGovernance = app.cacheGovernance,
                    apiClient = app.apiClient,
                    processingWorkDir = app.processingWorkDir,
                    ocrRootDir = app.ocrRootDir
                )
            }
        }
    }
}
