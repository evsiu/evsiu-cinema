package com.evsiu.cinema.core

import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * One of the owner's own ads (the web's `AdInfo`): an mp4 served by the BFF without a sign-in, like the `<video src>` the web player uses.
 * [durSec] = its length when the server knows it (0 = unknown): a live break with a known length only plays ads that fit ([AdPick.fit]).
 */
data class AdSpec(val id: String, val name: String, val url: String, val durSec: Double = 0.0)

/**
 * What the web app hands over for ads (`spec.ads`, only sent to apps that advertise `ads:1`).
 *
 * LIVE: [overLive]: the playlist is requested with `ads=1`, so the relay tags the channel's stitched-in ads. The ONLY ads on a live channel are
 * the covers of the channel's own breaks: none on tune-in, none by the clock.
 *
 * FILMS AND EPISODES (only from a web that sees `adsvod:1`): [pre] = 1 plays one ad before the picture (Settings "Ad before a film or
 * episode"), [everyMin] = minutes between mid-roll ads (Settings "Ad breaks in films and episodes": 0 never, -1 automatic by running time,
 * else 10 / 20 / 30 / 45). An older web sends neither (read as 0 / 0) and an older app ignores them, so no VOD ad runs on either mismatch.
 */
data class AdsSpec(val list: List<AdSpec>, val overLive: Boolean, val pre: Int = 0, val everyMin: Int = 0, val perBreak: Int = 1) {
    /** is there anything to run on a live channel? */
    val any: Boolean get() = list.isNotEmpty() && overLive

    /** is there anything to run on a film or an episode? */
    val anyVod: Boolean get() = list.isNotEmpty() && (pre > 0 || everyMin != 0)

    companion object {
        fun parse(o: Map<String, Any?>?): AdsSpec? {
            o ?: return null
            val list = o["list"].list().mapNotNull { a ->
                val m = a.obj() ?: return@mapNotNull null
                val id = m.str("id") ?: return@mapNotNull null
                val url = m.str("url")?.takeIf { it.startsWith("http://") || it.startsWith("https://") } ?: return@mapNotNull null
                AdSpec(id, m.str("name") ?: "", url, (m.num("durSec") ?: 0.0).coerceIn(0.0, 3600.0))
            }
            return AdsSpec(
                list = list, overLive = o.bool("overLive") ?: false,
                pre = (o.num("pre")?.toInt() ?: 0).coerceIn(0, 1), everyMin = (o.num("everyMin")?.toInt() ?: 0).coerceIn(-1, 600),
                // Settings "Ads per break" (1-3); an older web sends none: one ad a break, as before
                perBreak = (o.num("perBreak")?.toInt() ?: 1).coerceIn(1, 3),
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

    /** how far past the time left an ad may run and still count as fitting (web FIT_SLACK_SEC) */
    const val FIT_SLACK_SEC = 0.3

    /**
     * The next ad of a live break whose time left is known (web `pickFit`): only an ad that FITS in [leftSec], so the channel's return never cuts
     * one off; among those, one that lets the rest of the break be filled best (smallest end gap the folder allows), at random among equals.
     * null = no ad fits (the break holds the last frame until the channel is back). Time left unknown, or no ad lengths known: any ad.
     */
    fun fit(list: List<AdSpec>, leftSec: Double?, last: String?, rnd: () -> Double): AdSpec? {
        if (leftSec == null || leftSec.isNaN() || leftSec.isInfinite()) return pick(list, 1, last, rnd).firstOrNull()
        val known = list.filter { it.durSec > 0.0 }
        if (known.isEmpty()) return pick(list, 1, last, rnd).firstOrNull()
        val fits = known.filter { it.durSec <= leftSec + FIT_SLACK_SEC }
        if (fits.isEmpty()) return null
        val gap = BestGap(known.map { (it.durSec * 10).roundToInt() }.distinct(), (FIT_SLACK_SEC * 10).roundToInt())
        val score = fits.associate { it.id to gap.of(((leftSec - it.durSec) * 10).roundToInt()) }
        val best = score.values.minOrNull() ?: return null
        return pick(fits.filter { score.getValue(it.id) <= best + 5 }, 1, last, rnd).firstOrNull()
    }

    /** the smallest gap (tenths of a second) a stretch of `t` tenths can be left with, filled with ads of these lengths (tenths) */
    private class BestGap(private val lens: List<Int>, private val slack: Int) {
        private val memo = HashMap<Int, Int>()
        fun of(t: Int): Int {
            if (t <= 0) return 0
            memo[t]?.let { return it }
            var g = t
            for (d in lens) {
                if (d > 0 && d <= t + slack) {
                    g = min(g, of(t - d))
                    if (g == 0) break
                }
            }
            memo[t] = g
            return g
        }
    }
}

/**
 * What your ads do not forget across breaks and across the sessions of one play (web `AdMemory` and the module-level `lastShown` /
 * `lastVariant` of AdBreak.tsx): the last ad that played, so the next break never opens with it (a folder with one ad repeats it); the last
 * banner style; and, per film or episode, whether its pre-roll was played and which mid-roll points are taken. A recovery or a track switch
 * makes a new session of the same item: without this the pre-roll played again and a mid-roll point was taken twice.
 */
class AdMemory {
    var lastShown: String? = null
    var lastVariant: BannerVariant? = null
    private var item = ""
    private var pre = false
    private val taken = HashSet<Int>()

    private fun select(itemId: String) {
        if (itemId != item) {
            item = itemId
            pre = false
            taken.clear()
        }
    }

    /** true the first time it is asked for this item (the pre-roll is due); false for every later session of the same item */
    fun claimPreRoll(itemId: String): Boolean {
        select(itemId)
        if (pre) return false
        pre = true
        return true
    }

    /** the mid-roll points (whole seconds) already taken or passed for this item, shared by its sessions */
    fun takenFor(itemId: String): MutableSet<Int> {
        select(itemId)
        return taken
    }
}

/** which break an ad belongs to (web `Brk.kind`) */
enum class AdKind { PRE, MID, LIVE }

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
 * One break of the owner's ads (web `AdBreak.tsx`). Live kind: ads back to back, each a random pick that is never the one before it (nor the
 * last of the previous break, through [lastShown]), until the caller stops it because the channel's own break ended. When the channel says
 * how long its break runs ([leftSec] at the start, then the time left passed to [next]) each ad is picked to fit ([AdPick.fit]); a gap no ad
 * fits is [Step.HOLD]: the last frame stays up with "Back to live in 0:0x". A film's or episode's break plays [count] ads (Settings
 * "Ads per break"). The next ad is chosen ahead, so it can be loaded. Pure state: the activity plays [current] and feeds time, end and
 * failure back in.
 */
class AdRun(
    private val list: List<AdSpec>, lastShown: String?,
    /** a live break keeps going until the channel's break ends; a film's pre / mid-roll plays [count] ads */
    val kind: AdKind = AdKind.LIVE,
    /** a film's or episode's break: how many ads (1-3) */
    count: Int = 1,
    /** a live break: the time left (s) when it began, when the channel said */
    leftSec: Double? = null,
    private val rnd: () -> Double = { Math.random() },
) {
    enum class Step { PLAY, HOLD, DONE }

    private val endless = kind == AdKind.LIVE
    private val queue = ArrayList<AdSpec>(
        if (!endless) AdPick.pick(list, count.coerceIn(1, 3), lastShown, rnd)
        else {
            val a = AdPick.fit(list, leftSec, lastShown, rnd)
            val b = if (a != null) AdPick.fit(list, leftSec?.let { l -> if (a.durSec > 0) l - a.durSec else null }, a.id, rnd) else null
            listOfNotNull(a, b)
        },
    )
    private var errors = 0

    /** a live break with less time left than any ad: the last frame stays up until the channel is back (or moves its end later) */
    var holding = false
        private set
    /** how many ads this break plays (films; 0 = live, open-ended) */
    val total: Int get() = if (endless) 0 else queue.size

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

    /**
     * This ad ended: the next one. A live break never ends by itself (it ends when the channel's own break does): with [leftSec] known, the ad
     * queued ahead plays only if it still fits, else one that fits, else [Step.HOLD]. [keepAhead]: the player already moved on to the queued ad
     * by itself (its playlist held it), so that one is the current ad whatever is left. A film's break goes on to its next ad, then is done.
     */
    fun next(leftSec: Double? = null, keepAhead: Boolean = false): Step {
        if (list.isEmpty()) {
            finished = true
            return Step.DONE
        }
        if (!endless) {
            if (index + 1 < queue.size) {
                index++
                playedMs = 0L
                leftMs = 0L
                return Step.PLAY
            }
            finished = true
            return Step.DONE
        }
        val ahead = queue.getOrNull(index + 1)
        val fitsAhead = ahead != null && (keepAhead || leftSec == null || ahead.durSec <= 0.0 || ahead.durSec <= leftSec + AdPick.FIT_SLACK_SEC)
        val a = if (fitsAhead) ahead else AdPick.fit(list, leftSec, current?.id, rnd)
        if (a == null) {
            holding = true
            return Step.HOLD
        }
        advanceTo(a, leftSec)
        return Step.PLAY
    }

    /** holding: the channel moved its end later, so an ad may fit again ([Step.PLAY]: play [current]) */
    fun resume(leftSec: Double?): Step {
        if (!holding || leftSec == null) return if (holding) Step.HOLD else Step.PLAY
        val a = AdPick.fit(list, leftSec, current?.id, rnd) ?: return Step.HOLD
        if (a.durSec <= 0.0 || a.durSec > leftSec + AdPick.FIT_SLACK_SEC) return Step.HOLD
        advanceTo(a, leftSec)
        return Step.PLAY
    }

    private fun advanceTo(a: AdSpec, leftSec: Double?) {
        while (queue.size > index + 1) queue.removeAt(queue.size - 1)
        queue.add(a)
        AdPick.fit(list, leftSec?.let { l -> if (a.durSec > 0) l - a.durSec else null }, a.id, rnd)?.let { queue.add(it) }
        index++
        holding = false
        playedMs = 0L
        leftMs = 0L
    }

    /** this ad cannot play (codec, 404): the next one, but after three failures in a row the break gives up (web: a failing file must not spin forever) */
    fun failed(leftSec: Double? = null): Step {
        current?.let { broken.add(it.id) }
        errors++
        if (errors >= MAX_ERRORS) {
            finished = true
            return Step.DONE
        }
        if (!endless) {
            // a film's break swaps a broken ad for one that is not (web AdBreak `failed`), so one bad file does not eat the break
            val later = queue.drop(index + 1).map { it.id }.toSet()
            val spare = AdPick.pick(list.filter { it.id !in broken && it.id !in later }, 1, current?.id, rnd).firstOrNull()
            if (spare != null) {
                queue[index] = spare
                playedMs = 0L
                leftMs = 0L
                return Step.PLAY
            }
        }
        return next(leftSec)
    }

    /** ads that failed in this break */
    private val broken = HashSet<String>()

    /** the folder is empty: nothing to play at all */
    fun empty(): Boolean = current == null

    /** `Ad · 0:06`; a film's break of several ads: `Ad 2 of 3 · 0:06` */
    fun counter(): String = (if (total > 1) "Ad ${index + 1} of $total · " else "Ad · ") + adClock(leftMs / 1000.0)

    /** the line at the bottom: what comes after the ad; [untilLeftMs] = how long the channel says its break still lasts, when it said */
    fun footer(untilLeftMs: Long?): String = when (kind) {
        AdKind.PRE -> "Your show starts right after"
        AdKind.MID -> "Back to your show right after"
        AdKind.LIVE -> if (untilLeftMs != null) "Back to live in ${adClock(max(0L, untilLeftMs) / 1000.0)}" else "Back to live when the break ends"
    }

    companion object {
        const val MAX_ERRORS = 3
    }
}

/** Ads that may be skipped (a film's or episode's, never a live channel's): after 5 s (web `canSkip`) */
object AdSkip {
    const val AFTER_MS = 5000L
    fun canSkip(kind: AdKind, playedMs: Long): Boolean = kind != AdKind.LIVE && playedMs >= AFTER_MS
}

/**
 * Next-ad prefetch: the ad player holds the playlist [current, upcoming], so the ad after this one is already loaded (and its first frames
 * decoded) when this one ends and back-to-back ads have no gap (the web only fetched it into the HTTP cache). [missing] = the ad to append
 * to the player's playlist now: the run's upcoming ad, when fewer than one item follows the playing one.
 */
object AdPrefetch {
    fun missing(itemsAfterCurrent: Int, upcoming: AdSpec?): AdSpec? = if (upcoming != null && itemsAfterCurrent < 1) upcoming else null
}
