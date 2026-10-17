package com.evsiu.cinema.core

import kotlin.math.abs
import kotlin.math.roundToInt

/** A Display.Mode reduced to plain values. */
data class DisplayMode(val id: Int, val width: Int, val height: Int, val refreshHz: Float)

/**
 * Automatic frame-rate matching: pick the display mode whose refresh rate shows the content's frames evenly.
 *
 * Rules (the same ones Kodi's "Adjust display refresh rate" and the Shield's "Match content frame rate" follow):
 * - keep the current resolution (switching resolution costs a longer HDMI resync and the UI is drawn for it);
 * - an exact rate wins (23.976 for 23.976 — 24.000 for 23.976 judders once every ~42 s);
 * - else the smallest integer multiple (23.976 → 47.952 → 119.88; 25 → 50; 29.97 → 59.94);
 * - NTSC (×1000/1001) and integer rates are different rates;
 * - nothing fits → null (stay on the current mode).
 */
object FrameRateMatcher {
    private const val TOLERANCE = 0.012f

    fun sameRate(a: Float, b: Float): Boolean = abs(a - b) <= TOLERANCE * maxOf(1f, b / 24f)

    /** multiple of `fps` that `refresh` is, or 0 when it is not a whole multiple */
    fun multiple(refresh: Float, fps: Float): Int {
        if (fps <= 0f) return 0
        val k = (refresh / fps).roundToInt()
        if (k < 1) return 0
        return if (sameRate(refresh, fps * k)) k else 0
    }

    fun pick(modes: List<DisplayMode>, current: DisplayMode, contentFps: Float): DisplayMode? {
        if (contentFps <= 0f || contentFps > 120f) return null
        val sameSize = modes.filter { it.width == current.width && it.height == current.height }
        val best = sameSize
            .map { it to multiple(it.refreshHz, contentFps) }
            .filter { it.second > 0 }
            .minWithOrNull(compareBy<Pair<DisplayMode, Int>> { it.second }.thenBy { abs(it.first.refreshHz - contentFps * it.second) })
            ?.first
        if (best == null || best.id == current.id) return null
        // the current mode already shows every frame evenly (e.g. 30 fps at 60 Hz): an HDMI resync buys nothing
        if (multiple(current.refreshHz, contentFps) > 0) return null
        return best
    }

    /** Media's nominal frame rate from a measured/declared float (e.g. 23.976023 → 23.976). */
    fun nominal(fps: Float): Float {
        val known = floatArrayOf(23.976f, 24f, 25f, 29.97f, 30f, 47.952f, 48f, 50f, 59.94f, 60f, 119.88f, 120f)
        return known.minByOrNull { abs(it - fps) }?.takeIf { abs(it - fps) < 0.05f } ?: fps
    }
}
