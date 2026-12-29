package com.liuxia.core.ui

import kotlin.math.abs
import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * Pure-Kotlin 5-channel spring physics engine modeling iOS 26 / Kyant0 Liquid Glass water-droplet motion:
 * - Position spring (`pos`): responsive water-drop glide on tap, silky inertial follow + edge rubber-band on drag.
 * - Press bloom (`press`): fast inflation into crystal-clear refracting droplet on tap, hold, drag, or pager swipe.
 * - Asymmetric underdamped jelly scale (`scaleX` zeta=0.56 vs `scaleY` zeta=0.68): organic surface-tension wobble.
 * - Underdamped fluid stretch (`stretch` zeta=0.42): elongates horizontally while moving & squashes vertically on landing.
 * - Magnetic dock sway (`panelDragPx`): subtle elastic panel follow during horizontal drag.
 *
 * Designed to be stepped inside a single frame-locked `withFrameNanos` loop (zero 240Hz coroutine starvation,
 * zero idle CPU once settled, 100% deterministic and JUnit-testable).
 */
internal class LiquidDockPhysicsEngine(
    initialIndex: Float,
    private val maxIndex: Float,
    // Authentic iOS 26 / Kyant0 LiquidBottomTabs ratio: 56dp droplet -> 78dp pressed (overflows 64dp dock by 7dp top & bottom!)
    private val pressedScale: Float = 78f / 56f
) {
    enum class Mode {
        IDLE,
        HOLDING,
        DRAGGING,
        TAP_GLIDE,
        PULSE,
        PAGER_SWIPE,
        SETTLING
    }

    var mode: Mode = Mode.IDLE
        private set

    var pos: Float = initialIndex.coerceIn(0f, maxIndex)
        private set
    var posVel: Float = 0f
        private set
    var posTarget: Float = pos
        private set

    var press: Float = 0f
        private set
    private var pressVel: Float = 0f
    private var pressTarget: Float = 0f

    var scaleX: Float = 1f
        private set
    private var scaleXVel: Float = 0f

    var scaleY: Float = 1f
        private set
    private var scaleYVel: Float = 0f

    /** Positive = stretched horizontally along motion; negative = vertical landing squash. */
    var stretch: Float = 0f
        private set
    private var stretchVel: Float = 0f

    var panelDragPx: Float = 0f
        private set
    private var panelDragVelPx: Float = 0f
    private var panelDragTargetPx: Float = 0f

    private var edgeOverscroll: Float = 0f
    private var minBloomRemainingSec: Float = 0f

    val isSimulationActive: Boolean
        get() = mode != Mode.IDLE

    /**
     * Immediate touch-down on the active tab: inflates the water droplet right away (no long-press delay).
     */
    fun beginActiveTabPress() {
        mode = Mode.HOLDING
        pressTarget = 1f
        minBloomRemainingSec = 0f
        edgeOverscroll = 0f
        // Gentle liquid pop impulse on finger touch
        scaleXVel += 0.9f
        scaleYVel += 1.2f
    }

    /**
     * Brief water-droplet bloom & elastic jiggle when tapping the already-selected tab.
     */
    fun pulseInPlace() {
        mode = Mode.PULSE
        posTarget = posTarget.coerceIn(0f, maxIndex)
        pressTarget = 1f
        minBloomRemainingSec = 0.115f
        edgeOverscroll = 0f
        scaleXVel += 1.35f
        scaleYVel += 1.75f
        stretchVel -= 0.75f
    }

    /**
     * Launches a full iOS-style liquid droplet glide to a new tab on tap or external navigation.
     * Owns its complete bloom -> stretch -> glide -> splash-settle lifecycle.
     */
    fun animateToTab(targetIndex: Float) {
        val clamped = targetIndex.coerceIn(0f, maxIndex)
        val dist = abs(clamped - pos)
        posTarget = clamped
        edgeOverscroll = 0f
        panelDragTargetPx = 0f

        if (dist < 0.02f) {
            pulseInPlace()
            return
        }

        mode = Mode.TAP_GLIDE
        pressTarget = 1f
        // Lush visible crystal lens bloom (~155ms..205ms) so droplet visibly swells past bar edges during glide
        minBloomRemainingSec = (0.155f + (dist - 1f).coerceAtLeast(0f) * 0.025f).coerceAtMost(0.205f)
        // Kickstart organic water elongation along travel launch
        stretchVel += (1.25f + (dist - 1f).coerceAtLeast(0f) * 0.35f).coerceAtMost(1.85f)
        scaleXVel += 1.05f
        scaleYVel += 0.85f
    }

    /**
     * Continuous finger drag input (supports dragging from active tab OR any inactive tab,
     * with soft rubber-band overscroll past bar edges).
     */
    fun updateDrag(rawUnclampedTabPos: Float, rawPanelOffsetPx: Float) {
        mode = Mode.DRAGGING
        pressTarget = 1f
        minBloomRemainingSec = 0f

        val (rubberPos, overscroll) = applyEdgeRubberBand(rawUnclampedTabPos)
        posTarget = rubberPos
        edgeOverscroll = overscroll
        panelDragTargetPx = rawPanelOffsetPx
    }

    /**
     * Ends active drag with fling-velocity projection so a quick flick smoothly carries the droplet
     * into the adjacent tab while preserving exact velocity and stretch (zero jump).
     */
    fun finishDrag(tabCount: Int, allowFlingProjection: Boolean = true): Int {
        val anchor = posTarget.coerceIn(0f, maxIndex)
        val projected = if (allowFlingProjection) {
            anchor + (posVel * 0.045f).coerceIn(-0.35f, 0.35f)
        } else {
            anchor
        }
        val targetIdx = projected.roundToInt().coerceIn(0, (tabCount - 1).coerceAtLeast(0))
        val targetF = targetIdx.toFloat()
        posTarget = targetF
        edgeOverscroll = 0f
        panelDragTargetPx = 0f

        if (abs(pos - targetF) > 0.14f) {
            mode = Mode.TAP_GLIDE
            pressTarget = 1f
            minBloomRemainingSec = 0.08f
        } else {
            enterSettlingWithSplash()
        }
        return targetIdx
    }

    /**
     * Aborted/cancelled drag or tap release on same tab.
     */
    fun releaseToTab(targetIndex: Float) {
        posTarget = targetIndex.coerceIn(0f, maxIndex)
        edgeOverscroll = 0f
        panelDragTargetPx = 0f
        if (abs(pos - posTarget) > 0.14f) {
            mode = Mode.TAP_GLIDE
            pressTarget = 1f
            minBloomRemainingSec = 0.07f
        } else {
            enterSettlingWithSplash()
        }
    }

    /**
     * Synchronizes with an external `selectedIndex` change (e.g. Back button, QR scan) WITHOUT
     * cancelling an in-flight tap/drag animation that is already heading to the same target!
     */
    fun syncExternalSelection(selectedIndex: Float) {
        val clamped = selectedIndex.coerceIn(0f, maxIndex)
        if (mode == Mode.DRAGGING || mode == Mode.HOLDING || mode == Mode.PAGER_SWIPE) return
        if (abs(posTarget - clamped) > 0.002f) {
            animateToTab(clamped)
        }
    }

    /**
     * Tracks HorizontalPager direct page-swipe 1:1 cleanly without popping/flashing the GPU water droplet
     * (real iOS 26 only inflates the overflowing magnifying droplet when touching/tapping the dock itself).
     */
    fun updatePagerSwipe(pagerPos: Float, pageOffsetFraction: Float, dtSec: Float = 1f / 60f) {
        val clamped = pagerPos.coerceIn(0f, maxIndex)
        posVel = 0f
        pos = clamped
        posTarget = clamped
        edgeOverscroll = 0f
        panelDragTargetPx = 0f
        pressTarget = 0f
        mode = Mode.PAGER_SWIPE
    }

    /**
     * Called when HorizontalPager finger swipe finishes; glides smoothly to settled page with zero flash/jump.
     */
    fun finishPagerSwipe(settledIndex: Float) {
        if (mode != Mode.PAGER_SWIPE) return
        val target = settledIndex.coerceIn(0f, maxIndex)
        posTarget = target
        pressTarget = 0f
        minBloomRemainingSec = 0f
        edgeOverscroll = 0f
        panelDragTargetPx = 0f
        if (abs(pos - target) < 0.004f && press < 0.004f && abs(scaleX - 1f) < 0.004f && abs(scaleY - 1f) < 0.004f) {
            pos = target
            posVel = 0f
            press = 0f
            pressVel = 0f
            scaleX = 1f
            scaleXVel = 0f
            scaleY = 1f
            scaleYVel = 0f
            stretch = 0f
            stretchVel = 0f
            panelDragPx = 0f
            panelDragVelPx = 0f
            mode = Mode.IDLE
        } else {
            mode = Mode.SETTLING
        }
    }

    /**
     * Advances all 5 coupled physical spring channels by `deltaSec` using stable sub-stepping
     * (max 8ms per substep). Returns `true` if simulation should continue running next frame.
     */
    fun step(deltaSec: Float): Boolean {
        if (mode == Mode.IDLE) return false
        val clampedDt = deltaSec.coerceIn(0.001f, 0.032f)
        val steps = if (clampedDt > 0.012f) 3 else if (clampedDt > 0.008f) 2 else 1
        val dt = clampedDt / steps

        repeat(steps) {
            stepOnce(dt)
        }
        return mode != Mode.IDLE
    }

    private fun stepOnce(dt: Float) {
        if (minBloomRemainingSec > 0f) {
            minBloomRemainingSec = (minBloomRemainingSec - dt).coerceAtLeast(0f)
        }

        // 1. Position spring
        when (mode) {
            Mode.DRAGGING -> {
                // Tight, immediate damped water-drop follow behind finger (stiffness=580, zeta=0.86)
                val (nextPos, nextVel) = stepSpring(pos, posVel, posTarget, stiffness = 580f, dampingRatio = 0.86f, dt = dt)
                pos = nextPos.coerceIn(-0.22f, maxIndex + 0.22f)
                posVel = nextVel
            }
            Mode.PAGER_SWIPE -> {
                // Position already driven by pager; gently decay velocity when finger pauses mid-swipe
                posVel *= (1f - 10f * dt).coerceAtLeast(0f)
            }
            else -> {
                // Snappy liquid glide / settle (stiffness=460, zeta=0.80)
                val (nextPos, nextVel) = stepSpring(pos, posVel, posTarget, stiffness = 460f, dampingRatio = 0.80f, dt = dt)
                pos = nextPos.coerceIn(-0.12f, maxIndex + 0.12f)
                posVel = nextVel
            }
        }

        // Lifecycle transitions for TAP_GLIDE and PULSE
        if (mode == Mode.TAP_GLIDE && minBloomRemainingSec <= 0f && abs(pos - posTarget) <= 0.16f) {
            enterSettlingWithSplash()
        } else if (mode == Mode.PULSE && minBloomRemainingSec <= 0f) {
            enterSettlingWithSplash()
        }

        // 2. Press / refraction bloom spring (fast pop-in, smooth release synced with scale settle)
        val pressStiffness = if (pressTarget > press) 980f else 340f
        val (nextPress, nextPressVel) = stepSpring(
            press,
            pressVel,
            pressTarget,
            stiffness = pressStiffness,
            dampingRatio = 0.94f,
            dt = dt
        )
        press = nextPress.coerceIn(0f, 1f)
        pressVel = nextPressVel

        // 3. Asymmetric underdamped X/Y jelly scale springs matching Kyant0 DampedDragAnimation (0.6/250 vs 0.7/250)
        val targetScale = 1f + (pressedScale - 1f) * pressTarget
        val (nextSx, nextSxVel) = stepSpring(scaleX, scaleXVel, targetScale, stiffness = 280f, dampingRatio = 0.58f, dt = dt)
        val (nextSy, nextSyVel) = stepSpring(scaleY, scaleYVel, targetScale, stiffness = 290f, dampingRatio = 0.68f, dt = dt)
        scaleX = nextSx.coerceIn(0.84f, 1.68f)
        scaleXVel = nextSxVel
        scaleY = nextSy.coerceIn(0.84f, 1.62f)
        scaleYVel = nextSyVel

        // 4. Velocity-driven water stretch + underdamped slosh spring (zeta=0.44)
        val speedStretch = (abs(posVel) * 0.052f).coerceIn(0f, 0.27f)
        val edgeStretch = (abs(edgeOverscroll) * 0.65f).coerceIn(0f, 0.14f)
        val targetStretch = if (mode == Mode.SETTLING) 0f else (speedStretch + edgeStretch).coerceAtMost(0.30f)
        val (nextStretch, nextStretchVel) = stepSpring(
            stretch,
            stretchVel,
            targetStretch,
            stiffness = 290f,
            dampingRatio = 0.44f,
            dt = dt
        )
        stretch = nextStretch.coerceIn(-0.15f, 0.34f)
        stretchVel = nextStretchVel

        // 5. Magnetic glass dock sway
        val panelStiffness = if (mode == Mode.DRAGGING) 520f else 300f
        val panelDamping = if (mode == Mode.DRAGGING) 0.92f else 0.72f
        val (nextPanel, nextPanelVel) = stepSpring(
            panelDragPx,
            panelDragVelPx,
            panelDragTargetPx,
            stiffness = panelStiffness,
            dampingRatio = panelDamping,
            dt = dt
        )
        panelDragPx = nextPanel
        panelDragVelPx = nextPanelVel

        // 6. Clean rest detection so idle frame loop exits completely (0% battery drain)
        if (mode == Mode.SETTLING && isSettled()) {
            pos = posTarget.coerceIn(0f, maxIndex)
            posVel = 0f
            press = 0f
            pressVel = 0f
            scaleX = 1f
            scaleXVel = 0f
            scaleY = 1f
            scaleYVel = 0f
            stretch = 0f
            stretchVel = 0f
            panelDragPx = 0f
            panelDragVelPx = 0f
            mode = Mode.IDLE
        }
    }

    private fun enterSettlingWithSplash() {
        val wasBloomed = press > 0.25f || abs(posVel) > 0.8f
        mode = Mode.SETTLING
        pressTarget = 0f
        minBloomRemainingSec = 0f
        edgeOverscroll = 0f
        panelDragTargetPx = 0f
        if (wasBloomed) {
            // Brief water-droplet horizontal compression + vertical bulge on arrival
            stretchVel = (stretchVel - 1.25f).coerceAtLeast(-2.6f)
        }
    }

    private fun applyEdgeRubberBand(rawPos: Float): Pair<Float, Float> {
        return when {
            rawPos < 0f -> {
                val over = -rawPos
                val resisted = -(over / (1f + over * 3.0f) * 0.22f)
                resisted to resisted
            }
            rawPos > maxIndex -> {
                val over = rawPos - maxIndex
                val resisted = over / (1f + over * 3.0f) * 0.22f
                (maxIndex + resisted) to resisted
            }
            else -> rawPos to 0f
        }
    }

    private fun isSettled(): Boolean {
        return abs(pos - posTarget) < 0.001f &&
            abs(posVel) < 0.008f &&
            press < 0.002f &&
            abs(pressVel) < 0.01f &&
            abs(scaleX - 1f) < 0.0015f &&
            abs(scaleXVel) < 0.01f &&
            abs(scaleY - 1f) < 0.0015f &&
            abs(scaleYVel) < 0.01f &&
            abs(stretch) < 0.002f &&
            abs(stretchVel) < 0.01f &&
            abs(panelDragPx) < 0.25f &&
            abs(panelDragVelPx) < 1.5f
    }

    /**
     * Computes final droplet scaleX / scaleY combining iOS 26 overflow bloom (78/56 = 1.393x) + fluid stretch.
     * Keeps vertical squash gentle (~20% of horizontal stretch, matching Kyant0's 0.25/0.75 ratio) so the
     * water droplet stays visibly overflowing above & below the 64dp navigation bar even during fast drags!
     */
    fun combinedScaleX(): Float = (scaleX * (1f + stretch)).coerceIn(0.84f, 1.98f)

    fun combinedScaleY(): Float = (scaleY * (1f - stretch * 0.20f)).coerceIn(0.82f, 1.66f)

    private fun stepSpring(
        value: Float,
        velocity: Float,
        target: Float,
        stiffness: Float,
        dampingRatio: Float,
        dt: Float
    ): Pair<Float, Float> {
        val damping = 2f * dampingRatio * sqrt(stiffness)
        val force = -stiffness * (value - target) - damping * velocity
        val nextVel = velocity + force * dt
        val nextVal = value + nextVel * dt
        return nextVal to nextVel
    }
}
