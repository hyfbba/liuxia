package com.liuxia.core.ui

import android.os.Build
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.kyant.backdrop.backdrops.LayerBackdrop
import com.kyant.backdrop.backdrops.layerBackdrop
import com.kyant.backdrop.backdrops.rememberLayerBackdrop
import com.kyant.backdrop.drawBackdrop
import com.kyant.backdrop.effects.blur
import com.kyant.backdrop.effects.lens
import com.kyant.backdrop.effects.vibrancy

data class LiquidNavTab(
    val id: String,
    val label: String,
    val icon: ImageVector
)

@Composable
fun rememberLiuxiaBackdrop(): LayerBackdrop = rememberLayerBackdrop()

fun Modifier.liuxiaBackdropSource(backdrop: LayerBackdrop): Modifier = this.layerBackdrop(backdrop)

/**
 * Floating iOS 26/27-aligned crystal Liquid Glass capsule bottom navigation bar powered by
 * `Kyant0/AndroidLiquidGlass` (`io.github.kyant0:backdrop`).
 *
 * Strictly monochrome crystal glass + warm alabaster/obsidian contrast (zero generic blue tint):
 * - Android 13+ (API 33+): Real-time AGSL vibrancy, crystal blur, and subtle optical edge refraction.
 * - Android 12 (API 31–32): Backdrop blur with dual specular rim highlight.
 * - Android <12 or low-power mode: Crisp high-translucency frosted warm glass capsule.
 */
@Composable
fun LiquidGlassBottomBar(
    tabs: List<LiquidNavTab>,
    selectedIndex: Int,
    backdrop: LayerBackdrop,
    onSelect: (Int) -> Unit,
    modifier: Modifier = Modifier,
    lowPowerMode: Boolean = false
) {
    val isDark = isSystemInDarkTheme()
    val capsuleShape = RoundedCornerShape(34.dp)

    val outerRimBrush = remember(isDark) {
        if (isDark) {
            Brush.verticalGradient(
                listOf(Color.White.copy(alpha = 0.26f), Color.White.copy(alpha = 0.05f), Color.White.copy(alpha = 0.12f))
            )
        } else {
            Brush.verticalGradient(
                listOf(Color.White.copy(alpha = 0.96f), Color(0xFF1A1816).copy(alpha = 0.06f), Color.White.copy(alpha = 0.72f))
            )
        }
    }

    val surfaceWash = if (isDark) {
        Color(0xFF191817).copy(alpha = 0.44f)
    } else {
        Color(0xFFFCFAF8).copy(alpha = 0.42f)
    }
    val fallbackFill = if (isDark) {
        Color(0xFF1C1B1A).copy(alpha = 0.90f)
    } else {
        Color(0xFFFCFAF8).copy(alpha = 0.88f)
    }

    // Crystal frosted sliding pill — pure luminous white on light mode, translucent glass on dark mode
    val activePillFill = if (isDark) {
        Color.White.copy(alpha = 0.16f)
    } else {
        Color.White.copy(alpha = 0.88f)
    }
    val activePillRim = remember(isDark) {
        if (isDark) {
            Brush.verticalGradient(listOf(Color.White.copy(alpha = 0.24f), Color.White.copy(alpha = 0.04f)))
        } else {
            Brush.verticalGradient(listOf(Color.White, Color.Black.copy(alpha = 0.06f)))
        }
    }
    val activeContentColor = if (isDark) Color(0xFFFAF8F5) else Color(0xFF111111)
    val inactiveContentColor = if (isDark) Color(0xFFA09A93) else Color(0xFF706A63)

    val useLiquidGlass = !lowPowerMode && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
    val useBlurOnly = !lowPowerMode && Build.VERSION.SDK_INT in Build.VERSION_CODES.S..Build.VERSION_CODES.S_V2

    val glassModifier = when {
        useLiquidGlass -> Modifier.drawBackdrop(
            backdrop = backdrop,
            shape = { capsuleShape },
            effects = {
                vibrancy()
                blur(12.dp.toPx())
                lens(refractionHeight = 12.dp.toPx(), refractionAmount = 22.dp.toPx())
            },
            onDrawSurface = {
                drawRect(surfaceWash)
            }
        )
        useBlurOnly -> Modifier.drawBackdrop(
            backdrop = backdrop,
            shape = { capsuleShape },
            effects = {
                blur(16.dp.toPx())
            },
            onDrawSurface = {
                drawRect(surfaceWash)
            }
        )
        else -> Modifier.background(fallbackFill, capsuleShape)
    }

    Box(
        modifier = modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .padding(horizontal = 22.dp, vertical = 12.dp),
        contentAlignment = Alignment.Center
    ) {
        BoxWithConstraints(
            modifier = Modifier
                .fillMaxWidth()
                .height(66.dp)
                .shadow(
                    elevation = if (isDark) 20.dp else 16.dp,
                    shape = capsuleShape,
                    ambientColor = Color.Black.copy(alpha = if (isDark) 0.35f else 0.10f),
                    spotColor = Color.Black.copy(alpha = if (isDark) 0.42f else 0.13f)
                )
                .clip(capsuleShape)
                .then(glassModifier)
                .border(width = 1.dp, brush = outerRimBrush, shape = capsuleShape)
                .padding(5.dp)
        ) {
            val tabCount = tabs.size.coerceAtLeast(1)
            val slotWidth = maxWidth / tabCount
            val indicatorOffset by animateDpAsState(
                targetValue = slotWidth * selectedIndex.coerceIn(0, tabCount - 1),
                animationSpec = spring(
                    dampingRatio = 0.78f,
                    stiffness = 380f
                ),
                label = "liquid_glass_pill_offset"
            )

            // Sliding crystal inner capsule
            Box(
                modifier = Modifier
                    .offset(x = indicatorOffset)
                    .width(slotWidth)
                    .fillMaxHeight()
                    .shadow(
                        elevation = if (isDark) 0.dp else 4.dp,
                        shape = CircleShape,
                        ambientColor = Color.Black.copy(alpha = 0.08f),
                        spotColor = Color.Black.copy(alpha = 0.08f)
                    )
                    .clip(CircleShape)
                    .background(activePillFill)
                    .border(width = 0.85.dp, brush = activePillRim, shape = CircleShape)
            )

            Row(
                modifier = Modifier.fillMaxSize(),
                verticalAlignment = Alignment.CenterVertically
            ) {
                tabs.forEachIndexed { idx, tab ->
                    val isSelected = idx == selectedIndex
                    val interaction = remember { MutableInteractionSource() }
                    val isPressed by interaction.collectIsPressedAsState()

                    val contentColor by animateColorAsState(
                        targetValue = if (isSelected) activeContentColor else inactiveContentColor,
                        label = "nav_tab_color"
                    )
                    val tabScale by animateFloatAsState(
                        targetValue = when {
                            isPressed -> 0.92f
                            isSelected -> 1.04f
                            else -> 1.0f
                        },
                        animationSpec = spring(
                            dampingRatio = 0.72f,
                            stiffness = Spring.StiffnessMedium
                        ),
                        label = "nav_tab_scale"
                    )

                    Column(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxHeight()
                            .clip(CircleShape)
                            .scale(tabScale)
                            .semantics { selected = isSelected }
                            .clickable(
                                interactionSource = interaction,
                                indication = null,
                                role = Role.Tab,
                                onClick = { onSelect(idx) }
                            ),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center
                    ) {
                        Icon(
                            imageVector = tab.icon,
                            contentDescription = tab.label,
                            tint = contentColor,
                            modifier = Modifier.size(22.dp)
                        )
                        Text(
                            text = tab.label,
                            color = contentColor,
                            fontSize = 11.sp,
                            fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
                            maxLines = 1
                        )
                    }
                }
            }
        }
    }
}
