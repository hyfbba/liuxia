package com.liuxia.core.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

/**
 * Resolved dark-theme state honoring in-app manual Light/Dark/System override.
 * Always read this instead of calling `isSystemInDarkTheme()` directly inside components.
 */
val LocalLiuxiaDarkTheme = staticCompositionLocalOf { false }

/**
 * Flagship Telegram × iOS 26 "清透琉璃白 / 深空星夜" palette:
 * Crisp cool porcelain canvas, pure luminous cards, vibrant sapphire-azure accent,
 * fresh emerald LAN indicators, and refined Telegram Dark Night surface depth.
 */
object LiuxiaColors {
    // Light Mode — Crisp Cool Porcelain & Floating White
    val LightBackground = Color(0xFFF2F5F9)
    val LightSurface = Color(0xFFFFFFFF)
    val LightSurfaceWarm = Color(0xFFEAF0F7)
    val LightSurfaceTile = Color(0xFFF5F8FC)
    val LightInk = Color(0xFF0F172A)
    val LightInkSecondary = Color(0xFF56667D)
    val LightInkTertiary = Color(0xFF8A99AE)
    val LightHairline = Color(0xFFE4ECF4)

    // Dark Mode — Authentic Telegram Night Slate
    val DarkBackground = Color(0xFF0E1621)
    val DarkSurface = Color(0xFF17212B)
    val DarkSurfaceWarm = Color(0xFF202E3D)
    val DarkSurfaceTile = Color(0xFF1E2A38)
    val DarkInk = Color(0xFFF3F6FA)
    val DarkInkSecondary = Color(0xFF93A7BE)
    val DarkInkTertiary = Color(0xFF64788E)
    val DarkHairline = Color(0x18FFFFFF)

    // Signature TG × iOS Accents
    val Azure = Color(0xFF007AFF)
    val AzureLight = Color(0xFF40A7E3)
    val AzureTint = Color(0x1A007AFF)
    val Indigo = Color(0xFF4F6BFF)
    val Violet = Color(0xFF7B61FF)
    val Cyan = Color(0xFF06B6D4)
    val Coral = Color(0xFFFF5A6E)
    val Amber = Color(0xFFF59E0B)

    // Semantic Status
    val Success = Color(0xFF10B981)
    val SuccessLight = Color(0xFF34D399)
    val SuccessTint = Color(0x1A10B981)
    val Warning = Color(0xFFD97706)
    val WarningTint = Color(0x1AD97706)
    val Danger = Color(0xFFEF4444)
    val DangerTint = Color(0x1AEF4444)

    // Legacy semantic aliases mapped cleanly to the new crisp palette
    val Obsidian = Azure
    val ObsidianSoft = Color(0xFF1A2838)
    val Sage = Azure
    val SageLight = Color(0xFF67E8F9)
    val SageTint = AzureTint
    val Ember = Coral
    val EmberTint = Color(0x1AFF5A6E)
    val BrandBlue = Azure
}

private val LightScheme = lightColorScheme(
    primary = LiuxiaColors.Azure,
    onPrimary = Color.White,
    primaryContainer = Color(0xFFE6F2FF),
    onPrimaryContainer = Color(0xFF0055B8),
    secondary = LiuxiaColors.Success,
    onSecondary = Color.White,
    secondaryContainer = Color(0xFFE7F7F0),
    onSecondaryContainer = Color(0xFF0B7A54),
    tertiary = LiuxiaColors.Violet,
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
    outlineVariant = Color(0xFFD0DCEB),
    error = LiuxiaColors.Danger,
    onError = Color.White
)

private val DarkScheme = darkColorScheme(
    primary = LiuxiaColors.AzureLight,
    onPrimary = Color(0xFF061524),
    primaryContainer = Color(0xFF1A3550),
    onPrimaryContainer = Color(0xFF8AD2FF),
    secondary = LiuxiaColors.SuccessLight,
    onSecondary = Color(0xFF052117),
    secondaryContainer = Color(0xFF14352C),
    onSecondaryContainer = Color(0xFF6EE7B7),
    tertiary = Color(0xFFA78BFA),
    onTertiary = Color(0xFF1A1038),
    background = LiuxiaColors.DarkBackground,
    onBackground = LiuxiaColors.DarkInk,
    surface = LiuxiaColors.DarkSurface,
    onSurface = LiuxiaColors.DarkInk,
    surfaceVariant = LiuxiaColors.DarkSurfaceWarm,
    onSurfaceVariant = LiuxiaColors.DarkInkSecondary,
    surfaceContainerLowest = LiuxiaColors.DarkBackground,
    surfaceContainerLow = LiuxiaColors.DarkSurface,
    surfaceContainer = LiuxiaColors.DarkSurfaceTile,
    surfaceContainerHigh = LiuxiaColors.DarkSurfaceWarm,
    outline = LiuxiaColors.DarkHairline,
    outlineVariant = Color(0x2CFFFFFF),
    error = Color(0xFFFF7B7B),
    onError = Color(0xFF280808)
)

private val LiuxiaTypography = Typography(
    displaySmall = TextStyle(
        fontSize = 30.sp,
        lineHeight = 36.sp,
        fontWeight = FontWeight.SemiBold,
        letterSpacing = (-0.5).sp
    ),
    headlineLarge = TextStyle(
        fontSize = 26.sp,
        lineHeight = 32.sp,
        fontWeight = FontWeight.Bold,
        letterSpacing = (-0.4).sp
    ),
    headlineMedium = TextStyle(
        fontSize = 21.sp,
        lineHeight = 27.sp,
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
        fontWeight = FontWeight.SemiBold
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
    hapticsEnabled: Boolean = true,
    content: @Composable () -> Unit
) {
    CompositionLocalProvider(
        LocalLiuxiaDarkTheme provides darkTheme,
        LocalLiuxiaHapticsEnabled provides hapticsEnabled
    ) {
        MaterialTheme(
            colorScheme = if (darkTheme) DarkScheme else LightScheme,
            typography = LiuxiaTypography,
            content = content
        )
    }
}
