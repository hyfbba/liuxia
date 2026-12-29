package com.liuxia.core.ui

import android.graphics.RuntimeShader
import android.os.Build
import androidx.annotation.RequiresApi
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
import androidx.compose.foundation.layout.displayCutoutPadding
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.ShaderBrush
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.toArgb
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.LayoutDirection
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
import com.kyant.shapes.Capsule
import com.kyant.shapes.RoundedCornerStyle
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.sign

data class LiquidNavTab(
    val id: String,
    val label: String,
    val icon: ImageVector
)

// Authentic Apple iOS 26 G2 curvature-continuous capsule shape for Liquid Glass dock & active lens pill
internal val ContinuousLiquidCapsule = Capsule(RoundedCornerStyle.Continuous)

private val LocalTabScale = staticCompositionLocalOf { { 1f } }

@Composable
fun rememberLiuxiaBackdrop(): LayerBackdrop = rememberLayerBackdrop()

fun Modifier.liuxiaBackdropSource(backdrop: LayerBackdrop): Modifier = this.layerBackdrop(backdrop)

private const val INTERACTIVE_HIGHLIGHT_AGSL = """
uniform float2 size;
layout(color) uniform half4 color;
uniform float radius;
uniform float2 position;

half4 main(float2 coord) {
    float dist = distance(coord, position);
    float intensity = smoothstep(radius, radius * 0.35, dist);
    return color * intensity;
}
"""

/**
 * Compose state bridge wrapping [LiquidDockPhysicsEngine] with a single frame-locked `withFrameNanos`
 * driver so:
 * - High-rate 240Hz/480Hz touch input NEVER starves or cancels spring coroutines.
 * - All frame-rate reads happen inside `graphicsLayer` / `drawBackdrop` / `drawWithContent` (0 recompositions/frame).
 * - Loop stops automatically at rest (0% idle CPU/GPU overhead).
 */
private class LiquidDockController(
    private val scope: CoroutineScope,
    initialIndex: Float,
    private val tabCount: Int
) {
    private val engine = LiquidDockPhysicsEngine(
        initialIndex = initialIndex,
        maxIndex = (tabCount - 1).coerceAtLeast(1).toFloat()
    )

    var pos by mutableFloatStateOf(engine.pos)
        private set
    var press by mutableFloatStateOf(engine.press)
        private set
    var combinedScaleX by mutableFloatStateOf(engine.combinedScaleX())
        private set
    var combinedScaleY by mutableFloatStateOf(engine.combinedScaleY())
        private set
    var panelDragPx by mutableFloatStateOf(engine.panelDragPx)
        private set

    private var frameLoopJob: Job? = null
    private var lastPagerFrameNanos: Long = 0L

    val currentPos: Float get() = engine.pos

    private fun publishSnapshot() {
        pos = engine.pos
        press = engine.press
        combinedScaleX = engine.combinedScaleX()
        combinedScaleY = engine.combinedScaleY()
        panelDragPx = engine.panelDragPx
    }

    private fun ensureFrameLoop() {
        if (frameLoopJob?.isActive == true) return
        frameLoopJob = scope.launch {
            var prevNanos = 0L
            while (isActive && engine.isSimulationActive) {
                withFrameNanos { nowNanos ->
                    val dtSec = if (prevNanos == 0L) 1f / 60f else ((nowNanos - prevNanos) / 1_000_000_000f)
                    prevNanos = nowNanos
                    engine.step(dtSec)
                    publishSnapshot()
                }
            }
            publishSnapshot()
        }
    }

    fun beginActiveTabPress() {
        engine.beginActiveTabPress()
        publishSnapshot()
        ensureFrameLoop()
    }

    fun pulseInPlace() {
        engine.pulseInPlace()
        publishSnapshot()
        ensureFrameLoop()
    }

    fun animateToTab(targetIndex: Float) {
        engine.animateToTab(targetIndex)
        publishSnapshot()
        ensureFrameLoop()
    }

    fun updateDrag(rawUnclampedTabPos: Float, rawPanelOffsetPx: Float) {
        engine.updateDrag(rawUnclampedTabPos, rawPanelOffsetPx)
        ensureFrameLoop()
    }

    fun finishDrag(allowFlingProjection: Boolean = true): Int {
        val targetIdx = engine.finishDrag(tabCount = tabCount, allowFlingProjection = allowFlingProjection)
        publishSnapshot()
        ensureFrameLoop()
        return targetIdx
    }

    fun releaseToTab(targetIndex: Float) {
        engine.releaseToTab(targetIndex)
        publishSnapshot()
        ensureFrameLoop()
    }

    fun syncExternalSelection(selectedIndex: Float) {
        engine.syncExternalSelection(selectedIndex)
        if (engine.isSimulationActive) {
            ensureFrameLoop()
        }
    }

    fun updatePagerSwipe(pagerPos: Float, pageOffsetFraction: Float) {
        val now = System.nanoTime()
        val dtSec = if (lastPagerFrameNanos == 0L) 1f / 60f else ((now - lastPagerFrameNanos) / 1_000_000_000f)
        lastPagerFrameNanos = now
        engine.updatePagerSwipe(pagerPos, pageOffsetFraction, dtSec)
        publishSnapshot()
        ensureFrameLoop()
    }

    fun finishPagerSwipe(settledIndex: Float) {
        lastPagerFrameNanos = 0L
        engine.finishPagerSwipe(settledIndex)
        publishSnapshot()
        ensureFrameLoop()
    }
}

@RequiresApi(Build.VERSION_CODES.TIRAMISU)
private fun Modifier.liquidInteractiveHighlight(
    shader: RuntimeShader?,
    isDark: Boolean,
    isRtl: Boolean,
    maxIdx: Float,
    padPx: Float,
    tabWidthPx: Float,
    controller: LiquidDockController,
    panelOffsetProvider: () -> Float
): Modifier = drawWithContent {
    val p = controller.press
    if (p > 0.005f && size.width > 1f && size.height > 1f) {
        // Strictly clip interactive sheen inside the G2 Continuous Capsule outline so ZERO rectangular glow leaks outside corners!
        val outline = ContinuousLiquidCapsule.createOutline(size, layoutDirection, this)
        val clip = Path().apply {
            when (outline) {
                is Outline.Generic -> addPath(outline.path)
                is Outline.Rounded -> addRoundRect(outline.roundRect)
                is Outline.Rectangle -> addRect(outline.rect)
            }
        }
        clipPath(clip) {
            val ambientAlpha = (if (isDark) 0.11f else 0.075f) * p
            drawRect(
                color = Color.White.copy(alpha = ambientAlpha),
                blendMode = BlendMode.Plus
            )
            if (shader != null) {
                val visualPos = if (isRtl) (maxIdx - controller.pos) else controller.pos
                val centerX = (padPx + (visualPos + 0.5f) * tabWidthPx + panelOffsetProvider()).fastCoerceIn(0f, size.width)
                val centerY = size.height * 0.5f
                val radius = (size.minDimension * 1.55f).coerceAtLeast(1f)
                val spotColor = Color.White.copy(alpha = (if (isDark) 0.22f else 0.16f) * p)
                runCatching {
                    shader.setFloatUniform("size", size.width, size.height)
                    shader.setColorUniform("color", spotColor.toArgb())
                    shader.setFloatUniform("radius", radius)
                    shader.setFloatUniform("position", centerX, centerY)
                    drawRect(
                        brush = ShaderBrush(shader),
                        blendMode = BlendMode.Plus
                    )
                }
            }
        }
    }
    drawContent()
}

/**
 * Authentic iOS 26 / Kyant0 3-Layer Liquid Glass Bottom Navigation Bar:
 * - Layer 1: Luminous frosted glass capsule (`vibrancy` + `blur(8dp)` + `lens(24dp)` + AGSL radial sheen).
 * - Layer 2: Hidden `alpha(0f)` `tabsBackdrop` tinted with active theme accent & magnified on bloom.
 * - Layer 3: Floating crystal-clear water droplet (`rememberCombinedBackdrop(backdrop, tabsBackdrop)`):
 *   - Tap ANY tab: droplet immediately blooms into crystal-clear refracting liquid glass, stretches horizontally
 *     along its flight path, magnifies & refracts icons underneath with prismatic dispersion, and settles with
 *     an organic underdamped water-tension bounce (never prematurely cancelled by recomposition).
 *   - Tap active tab: gentle in-place liquid pulse & elastic bounce.
 *   - Drag anywhere on the bar (active OR inactive tab — no long-press required): immediate silky water-inertia
 *     tracking, velocity-driven squash & stretch, edge rubber-banding, and fling-to-next-tab momentum.
 *   - Zero frame-rate recompositions: all animated state is read strictly in graphics/draw phases.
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
    val highlightShader = remember {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            runCatching { RuntimeShader(INTERACTIVE_HIGHLIGHT_AGSL) }.getOrNull()
        } else {
            null
        }
    }

    val controller = remember(scope, tabCount) {
        LiquidDockController(
            scope = scope,
            initialIndex = selectedIndex.toFloat(),
            tabCount = tabCount
        )
    }

    var isDragging by remember { mutableStateOf(false) }
    var lastHapticTab by remember { mutableIntStateOf(selectedIndex) }
    var wasFollowingPager by remember { mutableStateOf(false) }

    val clampedPagerPos = pagerPosition.coerceIn(0f, maxIdx)
    val followPagerNow = !isDragging && isPagerSwiping

    LaunchedEffect(clampedPagerPos, pageOffsetFraction, followPagerNow) {
        if (followPagerNow) {
            wasFollowingPager = true
            controller.updatePagerSwipe(clampedPagerPos, pageOffsetFraction)
        } else if (wasFollowingPager) {
            wasFollowingPager = false
            controller.finishPagerSwipe(currentSelectedIndex.toFloat())
        }
    }

    // Only react to EXTERNAL selection changes (Back button, QR scan, button jump);
    // NEVER cancel an in-flight tap/drag droplet already gliding toward `selectedIndex`!
    LaunchedEffect(selectedIndex, isDragging, isPagerSwiping) {
        if (!isDragging && !isPagerSwiping) {
            controller.syncExternalSelection(selectedIndex.toFloat())
        }
    }

    val containerColor = if (isDark) {
        Color(0xFF18181C).copy(alpha = 0.68f)
    } else {
        Color(0xFFFFFFFF).copy(alpha = 0.76f)
    }
    val outerHairline = if (isDark) Color.White.copy(alpha = 0.16f) else Color.Black.copy(alpha = 0.09f)
    val baseTabInk = palette.glassInactiveContent
    val accentColor = palette.glassActiveContent

    Box(
        modifier = modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .displayCutoutPadding()
            .padding(horizontal = 16.dp, vertical = 10.dp),
        contentAlignment = Alignment.Center
    ) {
        BoxWithConstraints(
            modifier = Modifier
                .fillMaxWidth()
                .height(58.dp),
            contentAlignment = Alignment.CenterStart
        ) {
            val totalWidthPx = with(density) { maxWidth.toPx() }.coerceAtLeast(1f)
            val padPx = with(density) { 5.dp.toPx() }
            val innerWidthPx = (totalWidthPx - padPx * 2f).coerceAtLeast(1f)
            val tabWidthPx = (innerWidthPx / tabCount).coerceAtLeast(1f)
            val tabWidthDp = with(density) { tabWidthPx.toDp() }
            val maxPanelSwayPx = with(density) { 5f.dp.toPx() }

            val panelOffsetPxProvider: () -> Float = {
                val fraction = (controller.panelDragPx / totalWidthPx).fastCoerceIn(-1f, 1f)
                maxPanelSwayPx * fraction.sign * EaseOut.transform(abs(fraction))
            }

            // LAYER 1: Authentic iOS 26 Continuous-Curvature Frosted Liquid Glass Capsule + Crisp Specular Hairline Rim
            Row(
                modifier = Modifier
                    .graphicsLayer { translationX = panelOffsetPxProvider() }
                    .drawBackdrop(
                        backdrop = backdrop,
                        shape = { ContinuousLiquidCapsule },
                        effects = {
                            vibrancy()
                            blur(10f.dp.toPx())
                            lens(
                                refractionHeight = 10f.dp.toPx(),
                                refractionAmount = 16f.dp.toPx(),
                                depthEffect = true
                            )
                        },
                        highlight = {
                            Highlight.Default.copy(alpha = if (isDark) 0.34f else 0.56f)
                        },
                        shadow = {
                            // Explicit color alpha required because Kyant0 Shadow default color is already 10% black!
                            Shadow(
                                radius = 22.dp,
                                offset = DpOffset(0.dp, 6.dp),
                                color = Color.Black.copy(alpha = if (isDark) 0.46f else 0.14f),
                                alpha = 1f
                            )
                        },
                        layerBlock = {
                            val p = controller.press
                            val scale = lerp(1f, 1f + 10f.dp.toPx() / size.width.coerceAtLeast(1f), p)
                            scaleX = scale
                            scaleY = scale
                        },
                        onDrawSurface = { drawRect(containerColor) }
                    )
                    .border(0.75.dp, outerHairline, ContinuousLiquidCapsule)
                    .liquidInteractiveHighlight(
                        shader = highlightShader,
                        isDark = isDark,
                        isRtl = isRtl,
                        maxIdx = maxIdx,
                        padPx = padPx,
                        tabWidthPx = tabWidthPx,
                        controller = controller,
                        panelOffsetProvider = panelOffsetPxProvider
                    )
                    .height(58.dp)
                    .fillMaxWidth()
                    .padding(5.dp)
                    .pointerInput(tabCount, tabWidthPx, touchSlop, isRtl) {
                        val dragActivationSlop = (touchSlop * 0.45f).coerceAtLeast(6f)
                        awaitEachGesture {
                            val down = awaitFirstDown(requireUnconsumed = false)
                            val downX = down.position.x
                            val visualDownX = if (isRtl) innerWidthPx - downX else downX
                            val tappedIdx = (visualDownX / tabWidthPx).toInt().coerceIn(0, tabCount - 1)
                            val grabbedActiveTab = tappedIdx == currentSelectedIndex
                            val dragStartPos = controller.currentPos
                            var draggingNow = false
                            var movedPastSlop = false
                            var dragOriginX = downX
                            var accumDx = 0f
                            var lastX = downX
                            var completedNormally = false
                            lastHapticTab = currentSelectedIndex

                            // Touching active tab inflates crystal droplet IMMEDIATELY (0ms wait).
                            // Touching & holding an inactive tab > 220ms flows the droplet smoothly under your finger too!
                            var holdFlowJob: Job? = null
                            if (grabbedActiveTab) {
                                controller.beginActiveTabPress()
                            } else {
                                holdFlowJob = scope.launch {
                                    delay(220L)
                                    if (!draggingNow) {
                                        draggingNow = true
                                        isDragging = true
                                        dragOriginX = downX
                                        controller.updateDrag(tappedIdx.toFloat(), 0f)
                                        LiuxiaHaptics.scrubTick(view, currentHapticsEnabled)
                                    }
                                }
                            }

                            try {
                                while (true) {
                                    val event = awaitPointerEvent()
                                    val change = event.changes.firstOrNull { it.id == down.id } ?: break
                                    if (!change.pressed) break

                                    val curX = change.position.x
                                    if (!movedPastSlop && abs(curX - downX) > dragActivationSlop) {
                                        holdFlowJob?.cancel()
                                        movedPastSlop = true
                                        draggingNow = true
                                        isDragging = true
                                        dragOriginX = downX
                                    }

                                    if (draggingNow && movedPastSlop) {
                                        val dx = curX - lastX
                                        lastX = curX
                                        accumDx = (accumDx + dx).coerceIn(-totalWidthPx, totalWidthPx)

                                        val rawUnclampedPos = if (grabbedActiveTab) {
                                            val deltaVisual = if (isRtl) -(curX - dragOriginX) else (curX - dragOriginX)
                                            dragStartPos + deltaVisual / tabWidthPx
                                        } else {
                                            val curVisualX = if (isRtl) innerWidthPx - curX else curX
                                            (curVisualX / tabWidthPx) - 0.5f
                                        }

                                        controller.updateDrag(rawUnclampedPos, accumDx)

                                        val hoveredIdx = rawUnclampedPos.fastRoundToInt().fastCoerceIn(0, tabCount - 1)
                                        if (hoveredIdx != lastHapticTab) {
                                            lastHapticTab = hoveredIdx
                                            LiuxiaHaptics.scrubTick(view, currentHapticsEnabled)
                                        }
                                        change.consume()
                                    }
                                }
                                completedNormally = true
                            } finally {
                                holdFlowJob?.cancel()
                                if (movedPastSlop) {
                                    isDragging = false
                                    if (completedNormally) {
                                        val landedIdx = controller.finishDrag(allowFlingProjection = true)
                                        if (landedIdx != currentSelectedIndex) {
                                            LiuxiaHaptics.tabTick(view, currentHapticsEnabled)
                                            currentOnSelect(landedIdx)
                                        }
                                    } else {
                                        controller.releaseToTab(currentSelectedIndex.toFloat())
                                    }
                                } else if (completedNormally) {
                                    isDragging = false
                                    if (tappedIdx != currentSelectedIndex) {
                                        LiuxiaHaptics.tabTick(view, currentHapticsEnabled)
                                        controller.animateToTab(tappedIdx.toFloat())
                                        currentOnSelect(tappedIdx)
                                    } else {
                                        controller.pulseInPlace()
                                    }
                                } else {
                                    isDragging = false
                                    controller.releaseToTab(currentSelectedIndex.toFloat())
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
                                controller.animateToTab(idx.toFloat())
                                currentOnSelect(idx)
                            }
                        },
                        modifier = Modifier.weight(1f)
                    )
                }
            }

            // LAYER 2: Invisible Accent-Tinted Magnified Tabs Layer captured into `tabsBackdrop`
            // (Revealed strictly inside the floating continuous-capsule water droplet lens!)
            CompositionLocalProvider(
                LocalTabScale provides { lerp(1f, 1.20f, controller.press) }
            ) {
                Row(
                    modifier = Modifier
                        .clearAndSetSemantics {}
                        .alpha(0f)
                        .layerBackdrop(tabsBackdrop)
                        .graphicsLayer { translationX = panelOffsetPxProvider() }
                        .drawBackdrop(
                            backdrop = backdrop,
                            shape = { ContinuousLiquidCapsule },
                            effects = {
                                val p = controller.press
                                vibrancy()
                                blur(10f.dp.toPx())
                                lens(
                                    refractionHeight = 12f.dp.toPx() * p,
                                    refractionAmount = 18f.dp.toPx() * p,
                                    depthEffect = true
                                )
                            },
                            highlight = {
                                Highlight.Default.copy(alpha = controller.press)
                            },
                            onDrawSurface = { drawRect(containerColor) }
                        )
                        .liquidInteractiveHighlight(
                            shader = highlightShader,
                            isDark = isDark,
                            isRtl = isRtl,
                            maxIdx = maxIdx,
                            padPx = padPx,
                            tabWidthPx = tabWidthPx,
                            controller = controller,
                            panelOffsetProvider = panelOffsetPxProvider
                        )
                        .height(58.dp)
                        .fillMaxWidth()
                        .padding(5.dp)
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

            // LAYER 3: Floating iOS 26 Continuous-Capsule Water Droplet Lens
            // At rest (p = 0): zero muddy drop shadow, crisp theme-tinted capsule outline & clean silhouette.
            // In motion (p > 0): blooms into crystal-clear refracting water droplet with chromatic dispersion!
            Box(
                modifier = Modifier
                    .padding(horizontal = 5.dp)
                    .graphicsLayer {
                        val visualPos = if (isRtl) (maxIdx - controller.pos) else controller.pos
                        translationX = visualPos * tabWidthPx + panelOffsetPxProvider()
                    }
                    .drawBackdrop(
                        backdrop = combinedBackdrop,
                        shape = { ContinuousLiquidCapsule },
                        effects = {
                            val p = controller.press
                            lens(
                                refractionHeight = 14f.dp.toPx() * p,
                                refractionAmount = 22f.dp.toPx() * p,
                                depthEffect = true,
                                chromaticAberration = true
                            )
                        },
                        highlight = {
                            val p = controller.press
                            Highlight.Default.copy(
                                alpha = if (isDark) (0.28f + 0.72f * p) else (0.16f + 0.84f * p)
                            )
                        },
                        shadow = {
                            // Strictly 0 shadow at rest so NO fuzzy dark smudge spills below the active tab!
                            val p = controller.press
                            Shadow(
                                radius = 16.dp,
                                offset = DpOffset(0.dp, 4.dp),
                                color = Color.Black.copy(alpha = if (isDark) 0.42f else 0.16f),
                                alpha = p
                            )
                        },
                        innerShadow = {
                            val p = controller.press
                            InnerShadow(
                                radius = 9f.dp * p,
                                alpha = p * 0.88f
                            )
                        },
                        layerBlock = {
                            scaleX = controller.combinedScaleX
                            scaleY = controller.combinedScaleY
                        },
                        onDrawSurface = {
                            val p = controller.press
                            // Crisp subtle theme-coordinated tint at rest (never murky dark-grey over the icon)
                            drawRect(
                                color = palette.glassDropletTint,
                                alpha = (1f - p).coerceIn(0f, 1f)
                            )
                            drawRect(Color.Black.copy(alpha = 0.015f * p))
                        }
                    )
                    .border(
                        width = 0.75.dp,
                        color = palette.glassActiveBorder.copy(alpha = (1f - controller.press).coerceIn(0f, 1f) * 0.85f),
                        shape = ContinuousLiquidCapsule
                    )
                    .height(48.dp)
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
    val capsuleShape = ContinuousLiquidCapsule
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
                animationSpec = spring(dampingRatio = 0.72f, stiffness = 420f)
            )
        }
    }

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
                    .graphicsLayer {
                        val pos = animatedPos.value.coerceIn(0f, maxIdx)
                        val visualPos = if (isRtl) (maxIdx - pos) else pos
                        val speedStretch = (abs(animatedPos.velocity) * 0.028f).coerceIn(0f, 0.16f)
                        translationX = visualPos * slotWidthPx
                        scaleX = 1f + speedStretch
                        scaleY = 1f - speedStretch * 0.45f
                    }
                    .width(slotWidth)
                    .fillMaxHeight()
                    .clip(capsuleShape)
                    .background(pillBrush, capsuleShape)
                    .border(0.75.dp, palette.glassActiveBorder, capsuleShape)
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
                            .clip(capsuleShape)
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
