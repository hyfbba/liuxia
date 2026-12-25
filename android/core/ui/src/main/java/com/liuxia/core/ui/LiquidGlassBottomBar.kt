package com.liuxia.core.ui

import android.os.Build
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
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
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.LocalViewConfiguration
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.role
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
 * Telegram × iOS 26 Flagship Liquid Glass & Crisp Low-Power Floating Navigation Dock:
 * - Zero raw text bleed-through: 30dp Gaussian frost + satin translucent crystal wash melts
 *   scrolling cards into luminous ambient haze while keeping icons razor-sharp.
 * - Non-recursive frosted lens droplet: lifted crystal droplet refracts ONLY the already-frosted
 *   `barGlassBackdrop`, never exposing sharp background content behind the dock.
 * - Crisp Low-Power Mode: Pure frosted white (light) / Telegram Night Slate (dark) dock with an
 *   airy soft-azure sliding pill BEHIND vibrant azure icons & labels (zero white-on-white blur!).
 * - Telegram-grade playful icon micro-bounce + tilt + velocity stretch on tab changes.
 * - Delicate linear-motor micro-tick haptics (only when actually changing tabs).
 */
@Composable
fun LiquidGlassBottomBar(
    tabs: List<LiquidNavTab>,
    selectedIndex: Int,
    backdrop: LayerBackdrop,
    onSelect: (Int) -> Unit,
    modifier: Modifier = Modifier,
    pageOffsetFraction: Float = 0f,
    hapticsEnabled: Boolean = LocalLiuxiaHapticsEnabled.current,
    lowPowerMode: Boolean = false,
    darkThemeOverride: Boolean? = null
) {
    val isDark = darkThemeOverride ?: LocalLiuxiaDarkTheme.current
    val density = LocalDensity.current
    val view = LocalView.current
    val touchSlop = LocalViewConfiguration.current.touchSlop
    val scope = rememberCoroutineScope()
    val tabCount = tabs.size.coerceAtLeast(1)
    val maxIdx = (tabCount - 1).toFloat()

    val currentSelectedIndex by rememberUpdatedState(selectedIndex)
    val currentHapticsEnabled by rememberUpdatedState(hapticsEnabled)
    val currentOnSelect by rememberUpdatedState(onSelect)

    val barGlassBackdrop = rememberLayerBackdrop()

    var isDragging by remember { mutableStateOf(false) }
    var dragIndex by remember { mutableFloatStateOf(selectedIndex.toFloat()) }
    var motionStretch by remember { mutableFloatStateOf(0f) }
    var lastObservedPos by remember { mutableFloatStateOf(selectedIndex.toFloat()) }
    var lastHapticTab by remember { mutableIntStateOf(selectedIndex) }
    val liftAnim = remember { Animatable(0f) }

    val pagerContinuousIndex = (selectedIndex.toFloat() + pageOffsetFraction).coerceIn(0f, maxIdx)

    LaunchedEffect(pagerContinuousIndex, isDragging) {
        if (!isDragging) {
            val delta = abs(pagerContinuousIndex - lastObservedPos)
            lastObservedPos = pagerContinuousIndex
            motionStretch = (delta * 0.45f).coerceIn(0f, 0.13f)
        }
    }

    val smoothStretch by animateFloatAsState(
        targetValue = motionStretch,
        animationSpec = spring(dampingRatio = 0.64f, stiffness = 460f),
        label = "tg_nav_pill_stretch"
    )

    val visualPosition = if (isDragging) dragIndex else pagerContinuousIndex
    val activeHighlightIdx = visualPosition.roundToInt().coerceIn(0, tabCount - 1)

    val useLiquidGlass = !lowPowerMode && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
    val useBlurOnly = !lowPowerMode && Build.VERSION.SDK_INT in Build.VERSION_CODES.S..Build.VERSION_CODES.S_V2

    val capsuleShape = RoundedCornerShape(33.dp)

    val outerRimBrush = remember(isDark, lowPowerMode) {
        when {
            isDark -> Brush.verticalGradient(
                listOf(Color.White.copy(alpha = 0.20f), Color.White.copy(alpha = 0.05f), Color.White.copy(alpha = 0.10f))
            )
            lowPowerMode -> Brush.verticalGradient(
                listOf(Color.White, Color(0xFF0F172A).copy(alpha = 0.07f), Color(0xFF0F172A).copy(alpha = 0.04f))
            )
            else -> Brush.verticalGradient(
                listOf(Color.White.copy(alpha = 0.96f), Color(0xFF0F172A).copy(alpha = 0.07f), Color.White.copy(alpha = 0.82f))
            )
        }
    }

    // High-clarity frosted crystal wash — softens background cards into luminous mist with zero text clutter
    val glassSurfaceWash = if (isDark) {
        Color(0xFF151F2A).copy(alpha = 0.78f)
    } else {
        Color(0xFFFFFFFF).copy(alpha = 0.80f)
    }
    val lowPowerBarFill = if (isDark) {
        Color(0xFF17212B).copy(alpha = 0.98f)
    } else {
        Color(0xFFFFFFFF).copy(alpha = 0.98f)
    }

    // Airy TG Azure-tinted sliding capsule sitting strictly BEHIND icons/labels in BOTH modes!
    val restingPillBrush = remember(isDark, lowPowerMode) {
        when {
            lowPowerMode && !isDark -> Brush.verticalGradient(
                listOf(Color(0xFFE7F3FF), Color(0xFFDCEEFF))
            )
            lowPowerMode && isDark -> Brush.verticalGradient(
                listOf(Color(0xFF243D57), Color(0xFF1B3046))
            )
            !isDark -> Brush.verticalGradient(
                listOf(Color(0xFF007AFF).copy(alpha = 0.14f), Color(0xFF007AFF).copy(alpha = 0.08f))
            )
            else -> Brush.verticalGradient(
                listOf(Color(0xFF40A7E3).copy(alpha = 0.24f), Color(0xFF40A7E3).copy(alpha = 0.14f))
            )
        }
    }
    val restingPillBorder = remember(isDark, lowPowerMode) {
        when {
            lowPowerMode && !isDark -> Color(0xFF007AFF).copy(alpha = 0.14f)
            lowPowerMode && isDark -> Color(0xFF40A7E3).copy(alpha = 0.24f)
            !isDark -> Color(0xFF007AFF).copy(alpha = 0.16f)
            else -> Color(0xFF40A7E3).copy(alpha = 0.26f)
        }
    }

    val activeContentColor = if (isDark) Color(0xFF4EB2F5) else Color(0xFF007AFF)
    val inactiveContentColor = if (isDark) Color(0xFF8398AF) else Color(0xFF6B7C93)

    val outerGlassModifier = when {
        useLiquidGlass -> Modifier.drawBackdrop(
            backdrop = backdrop,
            shape = { capsuleShape },
            effects = {
                vibrancy()
                blur(30.dp.toPx())
                lens(refractionHeight = 8.dp.toPx(), refractionAmount = 13.dp.toPx())
            },
            highlight = {
                Highlight.Default.copy(alpha = if (isDark) 0.24f else 0.48f)
            },
            onDrawSurface = {
                drawRect(glassSurfaceWash)
            }
        )
        useBlurOnly -> Modifier.drawBackdrop(
            backdrop = backdrop,
            shape = { capsuleShape },
            effects = { blur(28.dp.toPx()) },
            onDrawSurface = { drawRect(glassSurfaceWash.copy(alpha = 0.84f)) }
        )
        else -> Modifier.background(lowPowerBarFill, capsuleShape)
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
        ) {
            val outerWidthPx = with(density) { maxWidth.toPx() }.coerceAtLeast(1f)
            val innerPad = 5.dp
            val innerPadPx = with(density) { innerPad.toPx() }
            val innerWidth = (maxWidth - innerPad * 2).coerceAtLeast(1.dp)
            val innerWidthPx = (outerWidthPx - innerPadPx * 2f).coerceAtLeast(1f)
            val slotWidth = innerWidth / tabCount
            val slotWidthPx = innerWidthPx / tabCount

            // Layer 1: Frosted Glass Dock + Resting Pill (behind tabs) + Crisp Tab Icons/Labels
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .shadow(
                        elevation = if (isDark) 20.dp else 14.dp,
                        shape = capsuleShape,
                        ambientColor = Color(0xFF0055B8).copy(alpha = if (isDark) 0.30f else 0.08f),
                        spotColor = Color(0xFF0F172A).copy(alpha = if (isDark) 0.44f else 0.10f)
                    )
                    .layerBackdrop(barGlassBackdrop)
                    .clip(capsuleShape)
                    .then(outerGlassModifier)
                    .border(width = 0.9.dp, brush = outerRimBrush, shape = capsuleShape)
                    .padding(innerPad)
            ) {
                // 1A. Sliding Active Capsule Pill (strictly BEHIND tab icons/labels)
                Box(
                    modifier = Modifier
                        .graphicsLayer {
                            translationX = visualPosition * slotWidthPx
                            val lift = liftAnim.value
                            val s = smoothStretch
                            alpha = if (useLiquidGlass) (1f - lift * 0.78f).coerceIn(0.22f, 1f) else 1f
                            val pressBoost = if (useLiquidGlass) 1f else (1f + 0.045f * lift)
                            scaleX = pressBoost * (1f + s)
                            scaleY = pressBoost * (1f - s * 0.42f)
                        }
                        .width(slotWidth)
                        .fillMaxHeight()
                        .clip(CircleShape)
                        .background(restingPillBrush, CircleShape)
                        .border(width = 0.75.dp, color = restingPillBorder, shape = CircleShape)
                )

                // 1B. Tab Icons & Labels with TG playful icon bounce + unified Tap/Drag handler
                Row(
                    modifier = Modifier
                        .fillMaxSize()
                        .pointerInput(tabCount, slotWidthPx, touchSlop) {
                            awaitEachGesture {
                                val down = awaitFirstDown(requireUnconsumed = false)
                                val downX = down.position.x
                                val tappedIdx = (downX / slotWidthPx).toInt().coerceIn(0, tabCount - 1)
                                var draggingNow = false
                                var lastX = downX
                                var lastTime = down.uptimeMillis
                                var targetIdx = tappedIdx
                                lastHapticTab = currentSelectedIndex

                                while (true) {
                                    val event = awaitPointerEvent()
                                    val change = event.changes.firstOrNull { it.id == down.id } ?: break
                                    if (!change.pressed) break

                                    val curX = change.position.x
                                    if (!draggingNow && abs(curX - downX) > touchSlop) {
                                        draggingNow = true
                                        isDragging = true
                                        val initialContinuous = ((curX / slotWidthPx) - 0.5f).coerceIn(0f, maxIdx)
                                        dragIndex = initialContinuous
                                        targetIdx = initialContinuous.roundToInt().coerceIn(0, tabCount - 1)
                                        if (targetIdx != lastHapticTab) {
                                            lastHapticTab = targetIdx
                                            LiuxiaHaptics.scrubTick(view, currentHapticsEnabled)
                                        }
                                        scope.launch {
                                            liftAnim.animateTo(1f, spring(dampingRatio = 0.68f, stiffness = 480f))
                                        }
                                    }

                                    if (draggingNow) {
                                        val dt = (change.uptimeMillis - lastTime).coerceAtLeast(1L)
                                        val vx = ((curX - lastX) / dt).coerceIn(-2.5f, 2.5f)
                                        motionStretch = (abs(vx) * 0.07f).coerceIn(0f, 0.14f)
                                        lastX = curX
                                        lastTime = change.uptimeMillis

                                        val raw = (curX / slotWidthPx) - 0.5f
                                        val rubber = when {
                                            raw < 0f -> raw * 0.16f
                                            raw > maxIdx -> maxIdx + (raw - maxIdx) * 0.16f
                                            else -> raw
                                        }
                                        dragIndex = rubber
                                        targetIdx = raw.coerceIn(0f, maxIdx).roundToInt().coerceIn(0, tabCount - 1)
                                        if (targetIdx != lastHapticTab) {
                                            lastHapticTab = targetIdx
                                            LiuxiaHaptics.scrubTick(view, currentHapticsEnabled)
                                        }
                                        change.consume()
                                    }
                                }

                                if (draggingNow) {
                                    motionStretch = 0f
                                    isDragging = false
                                    lastObservedPos = targetIdx.toFloat()
                                    if (targetIdx != currentSelectedIndex) {
                                        currentOnSelect(targetIdx)
                                    }
                                    scope.launch {
                                        liftAnim.animateTo(0f, spring(dampingRatio = 0.70f, stiffness = 420f))
                                    }
                                } else {
                                    if (tappedIdx != currentSelectedIndex) {
                                        LiuxiaHaptics.tabTick(view, currentHapticsEnabled)
                                        currentOnSelect(tappedIdx)
                                    }
                                }
                            }
                        },
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    tabs.forEachIndexed { idx, tab ->
                        val isSelected = idx == activeHighlightIdx
                        val contentColor by animateColorAsState(
                            targetValue = if (isSelected) activeContentColor else inactiveContentColor,
                            animationSpec = tween(durationMillis = 170),
                            label = "tg_tab_color"
                        )
                        // TG-style playful spring icon bounce + brief micro-tilt when becoming active
                        val popScale = remember { Animatable(if (isSelected) 1.06f else 0.96f) }
                        val popTilt = remember { Animatable(0f) }
                        LaunchedEffect(isSelected) {
                            if (isSelected) {
                                launch {
                                    popScale.snapTo(0.86f)
                                    popScale.animateTo(1.07f, spring(dampingRatio = 0.44f, stiffness = 480f))
                                }
                                launch {
                                    popTilt.snapTo(-6f)
                                    popTilt.animateTo(0f, spring(dampingRatio = 0.48f, stiffness = 440f))
                                }
                            } else {
                                launch { popScale.animateTo(0.96f, spring(dampingRatio = 0.76f, stiffness = 420f)) }
                                launch { popTilt.animateTo(0f, tween(120)) }
                            }
                        }

                        Column(
                            modifier = Modifier
                                .weight(1f)
                                .fillMaxHeight()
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
                                modifier = Modifier
                                    .size(22.dp)
                                    .graphicsLayer {
                                        scaleX = popScale.value
                                        scaleY = popScale.value
                                        rotationZ = popTilt.value
                                    }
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

            // Layer 2: Lifted Optical Crystal Droplet Lens (ONLY active during drag in Liquid Glass mode)
            if (useLiquidGlass && liftAnim.value > 0.01f) {
                Box(
                    modifier = Modifier
                        .padding(innerPad)
                        .graphicsLayer {
                            val lift = liftAnim.value
                            val s = smoothStretch
                            translationX = visualPosition * slotWidthPx
                            alpha = lift.coerceIn(0f, 1f)
                            val zoom = 1f + 0.12f * lift
                            scaleX = zoom * (1f + s)
                            scaleY = zoom * (1f - s * 0.42f)
                        }
                        .width(slotWidth)
                        .fillMaxHeight()
                        .drawBackdrop(
                            backdrop = barGlassBackdrop,
                            shape = { CircleShape },
                            effects = {
                                val lift = liftAnim.value
                                lens(
                                    refractionHeight = (7f + 9f * lift).dp.toPx(),
                                    refractionAmount = (12f + 16f * lift).dp.toPx(),
                                    depthEffect = true,
                                    chromaticAberration = true
                                )
                            },
                            highlight = {
                                Highlight.Default.copy(alpha = 0.56f * liftAnim.value)
                            },
                            shadow = {
                                Shadow(alpha = 0.14f * liftAnim.value)
                            },
                            innerShadow = {
                                InnerShadow(
                                    radius = (4f + 4f * liftAnim.value).dp,
                                    alpha = 0.20f * liftAnim.value
                                )
                            },
                            onDrawSurface = {
                                val tint = if (isDark) Color(0xFF40A7E3).copy(alpha = 0.14f) else Color(0xFF007AFF).copy(alpha = 0.08f)
                                drawRect(tint)
                            }
                        )
                )
            }
        }
    }
}
