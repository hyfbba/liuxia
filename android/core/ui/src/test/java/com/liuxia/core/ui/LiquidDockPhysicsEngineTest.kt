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
}
