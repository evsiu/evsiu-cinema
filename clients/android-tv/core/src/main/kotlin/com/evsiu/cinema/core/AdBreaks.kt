package com.evsiu.cinema.core

import kotlin.math.floor
import kotlin.math.max

/** One of the owner's own ads (the web's `AdInfo`): an mp4 served by the BFF without a sign-in, like the `<video src>` the web player uses. */
data class AdSpec(val id: String, val name: String, val url: String)

/**
 * What the web app hands over for ads on a live channel (`spec.ads`, only sent to apps that advertise `ads:1`): the ad list and [overLive]
 * (the playlist is requested with `ads=1`, so the relay tags the channel's stitched-in ads). The ONLY ads on a live channel are the covers
 * of the channel's own breaks: none on tune-in, none by the clock. An older web app also sent `pre` (ads before the channel) and `everyMin`
 * (a break by the clock); they are ignored now, and a newer web app sends neither, which an older native app reads as 0 / 0 (it still runs
 * the covers on `overLive`), so the two generations work with each other and no feature flag was needed.
 */
data class AdsSpec(val list: List<AdSpec>, val overLive: Boolean) {
    /** is there anything to run? */
    val any: Boolean get() = list.isNotEmpty() && overLive

    companion object {
        fun parse(o: Map<String, Any?>?): AdsSpec? {
            o ?: return null
            val list = o["list"].list().mapNotNull { a ->
                val m = a.obj() ?: return@mapNotNull null
                val id = m.str("id") ?: return@mapNotNull null
                val url = m.str("url")?.takeIf { it.startsWith("http://") || it.startsWith("https://") } ?: return@mapNotNull null
                AdSpec(id, m.str("name") ?: "", url)
            }
            return AdsSpec(list = list, overLive = o.bool("overLive") ?: false)
        }
    }
}

/** `m:ss` (web `adClock`) */
fun adClock(sec: Double): String {
    val s = max(0.0, sec)
    val m = floor(s / 60.0).toInt()
    val r = floor(s % 60.0).toInt()
    return "$m:${r.toString().padStart(2, '0')}"
}

/** `n` ads in random order, never the same one twice in a row (also across calls, through [last]); web `pickAds` */
object AdPick {
    fun pick(list: List<AdSpec>, n: Int, last: String?, rnd: () -> Double): List<AdSpec> {
        val out = ArrayList<AdSpec>()
        var prev = last
        var i = 0
        while (i < n && list.isNotEmpty()) {
            val p = prev
            val pool = if (list.size > 1) list.filter { it.id != p } else list
            val at = floor(rnd() * pool.size).toInt().coerceIn(0, pool.size - 1)
            val a = pool[at]
            out.add(a)
            prev = a.id
            i++
        }
        return out
    }
}

/** What a live break does not forget across breaks: the last ad that played, so the next break never opens with it (a folder with one ad repeats it) */
class AdMemory {
    var lastShown: String? = null
}

/** What the planner wants done on this tick */
enum class AdDecision { NONE, START_TAG, STOP_TAG }

/**
 * When a break starts and ends on a live channel (web Player.tsx: the 50 ms poll of the playhead against the playlist's spans). A break the
 * channel marks itself (the playhead is inside a tagged span) is covered for exactly as long as the span lasts. Nothing else starts one.
 */
class LiveAdPlanner(private val overLive: Boolean) {
    fun tick(inBreak: Boolean, span: AdSpan?): AdDecision {
        val inAd = overLive && span != null
        if (inBreak) return if (!inAd) AdDecision.STOP_TAG else AdDecision.NONE
        if (inAd) return AdDecision.START_TAG
        return AdDecision.NONE
    }
}

/**
 * One break of the owner's ads (web `AdBreak.tsx`, live kind): ads back to back, each a random pick that is never the one before it (nor the
 * last of the previous break, through [lastShown]), until the caller stops it because the channel's own break ended. The next ad is chosen
 * ahead, so it can be told what is coming. Pure state: the activity plays [current] and feeds time, end and failure back in.
 */
class AdRun(private val list: List<AdSpec>, lastShown: String?, private val rnd: () -> Double = { Math.random() }) {
    enum class Step { PLAY, DONE }

    private val queue = ArrayList<AdSpec>(AdPick.pick(list, 2, lastShown, rnd))
    private var errors = 0

    var index = 0
        private set
    var playedMs = 0L
        private set
    var leftMs = 0L
        private set
    var finished = false
        private set

    val current: AdSpec? get() = queue.getOrNull(index)

    /** the ad that follows the current one (already chosen) */
    val upcoming: AdSpec? get() = queue.getOrNull(index + 1)

    /** the ad's position and length (ms; the length is 0 / negative while unknown) */
    fun onTime(positionMs: Long, durationMs: Long) {
        if (positionMs > 0) errors = 0
        playedMs = max(0L, positionMs)
        leftMs = if (durationMs > 0) max(0L, durationMs - positionMs) else 0L
    }

    fun fraction(durationMs: Long): Double = if (durationMs > 0) (playedMs.toDouble() / durationMs).coerceIn(0.0, 1.0) else 0.0

    /** this ad ended: the next one (a break never ends by itself: it ends when the channel's own break does) */
    fun next(): Step {
        if (list.isEmpty()) {
            finished = true
            return Step.DONE
        }
        queue.addAll(AdPick.pick(list, 1, queue.lastOrNull()?.id, rnd))
        index++
        playedMs = 0L
        leftMs = 0L
        if (current == null) {
            finished = true
            return Step.DONE
        }
        return Step.PLAY
    }

    /** this ad cannot play (codec, 404): the next one, but after three failures in a row the break gives up (web: a failing file must not spin forever) */
    fun failed(): Step {
        errors++
        if (errors >= MAX_ERRORS) {
            finished = true
            return Step.DONE
        }
        return next()
    }

    /** the folder is empty: nothing to play at all */
    fun empty(): Boolean = current == null

    /** `Ad · 0:06` */
    fun counter(): String = "Ad · " + adClock(leftMs / 1000.0)

    /** the line at the bottom: what comes after the ad; [untilLeftMs] = how long the channel says its break still lasts, when it said */
    fun footer(untilLeftMs: Long?): String =
        if (untilLeftMs != null) "Back to live in ${adClock(max(0L, untilLeftMs) / 1000.0)}" else "Back to live when the break ends"

    companion object {
        const val MAX_ERRORS = 3
    }
}
