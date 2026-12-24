package com.liuxia.core.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

object LiuxiaColors {
    val BrandBlue = Color(0xFF0071E3)
    val BrandBlueDark = Color(0xFF2997FF)
    val LightBackground = Color(0xFFF5F5F7)
    val LightSurface = Color(0xFFFFFFFF)
    val LightSurfaceSubtle = Color(0xFFECECF0)
    val LightInk = Color(0xFF1D1D1F)
    val LightInkSecondary = Color(0xFF6E6E73)
    val DarkBackground = Color(0xFF0B0C0E)
    val DarkSurface = Color(0xFF16181C)
    val DarkSurfaceSubtle = Color(0xFF22252B)
    val DarkInk = Color(0xFFF5F5F7)
    val DarkInkSecondary = Color(0xFFA1A1A6)
    val Success = Color(0xFF1A7F37)
    val Warning = Color(0xFFB57600)
    val Danger = Color(0xFFD93025)
}

private val LightScheme = lightColorScheme(
    primary = LiuxiaColors.BrandBlue,
    onPrimary = Color.White,
    background = LiuxiaColors.LightBackground,
    onBackground = LiuxiaColors.LightInk,
    surface = LiuxiaColors.LightSurface,
    onSurface = LiuxiaColors.LightInk,
    surfaceVariant = LiuxiaColors.LightSurfaceSubtle,
    onSurfaceVariant = LiuxiaColors.LightInkSecondary,
    outline = Color(0x181D1D1F),
    error = LiuxiaColors.Danger
)

private val DarkScheme = darkColorScheme(
    primary = LiuxiaColors.BrandBlueDark,
    onPrimary = Color(0xFF061626),
    background = LiuxiaColors.DarkBackground,
    onBackground = LiuxiaColors.DarkInk,
    surface = LiuxiaColors.DarkSurface,
    onSurface = LiuxiaColors.DarkInk,
    surfaceVariant = LiuxiaColors.DarkSurfaceSubtle,
    onSurfaceVariant = LiuxiaColors.DarkInkSecondary,
    outline = Color(0x26FFFFFF),
    error = Color(0xFFFF6961)
)

private val LiuxiaTypography = Typography(
    headlineLarge = TextStyle(fontSize = 28.sp, fontWeight = FontWeight.Bold, letterSpacing = (-0.5).sp),
    headlineMedium = TextStyle(fontSize = 22.sp, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.3).sp),
    titleLarge = TextStyle(fontSize = 18.sp, fontWeight = FontWeight.SemiBold),
    titleMedium = TextStyle(fontSize = 16.sp, fontWeight = FontWeight.SemiBold),
    bodyLarge = TextStyle(fontSize = 15.sp, lineHeight = 22.sp),
    bodyMedium = TextStyle(fontSize = 14.sp, lineHeight = 20.sp),
    labelMedium = TextStyle(fontSize = 12.sp, fontWeight = FontWeight.Medium)
)

@Composable
fun LiuxiaTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    content: @Composable () -> Unit
) {
    MaterialTheme(
        colorScheme = if (darkTheme) DarkScheme else LightScheme,
        typography = LiuxiaTypography,
        content = content
    )
}
