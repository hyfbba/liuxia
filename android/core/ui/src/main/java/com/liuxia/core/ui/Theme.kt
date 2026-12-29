package com.liuxia.core.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/**
 * Resolved dark-theme state honoring in-app manual Light/Dark/System override.
 */
val LocalLiuxiaDarkTheme = staticCompositionLocalOf { false }

enum class LiuxiaThemePreset(
    val key: String,
    val label: String,
    val tagline: String,
    val swatchColor: Color
) {
    OBSIDIAN("obsidian", "曜石极简", "纯净黑白工业风", Color(0xFF111113)),
    PINE("pine", "松烟黛绿", "沉静松墨护眼", Color(0xFF1A5D47)),
    TERRACOTTA("terracotta", "赤陶暖铜", "暖调窑变陶土", Color(0xFFB34D29)),
    BRONZE("bronze", "琥珀流金", "精密仪表暖金", Color(0xFF8F6008)),
    SLATE("slate", "青岚钛灰", "冷调阳极钛灰", Color(0xFF334155)),
    VERMILION("vermilion", "朱砂墨韵", "复古刊物印红", Color(0xFF9F2436)),
    CELADON("celadon", "天青汝窑", "宋瓷矿石天青", Color(0xFF3B6E75)),
    ESPRESSO("espresso", "焙咖胡桃", "温润胡桃深焙", Color(0xFF5C3D2E)),
    OLIVE("olive", "苔藓橄榄", "哑光军工苔绿", Color(0xFF4A5D23)),
    PLUM("plum", "暮梅绛紫", "东方沉稳绛梅", Color(0xFF6B2D5C)),
    CUSTOM("custom", "自定义色", "自由调色盘", Color(0xFF1A5D47));

    companion object {
        fun fromKey(key: String?): LiuxiaThemePreset =
            entries.firstOrNull { it.key.equals(key, ignoreCase = true) } ?: OBSIDIAN
    }
}

@Immutable
data class LiuxiaThemePalette(
    val preset: LiuxiaThemePreset,
    val isDark: Boolean,
    val heroGradient: List<Color>,
    val connectedHeroGradient: List<Color>,
    val heroPrimaryButtonText: Color,
    val accentOnDark: Color,
    val glassActivePillLight: List<Color>,
    val glassActivePillDark: List<Color>,
    val glassActiveBorder: Color,
    val glassActiveContent: Color,
    val glassInactiveContent: Color,
    val glassDropletTint: Color
)

val LocalLiuxiaPalette = staticCompositionLocalOf {
    buildLiuxiaThemeBundle(LiuxiaThemePreset.OBSIDIAN, darkTheme = false, customAccentArgb = 0xFF1A5D47.toInt()).palette
}

/**
 * Architectural Monochrome & Restrained Semantic Tokens (zero generic AI-blue).
 */
object LiuxiaColors {
    // Neutral Studio Light
    val LightBackground = Color(0xFFF6F6F7)
    val LightSurface = Color(0xFFFFFFFF)
    val LightSurfaceWarm = Color(0xFFEFEFF1)
    val LightSurfaceTile = Color(0xFFF8F8F9)
    val LightInk = Color(0xFF0A0A0C)
    val LightInkSecondary = Color(0xFF52525B)
    val LightInkTertiary = Color(0xFF71717A)
    val LightHairline = Color(0xFFE4E4E7)

    // Neutral Obsidian Dark
    val DarkBackground = Color(0xFF0A0A0C)
    val DarkSurface = Color(0xFF141417)
    val DarkSurfaceWarm = Color(0xFF1F1F24)
    val DarkSurfaceTile = Color(0xFF19191D)
    val DarkInk = Color(0xFFFAFAFA)
    val DarkInkSecondary = Color(0xFFA1A1AA)
    val DarkInkTertiary = Color(0xFF71717A)
    val DarkHairline = Color(0x1CFFFFFF)

    // Restrained Semantic Signals
    val Success = Color(0xFF15803D)
    val SuccessLight = Color(0xFF4ADE80)
    val SuccessTint = Color(0x1A15803D)
    val Warning = Color(0xFFB45309)
    val WarningTint = Color(0x1AB45309)
    val Danger = Color(0xFFB91C1C)
    val DangerTint = Color(0x1AB91C1C)

    // Architectural neutral / restrained accents (legacy aliases mapped cleanly away from AI-blue)
    val Obsidian = Color(0xFF111113)
    val ObsidianSoft = Color(0xFF1C1C21)
    val Azure = Color(0xFF18181B)
    val AzureLight = Color(0xFFE4E4E7)
    val AzureTint = Color(0x1418181B)
    val Indigo = Color(0xFF334155)
    val Violet = Color(0xFF52525B)
    val Cyan = Color(0xFF1A5D47)
    val Coral = Color(0xFFB34D29)
    val Amber = Color(0xFF8F6008)
    val Sage = Color(0xFF2E7D5B)
    val SageLight = Color(0xFF86EFAC)
    val SageTint = Color(0x1E2E7D5B)
    val Ember = Coral
    val EmberTint = Color(0x1AB34D29)
    val BrandBlue = Obsidian
}

internal data class LiuxiaThemeBundle(
    val colorScheme: ColorScheme,
    val palette: LiuxiaThemePalette
)

internal fun buildLiuxiaThemeBundle(
    preset: LiuxiaThemePreset,
    darkTheme: Boolean,
    customAccentArgb: Int
): LiuxiaThemeBundle {
    val connectedHero = listOf(Color(0xFF0C3024), Color(0xFF134836), Color(0xFF09231B))

    if (preset == LiuxiaThemePreset.OBSIDIAN) {
        val scheme = if (darkTheme) {
            darkColorScheme(
                primary = Color(0xFFF4F4F5),
                onPrimary = Color(0xFF0A0A0C),
                primaryContainer = Color(0xFF27272A),
                onPrimaryContainer = Color(0xFFFAFAFA),
                secondary = LiuxiaColors.SuccessLight,
                onSecondary = Color(0xFF052E16),
                secondaryContainer = Color(0xFF132F20),
                onSecondaryContainer = Color(0xFF86EFAC),
                tertiary = Color(0xFFA1A1AA),
                onTertiary = Color(0xFF09090B),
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
                outlineVariant = Color(0x30FFFFFF),
                error = Color(0xFFF87171),
                onError = Color(0xFF2C0808)
            )
        } else {
            lightColorScheme(
                primary = Color(0xFF111113),
                onPrimary = Color.White,
                primaryContainer = Color(0xFFECECEE),
                onPrimaryContainer = Color(0xFF111113),
                secondary = LiuxiaColors.Success,
                onSecondary = Color.White,
                secondaryContainer = Color(0xFFECFDF3),
                onSecondaryContainer = Color(0xFF14532D),
                tertiary = Color(0xFF52525B),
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
                outlineVariant = Color(0xFFD4D4D8),
                error = LiuxiaColors.Danger,
                onError = Color.White
            )
        }

        val palette = LiuxiaThemePalette(
            preset = preset,
            isDark = darkTheme,
            heroGradient = listOf(Color(0xFF111113), Color(0xFF1C1C21), Color(0xFF0A0A0C)),
            connectedHeroGradient = connectedHero,
            heroPrimaryButtonText = Color(0xFF0A0A0C),
            accentOnDark = Color(0xFFE4E4E7),
            glassActivePillLight = listOf(Color(0xFF18181B).copy(alpha = 0.13f), Color(0xFF18181B).copy(alpha = 0.08f)),
            glassActivePillDark = listOf(Color.White.copy(alpha = 0.18f), Color.White.copy(alpha = 0.11f)),
            glassActiveBorder = if (darkTheme) Color.White.copy(alpha = 0.24f) else Color(0xFF18181B).copy(alpha = 0.18f),
            glassActiveContent = if (darkTheme) Color(0xFFFFFFFF) else Color(0xFF09090B),
            glassInactiveContent = if (darkTheme) Color(0xFF8A8A94) else Color(0xFF71717A),
            glassDropletTint = if (darkTheme) Color.White.copy(alpha = 0.12f) else Color(0xFF18181B).copy(alpha = 0.07f)
        )
        return LiuxiaThemeBundle(scheme, palette)
    }

    val seedColor = when (preset) {
        LiuxiaThemePreset.PINE -> Color(0xFF1A5D47)
        LiuxiaThemePreset.TERRACOTTA -> Color(0xFFB34D29)
        LiuxiaThemePreset.BRONZE -> Color(0xFF8F6008)
        LiuxiaThemePreset.SLATE -> Color(0xFF334155)
        LiuxiaThemePreset.VERMILION -> Color(0xFF9F2436)
        LiuxiaThemePreset.CELADON -> Color(0xFF3B6E75)
        LiuxiaThemePreset.ESPRESSO -> Color(0xFF5C3D2E)
        LiuxiaThemePreset.OLIVE -> Color(0xFF4A5D23)
        LiuxiaThemePreset.PLUM -> Color(0xFF6B2D5C)
        LiuxiaThemePreset.CUSTOM -> Color(customAccentArgb)
        LiuxiaThemePreset.OBSIDIAN -> Color(0xFF111113)
    }

    val (h, rawS, _) = colorToHsl(seedColor)
    val s = rawS.coerceIn(0.18f, 0.78f)

    val lightPrimary = hslToColor(h, s, 0.34f)
    val lightContainer = hslToColor(h, (s * 0.42f).coerceIn(0.10f, 0.34f), 0.93f)
    val lightOnContainer = hslToColor(h, (s * 0.90f).coerceIn(0.20f, 0.80f), 0.22f)
    val lightBg = hslToColor(h, (s * 0.12f).coerceIn(0.02f, 0.09f), 0.968f)
    val lightTile = hslToColor(h, (s * 0.14f).coerceIn(0.02f, 0.10f), 0.985f)
    val lightWarm = hslToColor(h, (s * 0.16f).coerceIn(0.03f, 0.12f), 0.935f)
    val lightOutline = hslToColor(h, (s * 0.16f).coerceIn(0.03f, 0.12f), 0.885f)

    val darkPrimary = hslToColor(h, (s * 0.88f).coerceIn(0.24f, 0.72f), 0.68f)
    val darkOnPrimary = hslToColor(h, (s * 0.60f).coerceIn(0.15f, 0.55f), 0.11f)
    val darkContainer = hslToColor(h, (s * 0.55f).coerceIn(0.15f, 0.48f), 0.21f)
    val darkOnContainer = hslToColor(h, (s * 0.78f).coerceIn(0.20f, 0.70f), 0.86f)
    val darkBg = hslToColor(h, (s * 0.22f).coerceIn(0.04f, 0.18f), 0.055f)
    val darkSurface = hslToColor(h, (s * 0.20f).coerceIn(0.04f, 0.16f), 0.092f)
    val darkTile = hslToColor(h, (s * 0.20f).coerceIn(0.04f, 0.16f), 0.118f)
    val darkWarm = hslToColor(h, (s * 0.22f).coerceIn(0.05f, 0.18f), 0.152f)

    val heroGrad = listOf(
        hslToColor(h, (s * 0.62f).coerceIn(0.14f, 0.52f), 0.155f),
        hslToColor(h, (s * 0.66f).coerceIn(0.16f, 0.56f), 0.225f),
        hslToColor(h, (s * 0.58f).coerceIn(0.14f, 0.48f), 0.115f)
    )
    val accentOnDark = hslToColor(h, (s * 0.75f).coerceIn(0.22f, 0.70f), 0.82f)

    val scheme = if (darkTheme) {
        darkColorScheme(
            primary = darkPrimary,
            onPrimary = darkOnPrimary,
            primaryContainer = darkContainer,
            onPrimaryContainer = darkOnContainer,
            secondary = LiuxiaColors.SuccessLight,
            onSecondary = Color(0xFF052E16),
            secondaryContainer = Color(0xFF132F20),
            onSecondaryContainer = Color(0xFF86EFAC),
            tertiary = accentOnDark,
            onTertiary = darkOnPrimary,
            background = darkBg,
            onBackground = LiuxiaColors.DarkInk,
            surface = darkSurface,
            onSurface = LiuxiaColors.DarkInk,
            surfaceVariant = darkWarm,
            onSurfaceVariant = LiuxiaColors.DarkInkSecondary,
            surfaceContainerLowest = darkBg,
            surfaceContainerLow = darkSurface,
            surfaceContainer = darkTile,
            surfaceContainerHigh = darkWarm,
            outline = LiuxiaColors.DarkHairline,
            outlineVariant = Color(0x30FFFFFF),
            error = Color(0xFFF87171),
            onError = Color(0xFF2C0808)
        )
    } else {
        lightColorScheme(
            primary = lightPrimary,
            onPrimary = Color.White,
            primaryContainer = lightContainer,
            onPrimaryContainer = lightOnContainer,
            secondary = LiuxiaColors.Success,
            onSecondary = Color.White,
            secondaryContainer = Color(0xFFECFDF3),
            onSecondaryContainer = Color(0xFF14532D),
            tertiary = lightOnContainer,
            onTertiary = Color.White,
            background = lightBg,
            onBackground = LiuxiaColors.LightInk,
            surface = LiuxiaColors.LightSurface,
            onSurface = LiuxiaColors.LightInk,
            surfaceVariant = lightWarm,
            onSurfaceVariant = LiuxiaColors.LightInkSecondary,
            surfaceContainerLowest = LiuxiaColors.LightSurface,
            surfaceContainerLow = lightBg,
            surfaceContainer = lightTile,
            surfaceContainerHigh = lightWarm,
            outline = lightOutline,
            outlineVariant = hslToColor(h, (s * 0.18f).coerceIn(0.03f, 0.14f), 0.81f),
            error = LiuxiaColors.Danger,
            onError = Color.White
        )
    }

    val palette = LiuxiaThemePalette(
        preset = preset,
        isDark = darkTheme,
        heroGradient = heroGrad,
        connectedHeroGradient = connectedHero,
        heroPrimaryButtonText = Color(0xFF0A0A0C),
        accentOnDark = accentOnDark,
        glassActivePillLight = listOf(lightPrimary.copy(alpha = 0.17f), lightPrimary.copy(alpha = 0.10f)),
        glassActivePillDark = listOf(darkPrimary.copy(alpha = 0.26f), darkPrimary.copy(alpha = 0.16f)),
        glassActiveBorder = if (darkTheme) darkPrimary.copy(alpha = 0.34f) else lightPrimary.copy(alpha = 0.24f),
        glassActiveContent = if (darkTheme) darkPrimary else lightPrimary,
        glassInactiveContent = if (darkTheme) Color(0xFF8C8E96) else Color(0xFF6B707A),
        glassDropletTint = if (darkTheme) darkPrimary.copy(alpha = 0.16f) else lightPrimary.copy(alpha = 0.10f)
    )
    return LiuxiaThemeBundle(scheme, palette)
}

fun hslToColor(hue: Float, saturation: Float, lightness: Float, alpha: Float = 1f): Color {
    val h = ((hue % 360f) + 360f) % 360f
    val s = saturation.coerceIn(0f, 1f)
    val l = lightness.coerceIn(0f, 1f)
    val c = (1f - abs(2f * l - 1f)) * s
    val x = c * (1f - abs((h / 60f) % 2f - 1f))
    val m = l - c / 2f
    val (r1, g1, b1) = when {
        h < 60f -> Triple(c, x, 0f)
        h < 120f -> Triple(x, c, 0f)
        h < 180f -> Triple(0f, c, x)
        h < 240f -> Triple(0f, x, c)
        h < 300f -> Triple(x, 0f, c)
        else -> Triple(c, 0f, x)
    }
    return Color(
        red = (r1 + m).coerceIn(0f, 1f),
        green = (g1 + m).coerceIn(0f, 1f),
        blue = (b1 + m).coerceIn(0f, 1f),
        alpha = alpha
    )
}

fun colorToHsl(color: Color): Triple<Float, Float, Float> {
    val r = color.red
    val g = color.green
    val b = color.blue
    val maxVal = max(r, max(g, b))
    val minVal = min(r, min(g, b))
    val delta = maxVal - minVal
    val l = (maxVal + minVal) / 2f
    if (delta < 0.0001f) return Triple(0f, 0f, l)
    val s = delta / (1f - abs(2f * l - 1f))
    val h = when (maxVal) {
        r -> 60f * (((g - b) / delta) % 6f)
        g -> 60f * (((b - r) / delta) + 2f)
        else -> 60f * (((r - g) / delta) + 4f)
    }
    return Triple(((h % 360f) + 360f) % 360f, s.coerceIn(0f, 1f), l.coerceIn(0f, 1f))
}

fun hslToArgb(hue: Float, saturation: Float, lightness: Float = 0.40f): Int =
    hslToColor(hue, saturation, lightness).toArgb()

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
    presetKey: String = LiuxiaThemePreset.OBSIDIAN.key,
    customAccentArgb: Int = 0xFF1A5D47.toInt(),
    hapticsEnabled: Boolean = true,
    content: @Composable () -> Unit
) {
    val preset = remember(presetKey) { LiuxiaThemePreset.fromKey(presetKey) }
    val bundle = remember(preset, darkTheme, customAccentArgb) {
        buildLiuxiaThemeBundle(preset, darkTheme, customAccentArgb)
    }
    CompositionLocalProvider(
        LocalLiuxiaDarkTheme provides darkTheme,
        LocalLiuxiaPalette provides bundle.palette,
        LocalLiuxiaHapticsEnabled provides hapticsEnabled
    ) {
        MaterialTheme(
            colorScheme = bundle.colorScheme,
            typography = LiuxiaTypography,
            content = content
        )
    }
}
