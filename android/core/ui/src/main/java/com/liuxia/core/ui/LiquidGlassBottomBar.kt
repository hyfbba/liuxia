package com.liuxia.core.ui

import android.os.Build
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.kyant.backdrop.backdrops.LayerBackdrop
import com.kyant.backdrop.backdrops.layerBackdrop
import com.kyant.backdrop.backdrops.rememberCombinedBackdrop
import com.kyant.backdrop.backdrops.rememberLayerBackdrop
import com.kyant.backdrop.drawBackdrop
import com.kyant.backdrop.effects.blur
import com.kyant.backdrop.effects.lens
import com.kyant.backdrop.effects.vibrancy
import com.kyant.backdrop.highlight.Highlight
import com.kyant.backdrop.shadow.InnerShadow
import com.kyant.backdrop.shadow.Shadow
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.roundToInt

data class LiquidNavTab(
    val id: String,
    val label: String,
    val icon: ImageVector
)

@Composable
fun rememberLiuxiaBackdrop(): LayerBackdrop = rememberLayerBackdrop()

fun Modifier.liuxiaBackdropSource(backdrop: LayerBackdrop): Modifier = this.layerBackdrop(backdrop)

/**
 * Flagship iOS 26/27 & Kyant0/AndroidLiquidGlass (`LiquidBottomTabs`) floating refraction capsule bar:
 * - Real-time 1:1 sync with `HorizontalPager` swipe (`selectedIndex + pageOffsetFraction`).
 * - Direct finger press & horizontal drag across the glass bar: the active crystal lens expands
 *   into a magnifying liquid droplet with optical `lens(..., chromaticAberration = true)` dispersion,
 *   velocity-coupled rubber-band stretch, haptic tab ticks, and damped spring settling.
 * - Dual-layer backdrop (`rememberCombinedBackdrop(backdrop, tabsBackdrop)`) so the active droplet
 *   genuinely refracts both scrolled page content AND the underlying tab icons/labels.
 */
@Composable
fun LiquidGlassBottomBar(
    tabs: List<LiquidNavTab>,
    selectedIndex: Int,
    backdrop: LayerBackdrop,
    onSelect: (Int) -> Unit,
    modifier: Modifier = Modifier,
    pageOffsetFraction: Float = 0f,
    hapticsEnabled: Boolean = true,
    lowPowerMode: Boolean = false,
    darkThemeOverride: Boolean? = null
) {
    val isDark = darkThemeOverride ?: isSystemInDarkTheme()
    val density = LocalDensity.current
    val haptic = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val tabCount = tabs.size.coerceAtLeast(1)
    val maxIdx = (tabCount - 1).toFloat()

    val tabsBackdrop = rememberLayerBackdrop()
    val combinedBackdrop = rememberCombinedBackdrop(backdrop, tabsBackdrop)

    // Gesture & spring-physics droplet state
    var isDragging by remember { mutableStateOf(false) }
    var dragVelocity by remember { mutableFloatStateOf(0f) }
    var lastHapticTab by remember { mutableIntStateOf(selectedIndex) }
    val pressAnim = remember { Animatable(0f) }
    val dropletIndexAnim = remember { Animatable(selectedIndex.toFloat()) }

    val pagerContinuousIndex = (selectedIndex.toFloat() + pageOffsetFraction).coerceIn(0f, maxIdx)

    LaunchedEffect(pagerContinuousIndex, isDragging) {
        if (!isDragging) {
            if (abs(pageOffsetFraction) > 0.001f) {
                dropletIndexAnim.snapTo(pagerContinuousIndex)
            } else {
                dropletIndexAnim.animateTo(
                    targetValue = selectedIndex.toFloat().coerceIn(0f, maxIdx),
                    animationSpec = spring(
                        dampingRatio = 0.72f,
                        stiffness = 380f
                    )
                )
            }
        }
    }

    val capsuleShape = RoundedCornerShape(34.dp)
    val outerRimBrush = remember(isDark) {
        if (isDark) {
            Brush.verticalGradient(
                listOf(Color.White.copy(alpha = 0.28f), Color.White.copy(alpha = 0.06f), Color.White.copy(alpha = 0.14f))
            )
        } else {
            Brush.verticalGradient(
                listOf(Color.White.copy(alpha = 0.96f), Color(0xFF1A1816).copy(alpha = 0.07f), Color.White.copy(alpha = 0.78f))
            )
        }
    }

    val barSurfaceWash = if (isDark) {
        Color(0xFF181716).copy(alpha = 0.42f)
    } else {
        Color(0xFFFCFAF8).copy(alpha = 0.48f)
    }
    val fallbackBarFill = if (isDark) {
        Color(0xFF1C1B1A).copy(alpha = 0.90f)
    } else {
        Color(0xFFFCFAF8).copy(alpha = 0.88f)
    }

    val restingPillFill = if (isDark) {
        Color.White.copy(alpha = 0.14f)
    } else {
        Color.White.copy(alpha = 0.76f)
    }
    val activeContentColor = if (isDark) Color(0xFFFAF8F5) else Color(0xFF111111)
    val inactiveContentColor = if (isDark) Color(0xFFA09A93) else Color(0xFF6B655E)

    val useLiquidGlass = !lowPowerMode && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
    val useBlurOnly = !lowPowerMode && Build.VERSION.SDK_INT in Build.VERSION_CODES.S..Build.VERSION_CODES.S_V2

    val outerGlassModifier = when {
        useLiquidGlass -> Modifier.drawBackdrop(
            backdrop = backdrop,
            shape = { capsuleShape },
            effects = {
                vibrancy()
                blur(14.dp.toPx())
                lens(refractionHeight = 14.dp.toPx(), refractionAmount = 22.dp.toPx())
            },
            highlight = {
                Highlight.Default.copy(alpha = if (isDark) 0.35f else 0.6f)
            },
            onDrawSurface = {
                drawRect(barSurfaceWash)
            }
        )
        useBlurOnly -> Modifier.drawBackdrop(
            backdrop = backdrop,
            shape = { capsuleShape },
            effects = { blur(16.dp.toPx()) },
            onDrawSurface = { drawRect(barSurfaceWash) }
        )
        else -> Modifier.background(fallbackBarFill, capsuleShape)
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
                .height(66.dp)
                .shadow(
                    elevation = if (isDark) 22.dp else 18.dp,
                    shape = capsuleShape,
                    ambientColor = Color.Black.copy(alpha = if (isDark) 0.42f else 0.11f),
                    spotColor = Color.Black.copy(alpha = if (isDark) 0.48f else 0.14f)
                )
                .clip(capsuleShape)
                .then(outerGlassModifier)
                .border(width = 1.dp, brush = outerRimBrush, shape = capsuleShape)
                .padding(5.dp)
        ) {
            val innerWidthPx = with(density) { maxWidth.toPx() }.coerceAtLeast(1f)
            val slotWidth = maxWidth / tabCount
            val slotWidthPx = innerWidthPx / tabCount
            val currentHighlightedIdx = dropletIndexAnim.value.roundToInt().coerceIn(0, tabCount - 1)

            // Layer 1: Tab icons & labels captured into `tabsBackdrop` so the liquid droplet can refract them
            Row(
                modifier = Modifier
                    .fillMaxSize()
                    .layerBackdrop(tabsBackdrop)
                    .pointerInput(tabCount, innerWidthPx, hapticsEnabled) {
                        awaitEachGesture {
                            val down = awaitFirstDown(requireUnconsumed = false)
                            val initialIdx = (down.position.x / slotWidthPx).toInt().coerceIn(0, tabCount - 1)
                            isDragging = true
                            dragVelocity = 0f
                            lastHapticTab = initialIdx
                            if (hapticsEnabled) {
                                haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                            }
                            scope.launch {
                                pressAnim.animateTo(
                                    1f,
                                    spring(dampingRatio = 0.64f, stiffness = 460f)
                                )
                            }
                            scope.launch {
                                dropletIndexAnim.animateTo(
                                    initialIdx.toFloat(),
                                    spring(dampingRatio = 0.76f, stiffness = 420f)
                                )
                            }

                            var lastX = down.position.x
                            var lastTime = down.uptimeMillis
                            var targetIdx = initialIdx

                            while (true) {
                                val event = awaitPointerEvent()
                                val change = event.changes.firstOrNull { it.id == down.id } ?: break
                                if (!change.pressed) {
                                    break
                                }
                                val curX = change.position.x
                                val dt = (change.uptimeMillis - lastTime).coerceAtLeast(1L)
                                val vx = ((curX - lastX) / dt).coerceIn(-2.5f, 2.5f)
                                dragVelocity = dragVelocity * 0.65f + vx * 0.35f
                                lastX = curX
                                lastTime = change.uptimeMillis

                                val continuous = ((curX / slotWidthPx) - 0.5f).coerceIn(0f, maxIdx)
                                targetIdx = continuous.roundToInt().coerceIn(0, tabCount - 1)
                                if (targetIdx != lastHapticTab) {
                                    lastHapticTab = targetIdx
                                    if (hapticsEnabled) {
                                        haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                    }
                                }
                                scope.launch { dropletIndexAnim.snapTo(continuous) }
                                change.consume()
                            }

                            isDragging = false
                            dragVelocity = 0f
                            onSelect(targetIdx)
                            scope.launch {
                                pressAnim.animateTo(
                                    0f,
                                    spring(dampingRatio = 0.68f, stiffness = 360f)
                                )
                            }
                            scope.launch {
                                dropletIndexAnim.animateTo(
                                    targetIdx.toFloat(),
                                    spring(dampingRatio = 0.70f, stiffness = 360f)
                                )
                            }
                        }
                    },
                verticalAlignment = Alignment.CenterVertically
            ) {
                tabs.forEachIndexed { idx, tab ->
                    val isSelected = idx == currentHighlightedIdx
                    val contentColor by animateColorAsState(
                        targetValue = if (isSelected) activeContentColor else inactiveContentColor,
                        label = "liquid_tab_color"
                    )
                    val iconScale by animateFloatAsState(
                        targetValue = if (isSelected) 1.08f else 0.96f,
                        animationSpec = spring(dampingRatio = 0.68f, stiffness = Spring.StiffnessMedium),
                        label = "liquid_tab_scale"
                    )

                    Column(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxHeight()
                            .scale(iconScale)
                            .semantics {
                                role = Role.Tab
                                selected = isSelected
                            },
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

            // Layer 2: Floating Crystal Liquid-Glass Droplet Lens riding above tabs (real optical refraction + dispersion)
            val p = pressAnim.value
            val velStretch = (abs(dragVelocity) * 0.08f).coerceIn(0f, 0.14f)
            val dropletModifier = if (useLiquidGlass) {
                Modifier.drawBackdrop(
                    backdrop = combinedBackdrop,
                    shape = { CircleShape },
                    effects = {
                        val activeP = pressAnim.value
                        val rHeight = (6f + 10f * activeP).dp.toPx()
                        val rAmount = (10f + 18f * activeP).dp.toPx()
                        lens(
                            refractionHeight = rHeight,
                            refractionAmount = rAmount,
                            depthEffect = true,
                            chromaticAberration = true
                        )
                    },
                    highlight = {
                        Highlight.Default.copy(alpha = 0.42f + 0.58f * pressAnim.value)
                    },
                    shadow = {
                        Shadow(alpha = 0.08f + 0.18f * pressAnim.value)
                    },
                    innerShadow = {
                        InnerShadow(
                            radius = (4f + 6f * pressAnim.value).dp,
                            alpha = 0.12f + 0.34f * pressAnim.value
                        )
                    },
                    layerBlock = {
                        val activeP = pressAnim.value
                        val baseScale = 1f + 0.14f * activeP
                        scaleX = baseScale * (1f + velStretch)
                        scaleY = baseScale * (1f - velStretch * 0.55f)
                    },
                    onDrawSurface = {
                        // Resting: luminous frosted glass pill; Pressed/Dragged: clear magnifying optical lens
                        val restingAlpha = (1f - pressAnim.value * 0.86f).coerceIn(0.08f, 1f)
                        drawRect(restingPillFill.copy(alpha = restingPillFill.alpha * restingAlpha))
                    }
                )
            } else {
                Modifier
                    .graphicsLayer {
                        val baseScale = 1f + 0.10f * p
                        scaleX = baseScale * (1f + velStretch)
                        scaleY = baseScale * (1f - velStretch * 0.5f)
                    }
                    .clip(CircleShape)
                    .background(restingPillFill.copy(alpha = (restingPillFill.alpha * (1f - 0.35f * p)).coerceIn(0.18f, 0.9f)))
                    .border(
                        width = 1.dp,
                        color = Color.White.copy(alpha = if (isDark) 0.24f else 0.88f),
                        shape = CircleShape
                    )
            }

            Box(
                modifier = Modifier
                    .graphicsLayer {
                        translationX = dropletIndexAnim.value * slotWidthPx
                    }
                    .width(slotWidth)
                    .fillMaxHeight()
                    .then(dropletModifier)
            )
        }
    }
}
