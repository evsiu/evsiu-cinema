package com.evsiu.cinema.core

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Ads in films and episodes (port of `shared/ad-breaks.ts`): ONE ad before the picture (Settings "Ad before a film or episode") and one at
 * planned seams every N minutes (Settings "Ad breaks in films and episodes"). Each is a random pick from the ads folder that is never the one
 * before it, can be skipped after 5 s, and stops the picture until it ends (a live channel's covers do neither). Pure; the activity pauses,
 * plays and resumes.
 */
object VodAds {
    private const val FIRST_MIN_SEC = 300.0 // nothing in the first 5 minutes
    private const val LAST_MIN_SEC = 300.0 // nor in the last 5

    /** how long before a mid-roll point its ad is chosen and loaded, so it starts the moment the picture reaches the seam */
    const val PREFETCH_LEAD_SEC = 25

    /**
     * Where a show or film can take an ad break: roughly every [everyMin] minutes of the picture, nudged onto a natural seam (a chapter start,
     * the start of a commercial marker) and never into an intro / recap / outro / preview, the first minutes, or the last minutes (credits).
     * Points are whole seconds.
     */
    fun planBreaks(durationSec: Double, everyMin: Int, chapters: List<ChapterSpec>, segments: List<SegmentSpec>): List<Int> {
        val every = everyMin * 60.0
        if (!(every > 0.0) || !(durationSec > FIRST_MIN_SEC + LAST_MIN_SEC)) return emptyList()
        val credits = segments.filter { it.type == "Outro" }.map { it.startSec }
        val end = min(durationSec - LAST_MIN_SEC, if (credits.isEmpty()) Double.POSITIVE_INFINITY else credits.min() - 30.0)
        val blocked = segments.filter { it.type == "Intro" || it.type == "Recap" || it.type == "Outro" || it.type == "Preview" }
        fun inBlocked(t: Double): Boolean = blocked.any { t >= it.startSec - 2 && t <= it.endSec + 2 }
        val seams = (chapters.map { it.startSec } + segments.filter { it.type == "Commercial" }.map { it.startSec })
            .filter { it >= FIRST_MIN_SEC && it <= end && !inBlocked(it) }.sorted()
        val reach = min(240.0, every / 3)
        val out = ArrayList<Int>()
        var k = 1
        while (k * every <= end) {
            val target = k * every
            k++
            if (target < FIRST_MIN_SEC) continue
            var best: Double? = null
            for (s in seams) {
                val b = best
                if (abs(s - target) <= reach && (b == null || abs(s - target) < abs(b - target))) best = s
            }
            var p = best ?: target
            var guard = 0
            while (guard < blocked.size + 1 && inBlocked(p)) {
                val at = p
                p = blocked.first { at >= it.startSec - 2 && at <= it.endSec + 2 }.endSec + 3
                guard++
            }
            if (p > end || inBlocked(p)) continue
            if (out.isNotEmpty() && p - out[out.size - 1] < every * 0.6) continue
            out.add(p.roundToInt())
        }
        return out
    }

    /**
     * "Automatic" spacing from the running time: broadcast and streaming TV cut a half-hour show into acts of about 7-9 minutes, an hour-long
     * drama into acts of 10-14, a film (if at all) about every 25 minutes at a scene seam.
     */
    fun suggestEveryMin(durationSec: Double): Int {
        val m = durationSec / 60.0
        return if (m < 35) 8 else if (m < 75) 12 else 25
    }

    /** the spacing in minutes for the setting [everyMin] (-1 = automatic) of a title [durationSec] long; 0 = never */
    fun everyMinutes(everyMin: Int, durationSec: Double): Int = if (everyMin < 0) suggestEveryMin(durationSec) else everyMin
}

/**
 * The mid-roll clock of one play: break detection from two consecutive polls of the playhead (web `breakTick`).
 *  - A point the picture PLAYED THROUGH (prev < p <= now, the playhead moved no faster than real time plus a little) is due, however late the
 *    poll was (a stalled main thread on a TV used to push the playhead past a fixed window and drop the break).
 *  - A point the playhead JUMPED over (a seek, a chapter skip, a resume at a saved position, a new session) counts as taken: nothing is shown
 *    for a position you skipped to.
 *  - Points already behind `prev` and not taken (first tick of a session) count as passed.
 * [taken] is the play's memory ([AdMemory.takenFor]), so a new session of the same item does not take a point twice.
 */
class VodBreaks(val plan: List<Int>, private val taken: MutableSet<Int>) {
    /** one poll: [prevSec] -> [nowSec], [wallSec] of real time apart at playback [rate]. Returns the point that is due now (and marks it taken), if any. */
    fun tick(prevSec: Double, nowSec: Double, wallSec: Double, rate: Double = 1.0): Int? {
        val advanced = nowSec - prevSec
        val jumped = advanced < -0.5 || advanced > max(0.0, wallSec) * max(1.0, rate) * 1.5 + 2.0
        val open = plan.filter { it !in taken }
        if (jumped) {
            for (p in open) if (p <= nowSec) taken.add(p)
            return null
        }
        val due = open.firstOrNull { it > prevSec && it <= nowSec }
        for (p in open) if (p <= prevSec || (due != null && p <= nowSec && p != due)) taken.add(p)
        if (due != null) taken.add(due)
        return due
    }

    /** the next point not yet taken that lies ahead of [nowSec] by at most [leadSec]: its ad is chosen and loaded now */
    fun prefetchPoint(nowSec: Double, leadSec: Int = VodAds.PREFETCH_LEAD_SEC): Int? =
        plan.firstOrNull { it !in taken && it > nowSec && it - nowSec <= leadSec }
}
