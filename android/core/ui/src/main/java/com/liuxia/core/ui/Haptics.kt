package com.liuxia.core.ui

import android.os.Build
import android.view.HapticFeedbackConstants
import android.view.View
import androidx.compose.runtime.staticCompositionLocalOf

/**
 * Global toggle for subtle tactile haptics across the entire app,
 * synchronized with EndpointStore and "我的 -> 触感反馈".
 */
val LocalLiuxiaHapticsEnabled = staticCompositionLocalOf { true }

/**
 * Refined native Android linear-motor haptics (delicate micro-ticks instead of buzzy TextHandleMove).
 * Always respects both the in-app haptics setting and the user's system touch-feedback setting.
 */
object LiuxiaHaptics {
    fun tabTick(view: View, enabled: Boolean) {
        if (!enabled) return
        val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            HapticFeedbackConstants.SEGMENT_TICK
        } else {
            HapticFeedbackConstants.CLOCK_TICK
        }
        view.performHapticFeedback(code)
    }

    fun scrubTick(view: View, enabled: Boolean) {
        if (!enabled) return
        val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            HapticFeedbackConstants.SEGMENT_FREQUENT_TICK
        } else {
            HapticFeedbackConstants.CLOCK_TICK
        }
        view.performHapticFeedback(code)
    }

    fun toggle(view: View, checked: Boolean, enabled: Boolean) {
        if (!enabled) return
        val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            if (checked) HapticFeedbackConstants.TOGGLE_ON else HapticFeedbackConstants.TOGGLE_OFF
        } else {
            HapticFeedbackConstants.CLOCK_TICK
        }
        view.performHapticFeedback(code)
    }

    fun confirm(view: View, enabled: Boolean) {
        if (!enabled) return
        val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            HapticFeedbackConstants.CONFIRM
        } else {
            HapticFeedbackConstants.CLOCK_TICK
        }
        view.performHapticFeedback(code)
    }

    fun reject(view: View, enabled: Boolean) {
        if (!enabled) return
        val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            HapticFeedbackConstants.REJECT
        } else {
            HapticFeedbackConstants.LONG_PRESS
        }
        view.performHapticFeedback(code)
    }
}
