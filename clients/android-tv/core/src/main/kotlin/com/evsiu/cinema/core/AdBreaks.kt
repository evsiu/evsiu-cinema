package com.evsiu.cinema.core

import kotlin.math.floor
import kotlin.math.max

/** One of the owner's own ads (the web's `AdInfo`): an mp4 served by the BFF without a sign-in, like the `<video src>` the web player uses. */
data class AdSpec(val id: String, val name: String, val url: String)

/**
 * What the web app hands over for ads on a live channel (`spec.ads`, only sent to apps that advertise `ads:1`): the ad list and the three
 * triggers of Settings -> ads: [overLive] = cover the channel's own breaks (the playlist is requested with `ads=1`, so the relay tags
 * them), [pre] = ads before the channel, [everyMin] = a break by the clock on channels that mark none (0 = never).
 */
data class AdsSpec(val list: List<AdSpec>, val overLive: Boolean, val pre: Int, val everyMin: Int) {
    /** is there anything to run? */
    val any: Boolean get() = list.isNotEmpty() && (overLive || pre >= 1 || everyMin > 0)

    companion object {
        fun parse(o: Map<String, Any?>?): AdsSpec? {
            o ?: return null
            val list = o["list"].list().mapNotNull { a ->
                val m = a.obj() ?: return@mapNotNull null
                val id = m.str("id") ?: return@mapNotNull null
                val url = m.str("url")?.takeIf { it.startsWith("http://") || it.startsWith("https://") } ?: return@mapNotNull null
                AdSpec(id, m.str("name") ?: "", url)
            }
            return AdsSpec(
                list = list,
                overLive = o.bool("overLive") ?: false,
                pre = (o.num("pre") ?: 0.0).toInt().coerceIn(0, 5),
                everyMin = (o.num("everyMin") ?: 0.0).toInt().coerceIn(0, 24 * 60),
            )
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

/** web `liveBreakDue`: a break by the clock, on the first quarter-hour mark once [everyMin] (less 5 minutes) has passed since [sinceMs] */
object LiveBreakClock {
    fun due(nowMs: Long, sinceMs: Long, everyMin: Int, windowSec: Int = 25): Boolean {
        if (everyMin <= 0 || nowMs - sinceMs < max(60_000L, everyMin * 60_000L - 5 * 60_000L)) return false
        val q = 15 * 60_000L
        val mark = (nowMs / q) * q
        if (nowMs - mark > windowSec * 1000L) return false
        return mark - sinceMs >= everyMin * 60_000L - q / 2
    }
}

/** What a live break does not forget across sessions of the same channel (web `AdMemory`, plus the last ad shown): one pre-roll per channel visit */
class AdMemory {
    private var item = ""
    private var pre = false

    /** the last ad that played, so the next break never starts with the same one */
    var lastShown: String? = null

    /** true the first time it is asked for this item; false for every later session of the same item (a recovery's fresh session) */
    fun claimPreRoll(itemId: String): Boolean {
        if (itemId != item) {
            item = itemId
            pre = false
        }
        if (pre) return false
        pre = true
        return true
    }
}

/** What the planner wants done on this tick */
enum class AdDecision { NONE, START_TAG, START_CLOCK, STOP_TAG }

/**
 * When a break starts and ends on a live channel (web Player.tsx: the `onCue` handler and the 250 ms interval). A break the channel marks
 * itself (the playhead is inside a tagged span) is covered for as long as the span lasts; a channel that marks none gets one by the clock.
 * A channel that marked a break in the last 40 minutes is never also given a clock break.
 */
class LiveAdPlanner(private val overLive: Boolean, private val everyMin: Int, startWallMs: Long) {
    private var cueSeenAt = 0L
    private var lastBreakAt = startWallMs

    fun tick(wallMs: Long, inBreak: Boolean, tagBreak: Boolean, span: AdSpan?, playing: Boolean): AdDecision {
        val inAd = overLive && span != null
        if (inAd) cueSeenAt = wallMs
        if (inBreak) return if (tagBreak && !inAd) AdDecision.STOP_TAG else AdDecision.NONE
        if (inAd) return AdDecision.START_TAG
        if (everyMin <= 0 || !playing) return AdDecision.NONE
        if (cueSeenAt != 0L && wallMs - cueSeenAt < CUE_QUIET_MS) return AdDecision.NONE
        if (LiveBreakClock.due(wallMs, lastBreakAt, everyMin)) {
            lastBreakAt = wallMs
            return AdDecision.START_CLOCK
        }
        return AdDecision.NONE
    }

    private companion object {
        const val CUE_QUIET_MS = 40 * 60_000L
    }
}

/**
 * One break of the owner's ads (web `AdBreak.tsx`): [count] ads one after the other, 0 = keep going until the caller stops it (a channel's own
 * break: the ads stand in for it until it ends). Pure state: the activity plays [current] and feeds time, end and failure back in.
 */
class AdRun(val kind: Kind, val count: Int, private val list: List<AdSpec>, lastShown: String?, private val rnd: () -> Double = { Math.random() }) {
    enum class Kind { PRE, LIVE }
    enum class Step { PLAY, DONE }

    private val queue = ArrayList<AdSpec>(AdPick.pick(list, if (count == 0) 1 else count, lastShown, rnd))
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

    /** only a break before the channel can be skipped (a channel's own break is not: the picture it covers is still running) */
    val skippable: Boolean get() = kind == Kind.PRE

    fun canSkip(): Boolean = skippable && playedMs >= SKIP_AFTER_MS

    /** the ad's position and length (ms; the length is 0 / negative while unknown) */
    fun onTime(positionMs: Long, durationMs: Long) {
        if (positionMs > 0) errors = 0
        playedMs = max(0L, positionMs)
        leftMs = if (durationMs > 0) max(0L, durationMs - positionMs) else 0L
    }

    fun fraction(durationMs: Long): Double = if (durationMs > 0) (playedMs.toDouble() / durationMs).coerceIn(0.0, 1.0) else 0.0

    /** this ad ended (or was skipped): the next one, or the end of the break */
    fun next(): Step {
        if (count == 0) {
            queue.addAll(AdPick.pick(list, 1, queue.lastOrNull()?.id, rnd))
        } else if (index + 1 >= queue.size) {
            finished = true
            return Step.DONE
        }
        index++
        playedMs = 0L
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

    /** the first ad is empty: nothing to play at all */
    fun empty(): Boolean = current == null

    /** `Ad 1 of 1 · 0:06` (a channel's own break has no count: `Ad · 0:06`) */
    fun counter(): String = "Ad" + (if (count > 0) " ${index + 1} of $count" else "") + " · " + adClock(leftMs / 1000.0)

    /** the line at the bottom: what comes after the ad; [untilLeftMs] = how long the channel says its break still lasts, when it said */
    fun footer(untilLeftMs: Long?): String = when (kind) {
        Kind.PRE -> "Your show starts right after"
        Kind.LIVE -> if (untilLeftMs != null) "Back to live in ${adClock(max(0L, untilLeftMs) / 1000.0)}" else "Back to live when the break ends"
    }

    companion object {
        const val SKIP_AFTER_MS = 5000L
        const val MAX_ERRORS = 3
    }
}
