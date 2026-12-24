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

/**
 * Warm Editorial Alabaster + Obsidian + Botanical Sage design palette,
 * visually unified 1:1 with the flagship web presence (zero generic blue).
 */
object LiuxiaColors {
    // Light Mode — Warm Alabaster Paper
    val LightBackground = Color(0xFFFCFAF8)
    val LightSurface = Color(0xFFFFFFFF)
    val LightSurfaceWarm = Color(0xFFF4EFE9)
    val LightSurfaceTile = Color(0xFFF4F2EE)
    val LightInk = Color(0xFF111111)
    val LightInkSecondary = Color(0xFF5C5854)
    val LightInkTertiary = Color(0xFF8A847D)
    val LightHairline = Color(0xFFECE5DD)

    // Dark Mode — Warm Obsidian Studio
    val DarkBackground = Color(0xFF0D0D0C)
    val DarkSurface = Color(0xFF171615)
    val DarkSurfaceWarm = Color(0xFF211F1D)
    val DarkSurfaceTile = Color(0xFF262422)
    val DarkInk = Color(0xFFFAF8F5)
    val DarkInkSecondary = Color(0xFFA8A29A)
    val DarkInkTertiary = Color(0xFF77716B)
    val DarkHairline = Color(0x1FFAFAF8)

    // Signature Accents (Obsidian Primary + Botanical Sage + Warm Ember)
    val Obsidian = Color(0xFF141413)
    val ObsidianSoft = Color(0xFF252422)
    val Sage = Color(0xFF3D5E3E)
    val SageLight = Color(0xFF8AB87E)
    val SageTint = Color(0x1C3D5E3E)
    val Ember = Color(0xFFDF6936)
    val EmberTint = Color(0x1CDF6936)

    // Semantic Status
    val Success = Color(0xFF2F6F3E)
    val SuccessTint = Color(0x1A2F6F3E)
    val Warning = Color(0xFFA36210)
    val WarningTint = Color(0x1AA36210)
    val Danger = Color(0xFFC43628)
    val DangerTint = Color(0x18C43628)

    // Kept as semantic alias for backward module compatibility (mapped to Sage, not generic blue)
    val BrandBlue = Sage
}

private val LightScheme = lightColorScheme(
    primary = LiuxiaColors.Obsidian,
    onPrimary = Color(0xFFFCFAF8),
    primaryContainer = LiuxiaColors.LightSurfaceWarm,
    onPrimaryContainer = LiuxiaColors.LightInk,
    secondary = LiuxiaColors.Sage,
    onSecondary = Color.White,
    secondaryContainer = Color(0xFFEAF0E8),
    onSecondaryContainer = LiuxiaColors.Sage,
    tertiary = LiuxiaColors.Ember,
    onTertiary = Color.White,
    background = LiuxiaColors.LightBackground,
    onBackground = LiuxiaColors.LightInk,
    surface = LiuxiaColors.LightSurface,
    onSurface = LiuxiaColors.LightInk,
    surfaceVariant = LiuxiaColors.LightSurfaceWarm,
    onSurfaceVariant = LiuxiaColors.LightInkSecondary,
    surfaceContainerLowest = LiuxiaColors.LightSurface,
    surfaceContainerLow = LiuxiaColors.LightBackground,
    surfaceContainer = LiuxiaColors.LightSurfaceTile,
    surfaceContainerHigh = LiuxiaColors.LightSurfaceWarm,
    outline = LiuxiaColors.LightHairline,
    outlineVariant = Color(0xFFDCD5CC),
    error = LiuxiaColors.Danger,
    onError = Color.White
)

private val DarkScheme = darkColorScheme(
    primary = Color(0xFFFAF8F5),
    onPrimary = Color(0xFF111111),
    primaryContainer = LiuxiaColors.DarkSurfaceWarm,
    onPrimaryContainer = LiuxiaColors.DarkInk,
    secondary = LiuxiaColors.SageLight,
    onSecondary = Color(0xFF0E1B0E),
    secondaryContainer = Color(0xFF1F2B1E),
    onSecondaryContainer = LiuxiaColors.SageLight,
    tertiary = Color(0xFFF08757),
    onTertiary = Color(0xFF1E0D06),
    background = LiuxiaColors.DarkBackground,
    onBackground = LiuxiaColors.DarkInk,
    surface = LiuxiaColors.DarkSurface,
    onSurface = LiuxiaColors.DarkInk,
    surfaceVariant = LiuxiaColors.DarkSurfaceWarm,
    onSurfaceVariant = LiuxiaColors.DarkInkSecondary,
    surfaceContainerLowest = LiuxiaColors.DarkBackground,
    surfaceContainerLow = LiuxiaColors.DarkSurface,
    surfaceContainer = LiuxiaColors.DarkSurfaceWarm,
    surfaceContainerHigh = LiuxiaColors.DarkSurfaceTile,
    outline = LiuxiaColors.DarkHairline,
    outlineVariant = Color(0x2EFFFFFF),
    error = Color(0xFFFF7A6E),
    onError = Color(0xFF280805)
)

private val LiuxiaTypography = Typography(
    displaySmall = TextStyle(
        fontSize = 30.sp,
        lineHeight = 36.sp,
        fontWeight = FontWeight.Medium,
        letterSpacing = (-0.6).sp
    ),
    headlineLarge = TextStyle(
        fontSize = 26.sp,
        lineHeight = 33.sp,
        fontWeight = FontWeight.SemiBold,
        letterSpacing = (-0.5).sp
    ),
    headlineMedium = TextStyle(
        fontSize = 21.sp,
        lineHeight = 28.sp,
        fontWeight = FontWeight.SemiBold,
        letterSpacing = (-0.3).sp
    ),
    titleLarge = TextStyle(
        fontSize = 18.sp,
        lineHeight = 24.sp,
        fontWeight = FontWeight.SemiBold,
        letterSpacing = (-0.2).sp
    ),
    titleMedium = TextStyle(
        fontSize = 15.5.sp,
        lineHeight = 22.sp,
        fontWeight = FontWeight.SemiBold,
        letterSpacing = (-0.1).sp
    ),
    bodyLarge = TextStyle(
        fontSize = 15.sp,
        lineHeight = 22.sp,
        fontWeight = FontWeight.Normal
    ),
    bodyMedium = TextStyle(
        fontSize = 13.5.sp,
        lineHeight = 20.sp,
        fontWeight = FontWeight.Normal
    ),
    labelLarge = TextStyle(
        fontSize = 14.sp,
        lineHeight = 18.sp,
        fontWeight = FontWeight.Medium
    ),
    labelMedium = TextStyle(
        fontSize = 12.sp,
        lineHeight = 16.sp,
        fontWeight = FontWeight.Medium
    )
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
