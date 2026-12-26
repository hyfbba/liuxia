package com.liuxia.core.ui

import android.os.Build
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.EaseOut
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.interaction.MutableInteractionSource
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
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.LocalViewConfiguration
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.util.fastCoerceIn
import androidx.compose.ui.util.fastRoundToInt
import androidx.compose.ui.util.lerp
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
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sign
import kotlin.math.sin

data class LiquidNavTab(
    val id: String,
    val label: String,
    val icon: ImageVector
)

private val LocalTabScale = staticCompositionLocalOf { { 1f } }

@Composable
fun rememberLiuxiaBackdrop(): LayerBackdrop = rememberLayerBackdrop()

fun Modifier.liuxiaBackdropSource(backdrop: LayerBackdrop): Modifier = this.layerBackdrop(backdrop)

/**
 * Kyant0/AndroidLiquidGlass DampedDragAnimation physics refined for silky zero-jitter Compose Android:
 * - Single coordinated Job per animation channel (move / press / velocity) prevents competing springs.
 * - Symmetric horizontal stretch (`abs(velocity)`) avoids direction-flip pops.
 * - `targetValue` updates synchronously before coroutine launch so LaunchedEffect never fights user gestures.
 */
private class LiquidDockPhysics(
    private val scope: CoroutineScope,
    initialValue: Float,
    private val valueRange: ClosedFloatingPointRange<Float>,
    private val initialScale: Float = 1f,
    private val pressedScale: Float = 78f / 56f
) {
    private val tapValueSpec = spring<Float>(dampingRatio = 0.92f, stiffness = 520f, visibilityThreshold = 0.001f)
    private val velocitySpec = spring<Float>(dampingRatio = 0.90f, stiffness = 360f, visibilityThreshold = 0.01f)
    private val pressSpec = spring<Float>(dampingRatio = 1f, stiffness = 700f, visibilityThreshold = 0.001f)
    private val scaleXSpec = spring<Float>(dampingRatio = 0.82f, stiffness = 420f, visibilityThreshold = 0.001f)
    private val scaleYSpec = spring<Float>(dampingRatio = 0.86f, stiffness = 420f, visibilityThreshold = 0.001f)

    private val valueAnim = Animatable(initialValue, 0.001f)
    private val velocityAnim = Animatable(0f, 0.05f)
    private val pressAnim = Animatable(0f, 0.001f)
    private val scaleXAnim = Animatable(initialScale, 0.001f)
    private val scaleYAnim = Animatable(initialScale, 0.001f)
    private val offsetAnim = Animatable(0f, 0.5f)

    // Direct synchronous UI-thread state during active touch drag:
    // Eliminates 240Hz/480Hz touch-sampling coroutine cancellation starvation completely!
    private var dragOverrideValue by mutableFloatStateOf(Float.NaN)
    private var dragOverrideSpeed by mutableFloatStateOf(0f)
    private var dragOverrideOffsetPx by mutableFloatStateOf(0f)

    private var moveJob: Job? = null
    private var pressJob: Job? = null
    private var velJob: Job? = null
    private var offsetJob: Job? = null
    private var desiredTarget: Float = initialValue

    val value: Float get() = if (!dragOverrideValue.isNaN()) dragOverrideValue else valueAnim.value
    val targetValue: Float get() = desiredTarget
    val pressProgress: Float get() = pressAnim.value
    val scaleX: Float get() = scaleXAnim.value
    val scaleY: Float get() = scaleYAnim.value
    val velocity: Float get() = if (!dragOverrideValue.isNaN()) dragOverrideSpeed else velocityAnim.value
    val panelDragOffsetPx: Float get() = if (!dragOverrideValue.isNaN()) dragOverrideOffsetPx else offsetAnim.value

    fun press() {
        pressJob?.cancel()
        pressJob = scope.launch {
            launch { pressAnim.animateTo(1f, pressSpec) }
            launch { scaleXAnim.animateTo(pressedScale, scaleXSpec) }
            launch { scaleYAnim.animateTo(pressedScale, scaleYSpec) }
        }
    }

    fun release() {
        pressJob?.cancel()
        pressJob = scope.launch {
            launch { pressAnim.animateTo(0f, pressSpec) }
            launch { scaleXAnim.animateTo(initialScale, scaleXSpec) }
            launch { scaleYAnim.animateTo(initialScale, scaleYSpec) }
        }
        velJob?.cancel()
        velJob = scope.launch {
            velocityAnim.animateTo(0f, velocitySpec)
        }
    }

    fun snapFromPager(pos: Float) {
        val clamped = pos.coerceIn(valueRange)
        dragOverrideValue = Float.NaN
        desiredTarget = clamped
        moveJob?.cancel()
        moveJob = scope.launch {
            valueAnim.snapTo(clamped)
        }
    }

    fun updateDragDirect(target: Float, smoothedSpeed: Float, offsetPx: Float) {
        val clamped = target.coerceIn(valueRange)
        if (dragOverrideValue.isNaN()) {
            moveJob?.cancel()
            velJob?.cancel()
            offsetJob?.cancel()
        }
        desiredTarget = clamped
        dragOverrideValue = clamped
        dragOverrideSpeed = smoothedSpeed.coerceIn(0f, 2.5f)
        dragOverrideOffsetPx = offsetPx
    }

    fun finishDragToTab(targetTab: Float) {
        val clamped = targetTab.coerceIn(valueRange)
        val lastPos = if (!dragOverrideValue.isNaN()) dragOverrideValue else valueAnim.value
        val lastSpeed = if (!dragOverrideValue.isNaN()) dragOverrideSpeed else velocityAnim.value
        val lastOffset = if (!dragOverrideValue.isNaN()) dragOverrideOffsetPx else offsetAnim.value

        desiredTarget = clamped
        moveJob?.cancel()
        pressJob?.cancel()
        velJob?.cancel()
        offsetJob?.cancel()

        offsetJob = scope.launch {
            offsetAnim.snapTo(lastOffset)
            offsetAnim.animateTo(0f, spring(dampingRatio = 1f, stiffness = 360f))
        }
        velJob = scope.launch {
            velocityAnim.snapTo(lastSpeed)
            velocityAnim.animateTo(0f, velocitySpec)
        }
        moveJob = scope.launch {
            valueAnim.snapTo(lastPos)
            // Clear synchronous drag override only AFTER Animatables have snapped to exact release frame (0px jump)
            dragOverrideValue = Float.NaN
            val dist = abs(clamped - lastPos)
            if (dist >= 0.02f) {
                val glide = launch { valueAnim.animateTo(clamped, tapValueSpec) }
                val settleThreshold = (dist * 0.14f).coerceIn(0.04f, 0.14f)
                snapshotFlow { abs(valueAnim.value - clamped) }
                    .filter { it <= settleThreshold }
                    .first()
                release()
                glide.join()
            } else {
                valueAnim.animateTo(clamped, tapValueSpec)
                release()
            }
        }
    }

    fun animateToTab(targetTab: Float) {
        val clamped = targetTab.coerceIn(valueRange)
        val startVal = if (!dragOverrideValue.isNaN()) dragOverrideValue else valueAnim.value
        desiredTarget = clamped
        moveJob?.cancel()
        pressJob?.cancel()
        velJob?.cancel()

        val dist = abs(clamped - startVal)
        if (dist < 0.02f) {
            moveJob = scope.launch {
                if (!dragOverrideValue.isNaN()) {
                    valueAnim.snapTo(startVal)
                    dragOverrideValue = Float.NaN
                }
                valueAnim.animateTo(clamped, tapValueSpec)
            }
            release()
            return
        }

        val stretchPeak = (0.75f + (dist - 1f).coerceAtLeast(0f) * 0.25f).coerceAtMost(1.35f)
        pressJob = scope.launch {
            launch { pressAnim.animateTo(1f, pressSpec) }
            launch { scaleXAnim.animateTo(pressedScale, scaleXSpec) }
            launch { scaleYAnim.animateTo(pressedScale, scaleYSpec) }
        }
        velJob = scope.launch {
            velocityAnim.animateTo(stretchPeak, velocitySpec)
        }
        moveJob = scope.launch {
            if (!dragOverrideValue.isNaN()) {
                valueAnim.snapTo(startVal)
                dragOverrideValue = Float.NaN
            }
            val glide = launch { valueAnim.animateTo(clamped, tapValueSpec) }
            val settleThreshold = (dist * 0.12f).coerceIn(0.05f, 0.16f)
            snapshotFlow { abs(valueAnim.value - clamped) }
                .filter { it <= settleThreshold }
                .first()
            release()
            glide.join()
        }
    }
}

/**
 * Authentic Kyant0/AndroidLiquidGlass 3-Layer iOS 26 Liquid Glass Bottom Navigation Bar:
 * - Layer 1: Crisp, bright translucent frosted glass dock (`vibrancy` + `blur(8dp)` + `lens(24dp, 24dp)`).
 * - Layer 2: Hidden `alpha(0f)` `tabsBackdrop` tinted with the active theme's accent color.
 * - Layer 3: Floating crystal-clear liquid droplet (`rememberCombinedBackdrop(backdrop, tabsBackdrop)`):
 *   - At rest (`pressProgress = 0`): ZERO warping (`lens(0, 0)`), subtle resting pill, razor-sharp theme-colored icon & label.
 *   - On tap, drag, or HorizontalPager user swipe (`pressProgress -> 1`): swells to `78/56` (~1.39x), turns crystal-clear glass
 *     (`1f - progress` clears the resting grey fill), and applies `lens(10dp * p, 14dp * p, chromaticAberration = true)`
 *     + `Highlight` + `Shadow` + `InnerShadow` + symmetric velocity squash-and-stretch.
 */
@Composable
fun LiquidGlassBottomBar(
    tabs: List<LiquidNavTab>,
    selectedIndex: Int,
    backdrop: LayerBackdrop,
    onSelect: (Int) -> Unit,
    modifier: Modifier = Modifier,
    pageOffsetFraction: Float = 0f,
    pagerPosition: Float = (selectedIndex.toFloat() + pageOffsetFraction),
    isPagerSwiping: Boolean = false,
    hapticsEnabled: Boolean = LocalLiuxiaHapticsEnabled.current,
    lowPowerMode: Boolean = false,
    darkThemeOverride: Boolean? = null
) {
    val isDark = darkThemeOverride ?: LocalLiuxiaDarkTheme.current
    val palette = LocalLiuxiaPalette.current
    val density = LocalDensity.current
    val isRtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val view = LocalView.current
    val touchSlop = LocalViewConfiguration.current.touchSlop
    val scope = rememberCoroutineScope()
    val tabCount = tabs.size.coerceAtLeast(1)
    val maxIdx = (tabCount - 1).toFloat()

    val currentSelectedIndex by rememberUpdatedState(selectedIndex)
    val currentHapticsEnabled by rememberUpdatedState(hapticsEnabled)
    val currentOnSelect by rememberUpdatedState(onSelect)

    val useLiquidGlass = !lowPowerMode && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
    val useBlurOnly = !lowPowerMode && Build.VERSION.SDK_INT in Build.VERSION_CODES.S..Build.VERSION_CODES.S_V2

    // Low-power / pre-Android-13 crisp matte dock
    if (!useLiquidGlass) {
        CrispFallbackBottomBar(
            tabs = tabs,
            selectedIndex = selectedIndex,
            pagerPosition = pagerPosition.coerceIn(0f, maxIdx),
            isPagerSwiping = isPagerSwiping,
            backdrop = backdrop,
            useBlurOnly = useBlurOnly,
            isDark = isDark,
            palette = palette,
            hapticsEnabled = hapticsEnabled,
            onSelect = onSelect,
            modifier = modifier
        )
        return
    }

    val tabsBackdrop = rememberLayerBackdrop()
    val combinedBackdrop = rememberCombinedBackdrop(backdrop, tabsBackdrop)

    val physics = remember(scope, tabCount) {
        LiquidDockPhysics(
            scope = scope,
            initialValue = selectedIndex.toFloat(),
            valueRange = 0f..maxIdx
        )
    }

    var isDragging by remember { mutableStateOf(false) }
    var lastHapticTab by remember { mutableIntStateOf(selectedIndex) }

    // Single source of truth:
    // - Only track HorizontalPager continuously when the user's finger is actually swiping the pager (`isPagerSwiping`).
    // - When `selectedIndex` (the requested target tab) changes externally (Back button, QR scan, button jump),
    //   animate smoothly in one unbroken arc — NEVER fighting intermediate pager pages!
    val clampedPagerPos = pagerPosition.coerceIn(0f, maxIdx)
    val followPagerNow = !isDragging && isPagerSwiping

    LaunchedEffect(clampedPagerPos, followPagerNow) {
        if (followPagerNow) {
            physics.snapFromPager(clampedPagerPos)
        }
    }

    LaunchedEffect(selectedIndex, isDragging, isPagerSwiping) {
        if (!isDragging && !isPagerSwiping) {
            val target = selectedIndex.toFloat().coerceIn(0f, maxIdx)
            if (abs(physics.targetValue - target) > 0.002f) {
                physics.animateToTab(target)
            } else {
                physics.release()
            }
        }
    }

    val swipeLift = if (followPagerNow) {
        sin(abs(pageOffsetFraction).coerceIn(0f, 1f) * PI).toFloat().coerceIn(0f, 1f) * 0.92f
    } else {
        0f
    }
    val effectivePress = maxOf(physics.pressProgress, swipeLift).coerceIn(0f, 1f)
    val effectiveScaleX = if (followPagerNow) lerp(1f, 78f / 56f, swipeLift) else physics.scaleX
    val effectiveScaleY = if (followPagerNow) lerp(1f, 78f / 56f, swipeLift) else physics.scaleY

    // Kyant's clean light/dark translucent glass container (bright & luminous, never muddy grey)
    val containerColor = if (isDark) {
        Color(0xFF16161A).copy(alpha = 0.56f)
    } else {
        Color(0xFFFAFAFA).copy(alpha = 0.52f)
    }
    val baseTabInk = if (isDark) Color(0xFFE4E4E7).copy(alpha = 0.68f) else Color(0xFF18181B).copy(alpha = 0.62f)
    val accentColor = palette.glassActiveContent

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
                .height(64.dp),
            contentAlignment = Alignment.CenterStart
        ) {
            val totalWidthPx = with(density) { maxWidth.toPx() }.coerceAtLeast(1f)
            val padPx = with(density) { 4.dp.toPx() }
            val tabWidthPx = ((totalWidthPx - padPx * 2f) / tabCount).coerceAtLeast(1f)
            val tabWidthDp = with(density) { tabWidthPx.toDp() }

            val panelOffset by remember(density, totalWidthPx) {
                derivedStateOf {
                    val fraction = (physics.panelDragOffsetPx / totalWidthPx).fastCoerceIn(-1f, 1f)
                    with(density) { 4f.dp.toPx() * fraction.sign * EaseOut.transform(abs(fraction)) }
                }
            }

            // LAYER 1: Visible Base Frosted Liquid Glass Bar with Neutral Tabs
            Row(
                modifier = Modifier
                    .graphicsLayer { translationX = panelOffset }
                    .drawBackdrop(
                        backdrop = backdrop,
                        shape = { CircleShape },
                        effects = {
                            vibrancy()
                            blur(8f.dp.toPx())
                            lens(24f.dp.toPx(), 24f.dp.toPx())
                        },
                        highlight = {
                            Highlight.Default.copy(alpha = if (isDark) 0.22f else 0.45f)
                        },
                        shadow = {
                            Shadow(
                                radius = 16.dp,
                                alpha = if (isDark) 0.35f else 0.10f
                            )
                        },
                        layerBlock = {
                            val scale = lerp(1f, 1f + 16f.dp.toPx() / size.width.coerceAtLeast(1f), effectivePress)
                            scaleX = scale
                            scaleY = scale
                        },
                        onDrawSurface = { drawRect(containerColor) }
                    )
                    .height(64.dp)
                    .fillMaxWidth()
                    .padding(4.dp)
                    .pointerInput(tabCount, tabWidthPx, touchSlop, isRtl) {
                        awaitEachGesture {
                            val down = awaitFirstDown(requireUnconsumed = false)
                            val downX = down.position.x
                            val visualDownX = if (isRtl) (totalWidthPx - padPx * 2f) - downX else downX
                            val tappedIdx = (visualDownX / tabWidthPx).toInt().coerceIn(0, tabCount - 1)
                            val grabbedActiveTab = tappedIdx == currentSelectedIndex
                            val dragStartVal = physics.value
                            var draggingNow = false
                            var dragOriginX = downX
                            var lastX = downX
                            var lastTime = down.uptimeMillis
                            var emaSpeed = 0f
                            var accumDx = 0f
                            var completedNormally = false
                            lastHapticTab = currentSelectedIndex

                            if (grabbedActiveTab) {
                                physics.press()
                            }

                            try {
                                while (true) {
                                    val event = awaitPointerEvent()
                                    val change = event.changes.firstOrNull { it.id == down.id } ?: break
                                    if (!change.pressed) break

                                    val curX = change.position.x
                                    if (!draggingNow && abs(curX - downX) > touchSlop) {
                                        draggingNow = true
                                        isDragging = true
                                        dragOriginX = curX
                                        if (!grabbedActiveTab) {
                                            physics.press()
                                        }
                                    }

                                    if (draggingNow) {
                                        val dx = curX - lastX
                                        val dt = (change.uptimeMillis - lastTime).coerceAtLeast(8L)
                                        val rawSpeed = (abs(dx) / tabWidthPx) / (dt / 1000f) * 0.16f
                                        emaSpeed = (emaSpeed * 0.72f + rawSpeed * 0.28f).coerceIn(0f, 2.5f)
                                        lastX = curX
                                        lastTime = change.uptimeMillis
                                        accumDx = (accumDx + dx).coerceIn(-totalWidthPx, totalWidthPx)

                                        val deltaVisual = if (isRtl) -(curX - dragOriginX) else (curX - dragOriginX)
                                        val curVisualX = if (isRtl) (totalWidthPx - padPx * 2f) - curX else curX
                                        val continuous = if (grabbedActiveTab) {
                                            (dragStartVal + deltaVisual / tabWidthPx).fastCoerceIn(0f, maxIdx)
                                        } else {
                                            val rawTarget = ((curVisualX / tabWidthPx) - 0.5f).fastCoerceIn(0f, maxIdx)
                                            lerp(physics.value, rawTarget, 0.45f)
                                        }
                                        // Direct synchronous UI-thread update (zero coroutine cancellation starvation at 240Hz+)
                                        physics.updateDragDirect(continuous, emaSpeed, accumDx)

                                        val hoveredIdx = continuous.fastRoundToInt().fastCoerceIn(0, tabCount - 1)
                                        if (hoveredIdx != lastHapticTab) {
                                            lastHapticTab = hoveredIdx
                                            LiuxiaHaptics.scrubTick(view, currentHapticsEnabled)
                                        }
                                        change.consume()
                                    }
                                }
                                completedNormally = true
                            } finally {
                                if (draggingNow) {
                                    val targetIdx = physics.value.fastRoundToInt().fastCoerceIn(0, tabCount - 1)
                                    isDragging = false
                                    physics.finishDragToTab(targetIdx.toFloat())
                                    if (completedNormally && targetIdx != currentSelectedIndex) {
                                        currentOnSelect(targetIdx)
                                    }
                                } else if (completedNormally) {
                                    if (tappedIdx != currentSelectedIndex) {
                                        LiuxiaHaptics.tabTick(view, currentHapticsEnabled)
                                        physics.animateToTab(tappedIdx.toFloat())
                                        currentOnSelect(tappedIdx)
                                    } else {
                                        physics.release()
                                    }
                                } else {
                                    // Interrupted by system gesture / cancellation: never leave droplet stuck!
                                    isDragging = false
                                    physics.finishDragToTab(currentSelectedIndex.toFloat())
                                }
                            }
                        }
                    },
                verticalAlignment = Alignment.CenterVertically
            ) {
                tabs.forEachIndexed { idx, tab ->
                    LiquidTabItem(
                        tab = tab,
                        tint = baseTabInk,
                        isSelected = idx == selectedIndex,
                        onAccessibilityClick = {
                            if (idx != currentSelectedIndex) {
                                LiuxiaHaptics.tabTick(view, currentHapticsEnabled)
                                physics.animateToTab(idx.toFloat())
                                currentOnSelect(idx)
                            }
                        },
                        modifier = Modifier.weight(1f)
                    )
                }
            }

            // LAYER 2: Invisible Accent-Tinted Magnified Tabs Layer captured into `tabsBackdrop`
            // (Revealed strictly inside the moving Liquid Glass droplet capsule via CombinedBackdrop!)
            CompositionLocalProvider(
                LocalTabScale provides { lerp(1f, 1.16f, effectivePress) }
            ) {
                Row(
                    modifier = Modifier
                        .clearAndSetSemantics {}
                        .alpha(0f)
                        .layerBackdrop(tabsBackdrop)
                        .graphicsLayer { translationX = panelOffset }
                        .drawBackdrop(
                            backdrop = backdrop,
                            shape = { CircleShape },
                            effects = {
                                vibrancy()
                                blur(8f.dp.toPx())
                                lens(
                                    24f.dp.toPx() * effectivePress,
                                    24f.dp.toPx() * effectivePress
                                )
                            },
                            highlight = {
                                Highlight.Default.copy(alpha = effectivePress)
                            },
                            onDrawSurface = { drawRect(containerColor) }
                        )
                        .height(64.dp)
                        .fillMaxWidth()
                        .padding(4.dp)
                        .graphicsLayer(colorFilter = ColorFilter.tint(accentColor)),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    tabs.forEachIndexed { idx, tab ->
                        LiquidTabItem(
                            tab = tab,
                            tint = Color.Black,
                            isSelected = idx == selectedIndex,
                            modifier = Modifier.weight(1f)
                        )
                    }
                }
            }

            // LAYER 3: Floating Crystal-Clear Liquid Glass Droplet Pill (Zero-Warp at Rest, True iOS 26 Refraction in Motion!)
            Box(
                modifier = Modifier
                    .padding(horizontal = 4.dp)
                    .graphicsLayer {
                        val visualPos = if (isRtl) (maxIdx - physics.value) else physics.value
                        translationX = visualPos * tabWidthPx + panelOffset
                    }
                    .drawBackdrop(
                        backdrop = combinedBackdrop,
                        shape = { CircleShape },
                        effects = {
                            lens(
                                refractionHeight = 10f.dp.toPx() * effectivePress,
                                refractionAmount = 14f.dp.toPx() * effectivePress,
                                chromaticAberration = true
                            )
                        },
                        highlight = {
                            Highlight.Default.copy(alpha = effectivePress)
                        },
                        shadow = {
                            Shadow(alpha = effectivePress * 0.85f)
                        },
                        innerShadow = {
                            InnerShadow(
                                radius = 8f.dp * effectivePress,
                                alpha = effectivePress * 0.85f
                            )
                        },
                        layerBlock = {
                            val speed = (abs(physics.velocity) / 2.5f).fastCoerceIn(0f, 1f)
                            scaleX = effectiveScaleX * (1f + speed * 0.14f)
                            scaleY = effectiveScaleY * (1f - speed * 0.08f)
                        },
                        onDrawSurface = {
                            // Subtle clean pill at rest -> fades completely clear into crystal liquid glass when lifted!
                            drawRect(
                                color = if (isDark) Color.White.copy(alpha = 0.12f) else Color.Black.copy(alpha = 0.08f),
                                alpha = 1f - effectivePress
                            )
                            drawRect(Color.Black.copy(alpha = 0.025f * effectivePress))
                        }
                    )
                    .height(56.dp)
                    .width(tabWidthDp)
            )
        }
    }
}

@Composable
private fun LiquidTabItem(
    tab: LiquidNavTab,
    tint: Color,
    isSelected: Boolean,
    onAccessibilityClick: (() -> Unit)? = null,
    modifier: Modifier = Modifier
) {
    val scaleProvider = LocalTabScale.current
    Column(
        modifier = modifier
            .fillMaxHeight()
            .graphicsLayer {
                val s = scaleProvider()
                scaleX = s
                scaleY = s
            }
            .semantics {
                role = Role.Tab
                selected = isSelected
                if (onAccessibilityClick != null) {
                    onClick(label = tab.label) {
                        onAccessibilityClick()
                        true
                    }
                }
            },
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        Icon(
            imageVector = tab.icon,
            contentDescription = tab.label,
            tint = tint,
            modifier = Modifier.size(22.dp)
        )
        Text(
            text = tab.label,
            color = tint,
            fontSize = 11.sp,
            fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
            maxLines = 1
        )
    }
}

@Composable
private fun CrispFallbackBottomBar(
    tabs: List<LiquidNavTab>,
    selectedIndex: Int,
    pagerPosition: Float,
    isPagerSwiping: Boolean,
    backdrop: LayerBackdrop,
    useBlurOnly: Boolean,
    isDark: Boolean,
    palette: LiuxiaThemePalette,
    hapticsEnabled: Boolean,
    onSelect: (Int) -> Unit,
    modifier: Modifier = Modifier
) {
    val density = LocalDensity.current
    val isRtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val view = LocalView.current
    val tabCount = tabs.size.coerceAtLeast(1)
    val maxIdx = (tabCount - 1).toFloat()
    val capsuleShape = RoundedCornerShape(32.dp)
    val animatedPos = remember { Animatable(selectedIndex.toFloat()) }

    LaunchedEffect(pagerPosition, isPagerSwiping) {
        if (isPagerSwiping) {
            animatedPos.snapTo(pagerPosition.coerceIn(0f, maxIdx))
        }
    }
    LaunchedEffect(selectedIndex, isPagerSwiping) {
        if (!isPagerSwiping) {
            animatedPos.animateTo(
                targetValue = selectedIndex.toFloat().coerceIn(0f, maxIdx),
                animationSpec = spring(dampingRatio = 0.94f, stiffness = 520f)
            )
        }
    }
    val pos = animatedPos.value.coerceIn(0f, maxIdx)

    val barFill = if (isDark) MaterialTheme.colorScheme.surface.copy(alpha = 0.96f) else Color.White.copy(alpha = 0.97f)
    val borderBrush = remember(isDark) {
        if (isDark) Brush.verticalGradient(listOf(Color.White.copy(alpha = 0.18f), Color.White.copy(alpha = 0.06f)))
        else Brush.verticalGradient(listOf(Color.White, Color.Black.copy(alpha = 0.08f)))
    }
    val pillBrush = remember(palette, isDark) {
        val cols = if (isDark) palette.glassActivePillDark else palette.glassActivePillLight
        Brush.verticalGradient(cols.map { it.copy(alpha = (it.alpha * 1.25f).coerceAtMost(0.30f)) })
    }

    val bgModifier = if (useBlurOnly) {
        Modifier.drawBackdrop(
            backdrop = backdrop,
            shape = { capsuleShape },
            effects = { blur(20.dp.toPx()) },
            onDrawSurface = { drawRect(barFill.copy(alpha = 0.84f)) }
        )
    } else {
        Modifier.background(barFill, capsuleShape)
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
                .height(62.dp)
                .shadow(elevation = if (isDark) 16.dp else 10.dp, shape = capsuleShape)
                .clip(capsuleShape)
                .then(bgModifier)
                .border(0.85.dp, borderBrush, capsuleShape)
                .padding(5.dp)
        ) {
            val slotWidth = maxWidth / tabCount
            val slotWidthPx = with(density) { slotWidth.toPx() }

            Box(
                modifier = Modifier
                    .graphicsLayer { translationX = pos * slotWidthPx }
                    .width(slotWidth)
                    .fillMaxHeight()
                    .clip(CircleShape)
                    .background(pillBrush, CircleShape)
                    .border(0.75.dp, palette.glassActiveBorder, CircleShape)
            )

            Row(modifier = Modifier.fillMaxSize(), verticalAlignment = Alignment.CenterVertically) {
                tabs.forEachIndexed { idx, tab ->
                    val active = idx == selectedIndex
                    val color by animateColorAsState(
                        targetValue = if (active) palette.glassActiveContent else palette.glassInactiveContent,
                        animationSpec = tween(160),
                        label = "fallback_tab_color"
                    )
                    Column(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxHeight()
                            .clip(CircleShape)
                            .clickable(
                                interactionSource = remember { MutableInteractionSource() },
                                indication = null,
                                role = Role.Tab
                            ) {
                                if (!active) {
                                    LiuxiaHaptics.tabTick(view, hapticsEnabled)
                                    onSelect(idx)
                                }
                            },
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center
                    ) {
                        Icon(imageVector = tab.icon, contentDescription = tab.label, tint = color, modifier = Modifier.size(22.dp))
                        Text(
                            text = tab.label,
                            color = color,
                            fontSize = 11.sp,
                            fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium,
                            maxLines = 1
                        )
                    }
                }
            }
        }
    }
}
