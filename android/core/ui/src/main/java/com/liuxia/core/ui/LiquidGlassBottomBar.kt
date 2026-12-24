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
import androidx.compose.material3.MaterialTheme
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
 * Floating iOS 26/27-aligned Liquid Glass capsule bottom navigation bar powered by
 * CoolApk-popular open-source `Kyant0/AndroidLiquidGlass` (`io.github.kyant0:backdrop`).
 *
 * - Android 13+ (API 33+): Real-time AGSL backdrop vibrancy, subtle blur, and restrained optical lens edge.
 * - Android 12 (API 31-32): Backdrop blur degradation without lens refraction glitches.
 * - Android <12 or low-power mode: Crisp high-translucency frosted capsule with specular rim highlight.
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
    val capsuleShape = RoundedCornerShape(32.dp)
    val rimBrush = remember(isDark) {
        if (isDark) {
            Brush.verticalGradient(
                listOf(Color.White.copy(alpha = 0.24f), Color.White.copy(alpha = 0.06f))
            )
        } else {
            Brush.verticalGradient(
                listOf(Color.White.copy(alpha = 0.92f), Color.Black.copy(alpha = 0.08f))
            )
        }
    }
    val surfaceTint = if (isDark) Color(0xFF1A1C20).copy(alpha = 0.56f) else Color.White.copy(alpha = 0.62f)
    val fallbackFill = if (isDark) Color(0xFF1D1F24).copy(alpha = 0.90f) else Color.White.copy(alpha = 0.92f)
    val activePillFill = if (isDark) Color.White.copy(alpha = 0.14f) else Color(0xFF0071E3).copy(alpha = 0.11f)

    val useLiquidGlass = !lowPowerMode && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
    val useBlurOnly = !lowPowerMode && Build.VERSION.SDK_INT in Build.VERSION_CODES.S..Build.VERSION_CODES.S_V2

    val glassModifier = when {
        useLiquidGlass -> Modifier.drawBackdrop(
            backdrop = backdrop,
            shape = { capsuleShape },
            effects = {
                vibrancy()
                blur(14.dp.toPx())
                // Restrained lens refraction tuned for authentic iOS 26/27 glass without weird distortion
                lens(refractionHeight = 10.dp.toPx(), refractionAmount = 18.dp.toPx())
            },
            onDrawSurface = {
                drawRect(surfaceTint)
            }
        )
        useBlurOnly -> Modifier.drawBackdrop(
            backdrop = backdrop,
            shape = { capsuleShape },
            effects = {
                blur(16.dp.toPx())
            },
            onDrawSurface = {
                drawRect(surfaceTint)
            }
        )
        else -> Modifier.background(fallbackFill, capsuleShape)
    }

    Box(
        modifier = modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .padding(horizontal = 20.dp, vertical = 12.dp),
        contentAlignment = Alignment.Center
    ) {
        BoxWithConstraints(
            modifier = Modifier
                .fillMaxWidth()
                .height(64.dp)
                .shadow(
                    elevation = if (isDark) 18.dp else 14.dp,
                    shape = capsuleShape,
                    ambientColor = Color.Black.copy(alpha = 0.14f),
                    spotColor = Color.Black.copy(alpha = 0.16f)
                )
                .clip(capsuleShape)
                .then(glassModifier)
                .border(width = 1.dp, brush = rimBrush, shape = capsuleShape)
                .padding(5.dp)
        ) {
            val tabCount = tabs.size.coerceAtLeast(1)
            val slotWidth = maxWidth / tabCount
            val indicatorOffset by animateDpAsState(
                targetValue = slotWidth * selectedIndex.coerceIn(0, tabCount - 1),
                animationSpec = spring(
                    dampingRatio = 0.82f,
                    stiffness = Spring.StiffnessMediumLow
                ),
                label = "liquid_glass_pill_offset"
            )

            // Sliding inner liquid capsule indicator
            Box(
                modifier = Modifier
                    .offset(x = indicatorOffset)
                    .width(slotWidth)
                    .fillMaxHeight()
                    .clip(CircleShape)
                    .background(activePillFill)
                    .border(
                        width = 0.75.dp,
                        color = if (isDark) Color.White.copy(alpha = 0.14f) else Color.White.copy(alpha = 0.85f),
                        shape = CircleShape
                    )
            )

            Row(
                modifier = Modifier.fillMaxSize(),
                verticalAlignment = Alignment.CenterVertically
            ) {
                tabs.forEachIndexed { idx, tab ->
                    val isSelected = idx == selectedIndex
                    val contentColor by animateColorAsState(
                        targetValue = if (isSelected) {
                            MaterialTheme.colorScheme.primary
                        } else {
                            MaterialTheme.colorScheme.onSurfaceVariant
                        },
                        label = "nav_tab_color"
                    )
                    val iconScale by animateFloatAsState(
                        targetValue = if (isSelected) 1.06f else 1.0f,
                        animationSpec = spring(
                            dampingRatio = Spring.DampingRatioNoBouncy,
                            stiffness = Spring.StiffnessMedium
                        ),
                        label = "nav_tab_scale"
                    )
                    val interaction = remember { MutableInteractionSource() }

                    Column(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxHeight()
                            .clip(CircleShape)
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
                            modifier = Modifier
                                .size(22.dp)
                                .scale(iconScale)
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
