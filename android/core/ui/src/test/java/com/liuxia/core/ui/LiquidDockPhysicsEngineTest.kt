package com.liuxia.core.ui

import com.kyant.shapes.Capsule
import com.kyant.shapes.RoundedCornerStyle
import com.kyant.shapes.RoundedRectangle
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LiquidDockPhysicsEngineTest {

    @Test
    fun tapToAdjacentTabBloomsIntoDropletStretchesAndDoesNotCancelOnExternalSync() {
        val engine = LiquidDockPhysicsEngine(initialIndex = 0f, maxIndex = 3f)
        engine.animateToTab(1f)
        // Simulate Compose recomposition firing LaunchedEffect(selectedIndex=1) on frame 1!
        engine.syncExternalSelection(1f)

        var maxPress = 0f
        var maxStretch = 0f
        var minStretchAfterPeak = 0f
        var sawPeak = false

        // Simulate 1.2s at 60fps
        repeat(72) {
            engine.step(1f / 60f)
            if (engine.press > maxPress) maxPress = engine.press
            if (engine.stretch > maxStretch) {
                maxStretch = engine.stretch
                if (maxStretch > 0.08f) sawPeak = true
            }
            if (sawPeak && engine.stretch < minStretchAfterPeak) {
                minStretchAfterPeak = engine.stretch
            }
        }

        assertTrue("Tap must bloom into visible crystal water droplet (maxPress=$maxPress)", maxPress > 0.80f)
        assertTrue("Tap glide must visibly stretch horizontally like water (maxStretch=$maxStretch)", maxStretch > 0.12f)
        assertTrue("Droplet landing should produce organic liquid squash (minStretch=$minStretchAfterPeak)", minStretchAfterPeak < -0.01f)
        assertEquals(1f, engine.pos, 0.005f)
        assertEquals(0f, engine.press, 0.005f)
        assertEquals(1f, engine.scaleX, 0.01f)
        assertEquals(1f, engine.scaleY, 0.01f)
        assertFalse("Engine must settle cleanly to IDLE", engine.isSimulationActive)
    }

    @Test
    fun tapOnAlreadySelectedTabProducesSubtleWaterPulseAndSettles() {
        val engine = LiquidDockPhysicsEngine(initialIndex = 2f, maxIndex = 3f)
        engine.pulseInPlace()

        var maxPress = 0f
        var maxScale = 1f
        repeat(70) {
            engine.step(1f / 60f)
            if (engine.press > maxPress) maxPress = engine.press
            if (engine.scaleX > maxScale) maxScale = engine.scaleX
        }

        assertTrue("Same-tab tap should pulse droplet bloom (maxPress=$maxPress)", maxPress > 0.60f)
        assertTrue("Same-tab tap should bounce droplet scale (maxScale=$maxScale)", maxScale > 1.15f)
        assertFalse("Pulse must settle cleanly to IDLE", engine.isSimulationActive)
    }

    @Test
    fun continuousDragFollowsWithWaterInertiaStretchesAndSupportsFling() {
        val engine = LiquidDockPhysicsEngine(initialIndex = 0f, maxIndex = 3f)
        var maxStretch = 0f

        // Smooth drag from tab 0 to tab 1.4 over 12 frames (200ms)
        for (i in 1..12) {
            val finger = 1.4f * (i / 12f)
            engine.updateDrag(finger, finger * 120f)
            engine.step(1f / 60f)
            if (engine.stretch > maxStretch) maxStretch = engine.stretch
        }

        assertTrue("Drag must stretch droplet like flowing water (maxStretch=$maxStretch)", maxStretch > 0.14f)
        assertTrue("Drag must keep droplet inflated", engine.press > 0.85f)
        // Flick velocity should project past 1.4 onto tab 2!
        val landed = engine.finishDrag(tabCount = 4, allowFlingProjection = true)
        assertEquals("Fast rightward flick from 1.4 should project to tab 2", 2, landed)

        repeat(90) { engine.step(1f / 60f) }
        assertEquals(2f, engine.pos, 0.005f)
        assertFalse("Post-drag settle must reach IDLE", engine.isSimulationActive)
    }

    @Test
    fun edgeOverscrollAppliesSoftRubberBandWithoutNaN() {
        val engine = LiquidDockPhysicsEngine(initialIndex = 3f, maxIndex = 3f)
        repeat(20) {
            engine.updateDrag(4.5f, 300f)
            engine.step(1f / 60f)
        }
        assertTrue("Overscroll must stay gently bounded", engine.pos > 3f && engine.pos < 3.25f)
        assertFalse(engine.pos.isNaN())
        assertFalse(engine.stretch.isNaN())

        val landed = engine.finishDrag(tabCount = 4)
        assertEquals(3, landed)
        repeat(90) { engine.step(1f / 60f) }
        assertEquals(3f, engine.pos, 0.005f)
    }

    @Test
    fun liquidGlassDockAndCardDefaultsUseAppleG2ContinuousCurvature() {
        assertEquals(RoundedCornerStyle.Continuous, ContinuousLiquidCapsule.style)
        val cardShape = LiuxiaCardDefaults.CardShape as RoundedRectangle
        val innerShape = LiuxiaCardDefaults.InnerTileShape as RoundedRectangle
        val pillShape = LiuxiaCardDefaults.PillShape as Capsule
        assertEquals(RoundedCornerStyle.Continuous, cardShape.style)
        assertEquals(RoundedCornerStyle.Continuous, innerShape.style)
        assertEquals(RoundedCornerStyle.Continuous, pillShape.style)
    }

    @Test
    fun rapidConsecutiveTapsWhileGlidingNeverJumpOrStallAndSettleFast() {
        val engine = LiquidDockPhysicsEngine(initialIndex = 0f, maxIndex = 3f)
        engine.animateToTab(3f)
        // Step 8 frames (~133ms) mid-flight, then immediately redirect to tab 1
        repeat(8) { engine.step(1f / 60f) }
        val posBeforeRedirect = engine.pos
        assertTrue("Droplet must already be moving smoothly right", posBeforeRedirect > 0.5f && posBeforeRedirect < 3f)

        engine.animateToTab(1f)
        // Must settle crisply within 55 frames (~0.92s) with zero NaN or runaway overshoot
        repeat(55) { engine.step(1f / 60f) }
        assertFalse(engine.pos.isNaN())
        assertEquals(1f, engine.pos, 0.005f)
        assertEquals(0f, engine.press, 0.005f)
        assertFalse("Rapid redirect must settle cleanly to IDLE", engine.isSimulationActive)
    }

    @Test
    fun pressAndDragOverflowDockHeightLikeIos26LiquidGlass() {
        val engine = LiquidDockPhysicsEngine(initialIndex = 0f, maxIndex = 3f)
        engine.beginActiveTabPress()
        repeat(24) { engine.step(1f / 60f) }

        // 56dp droplet * 1.393 = 78dp > 64dp dock -> visibly overflows 7dp above & below bar!
        assertTrue("Holding must swell droplet to iOS 26 ~78/56 overflow scale (scaleY=${engine.combinedScaleY()})", engine.combinedScaleY() >= 1.35f)
        assertTrue("Holding must also swell droplet width past tab slot (scaleX=${engine.combinedScaleX()})", engine.combinedScaleX() >= 1.35f)

        // Even while dragging fast across tabs, vertical scale must stay well above 64/56=1.143 so droplet visibly overflows!
        for (i in 1..10) {
            engine.updateDrag(i * 0.22f, i * 24f)
            engine.step(1f / 60f)
        }
        assertTrue("Fast horizontal drag must keep droplet overflowing the 64dp bar (scaleY=${engine.combinedScaleY()})", engine.combinedScaleY() >= 1.24f)
    }

    @Test
    fun pagerSwipeFollowsSilky1To1WithZeroDropletFlashAndZeroJumpOnSettle() {
        val engine = LiquidDockPhysicsEngine(initialIndex = 0f, maxIndex = 3f)
        // Simulate smooth swipe across page 0 -> page 1 (Compose offset flips +0.5 -> -0.5 at midpoint)
        val steps = listOf(
            0.05f to 0.05f, 0.20f to 0.20f, 0.45f to 0.45f,
            0.55f to -0.45f, 0.80f to -0.20f, 0.99f to -0.01f, 1.0f to 0.0f
        )
        for ((pos, off) in steps) {
            engine.updatePagerSwipe(pos, off, 1f / 60f)
            engine.step(1f / 60f)
            assertEquals("Pager swipe must NOT inflate/flash GPU droplet", 0f, engine.press, 0.001f)
            assertEquals("Pager swipe must track 1:1 with zero lag", pos, engine.pos, 0.001f)
        }
        engine.finishPagerSwipe(1f)
        // External sync with selectedIndex=1 immediately after settle must NOT re-bloom or jump!
        engine.syncExternalSelection(1f)
        assertEquals(1f, engine.pos, 0.001f)
        assertEquals(0f, engine.press, 0.001f)
        assertFalse("Settled pager swipe must stay IDLE with zero double-jump", engine.isSimulationActive)
    }
}
