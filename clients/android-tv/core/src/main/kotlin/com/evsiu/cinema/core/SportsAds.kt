package com.evsiu.cinema.core

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Sports ads that follow the broadcast's flow: port of `shared/sports-ads.ts` and `shared/sports-ad-layout.ts` (same cases in `SportsAdsTests.kt`).
 * Pure; the app module's `SportsAdView` draws what this decides (see docs/sports-ads.md section 5). The break SIGNAL is still only the
 * channel's own marks ([AdCues]); this decides what is shown while one runs.
 */
enum class SportsBreakClass { SHORT, STANDARD, LONG, UNKNOWN }
enum class SportsLayout { FULL, LBAR }
enum class BannerVariant { SLIDE, SWEEP, RISE }

data class SportsCaps(val canSqueeze: Boolean, val landscape: Boolean)
data class Window(val at: Int, val dur: Int)
data class ChromeScript(val bug: Boolean, val lowerThird: Window?, val banner: Window?, val stingerMs: Int?)
data class PlanItem(
    val index: Int, val atMs: Long, val creative: AdSpec, val layout: SportsLayout, val durSec: Double,
    val script: ChromeScript, val variant: BannerVariant, val clipped: Boolean,
)

object SportsAds {
    /**
     * L-BAR HOOK. The native player can NOT squeeze the channel's picture into a corner yet: that scales the channel's `PlayerView` (a hardware
     * `SurfaceView` plane) while the ad plays on a second plane, and whether a Fire TV Stick composes a scaled video plane next to a texture
     * view without a flash, a stall or a wrong crop is untested (docs/sports-ads.md section 5). So this stays false and [nativeCaps] tells
     * [layoutFor] that no squeeze exists: every layout is [SportsLayout.FULL] (plain cover + parts). To turn it on after a Stick test: flip this
     * to true, implement `PlayerActivity.applySqueeze` (it is the only place that scales the channel; today it only resets), and draw the
     * `SportsLayoutOut.ad` rectangle with the hole `SportsLayoutOut.main` (the layout calculator already returns both, unit-tested).
     */
    const val NATIVE_CAN_SQUEEZE = false

    /** what the native player can do with a stage (landscape = at least [SportsAdLayout.LBAR_MIN_ASPECT]) */
    fun nativeCaps(stageW: Double, stageH: Double): SportsCaps =
        SportsCaps(NATIVE_CAN_SQUEEZE, stageW / max(1.0, stageH) >= SportsAdLayout.LBAR_MIN_ASPECT)

    /** the sports ads apply to a live session when it is a game (linked) or its current programme is flagged sports (`isSportsLive` of shared/sports-ads.ts) */
    fun isSportsLive(linkedGame: Boolean, programmeIsSports: Boolean): Boolean = linkedGame || programmeIsSports

    /** is a chrome element (`Window` of the script) on [ms] into its creative (`onAt`) */
    fun onAt(w: Window?, ms: Long): Boolean = w != null && ms >= w.at && ms < w.at + w.dur

    const val SHORT_MAX_SEC = 45.0
    const val LONG_MIN_SEC = 150.0
    const val ASSUMED_CREATIVE_SEC = 15.0
    const val DEFAULT_HORIZON_SEC = 300.0
    const val STINGER_IN_MS = 700
    const val STINGER_BETWEEN_MS = 450

    fun classify(announcedSec: Double?): SportsBreakClass {
        if (announcedSec == null || announcedSec.isNaN() || announcedSec <= 0.0) return SportsBreakClass.UNKNOWN
        if (announcedSec <= SHORT_MAX_SEC) return SportsBreakClass.SHORT
        if (announcedSec >= LONG_MIN_SEC) return SportsBreakClass.LONG
        return SportsBreakClass.STANDARD
    }

    fun layoutFor(cls: SportsBreakClass, caps: SportsCaps, boxed: Boolean, index: Int): SportsLayout {
        if (!caps.canSqueeze || !caps.landscape || boxed) return SportsLayout.FULL
        return when (cls) {
            SportsBreakClass.SHORT, SportsBreakClass.STANDARD -> SportsLayout.LBAR
            SportsBreakClass.LONG -> if (index % 2 == 0) SportsLayout.FULL else SportsLayout.LBAR
            SportsBreakClass.UNKNOWN -> SportsLayout.FULL
        }
    }

    fun chromeScript(layout: SportsLayout, durSec: Double?, first: Boolean, cls: SportsBreakClass): ChromeScript {
        val d = max(0.0, durSec ?: ASSUMED_CREATIVE_SEC) * 1000.0
        val stinger = if (d >= 3000.0) (if (first && cls != SportsBreakClass.SHORT) STINGER_IN_MS else STINGER_BETWEEN_MS) else null
        val bug = d >= 5000.0
        if (layout == SportsLayout.LBAR) return ChromeScript(bug, null, if (d >= 5000.0) Window(0, d.toInt()) else null, stinger)
        val ltAt = (stinger ?: 0) + 300
        val lt = if (d >= 8000.0) Window(ltAt, 4500) else null
        var banner: Window? = null
        if (d >= 12000.0) {
            val at = max((if (lt != null) lt.at + lt.dur else 0) + 1500, (d * 0.55).roundToInt())
            if (at + 5000 <= d - 1000.0) banner = Window(at, 5000)
        }
        return ChromeScript(bug, lt, banner, stinger)
    }

    fun pickCreative(list: List<AdSpec>, last: String?, rnd: () -> Double): AdSpec? {
        if (list.isEmpty()) return null
        val pool = if (list.size > 1) list.filter { it.id != last } else list
        return pool[min(pool.size - 1, (rnd() * pool.size).toInt())]
    }

    fun pickVariant(last: BannerVariant?, rnd: () -> Double): BannerVariant {
        val pool = BannerVariant.values().filter { it != last }
        return pool[min(pool.size - 1, (rnd() * pool.size).toInt())]
    }

    /** the creatives of one break in order; [durOf] = a creative's length in seconds when known. Runs to the announced end, the last one is cut there. */
    fun planBreak(
        pool: List<AdSpec>, announcedSec: Double?, caps: SportsCaps, boxed: Boolean, lastCreative: String?, lastVariant: BannerVariant?,
        rnd: () -> Double, durOf: (AdSpec) -> Double? = { null }, maxItems: Int = 40,
    ): List<PlanItem> {
        val cls = classify(announcedSec)
        val horizon = (if (announcedSec != null && announcedSec > 0.0) announcedSec else DEFAULT_HORIZON_SEC) * 1000.0
        val out = ArrayList<PlanItem>()
        var t = 0.0
        var last = lastCreative
        var lastV = lastVariant
        var i = 0
        while (i < maxItems && t < horizon) {
            val layout = layoutFor(cls, caps, boxed, i)
            val c = pickCreative(pool, last, rnd) ?: break
            val dur = durOf(c) ?: ASSUMED_CREATIVE_SEC
            val v = pickVariant(lastV, rnd)
            out.add(PlanItem(i, t.toLong(), c, layout, dur, chromeScript(layout, dur, i == 0, cls), v, t + dur * 1000.0 > horizon))
            t += dur * 1000.0
            last = c.id
            lastV = v
            i++
        }
        return out
    }
}

data class SRect(val x: Double, val y: Double, val w: Double, val h: Double) {
    fun hits(o: SRect): Boolean = x < o.x + o.w && o.x < x + w && y < o.y + o.h && o.y < y + h
}

data class SportsLayoutOut(
    val layout: SportsLayout, val safe: SRect, val ad: SRect, val main: SRect?, val squeezeScale: Double?, val squeezeX: Double?, val squeezeY: Double?,
    val cover: Boolean, val bug: SRect?, val banner: SRect?, val lowerThird: SRect?,
)

object SportsAdLayout {
    const val TV_MARGIN = 0.05
    const val OTHER_MARGIN = 0.015
    const val LBAR_SCALE = 0.7
    const val LBAR_MIN_ASPECT = 1.3
    private const val GAP = 6.0

    private fun inset(r: SRect, mx: Double, my: Double) = SRect(r.x + mx, r.y + my, max(0.0, r.w - 2 * mx), max(0.0, r.h - 2 * my))

    /** cut `r` away from every obstacle on the side it sits on; null when less than [minW] is left */
    private fun clearSides(r: SRect, avoid: List<SRect>, minW: Double): SRect? {
        var cur = r
        for (b in avoid) {
            if (!cur.hits(b)) continue
            cur = if (b.x + b.w / 2 < cur.x + cur.w / 2) {
                val x = b.x + b.w + GAP
                cur.copy(x = x, w = cur.x + cur.w - x)
            } else cur.copy(w = b.x - GAP - cur.x)
            if (cur.w < minW) return null
        }
        return if (avoid.any { cur.hits(it) }) null else cur
    }

    /** [box] and [bugs] are fractions of the channel's picture ([Frac] from AdBox); [vw] x [vh] = the picture size (0 = unknown) */
    fun layout(
        stageW: Double, stageH: Double, vw: Double, vh: Double, box: Frac?, bugs: List<Frac>, tv: Boolean, want: SportsLayout,
        /** may the ad sit in the channel's own window? The web's TV has one video plane, so no (the default); the native player's ad is a texture view, so it passes true */
        boxOk: Boolean = !tv,
    ): SportsLayoutOut {
        val fr = AdBox.frameRect(stageW, stageH, vw, vh)
        val frame = SRect(fr.x, fr.y, fr.w, fr.h)
        val margin = if (tv) TV_MARGIN else OTHER_MARGIN
        val useBox = box != null && boxOk
        val base = if (useBox) SRect(frame.x + box.x * frame.w, frame.y + box.y * frame.h, box.w * frame.w, box.h * frame.h) else frame
        val safe = inset(base, base.w * margin, base.h * margin)
        val marks = bugs.map { SRect(frame.x + it.x * frame.w, frame.y + it.y * frame.h, it.w * frame.w, it.h * frame.h) }.filter { it.hits(safe) }
        val layout = if (want == SportsLayout.LBAR && (tv || useBox || stageW / max(1.0, stageH) < LBAR_MIN_ASPECT)) SportsLayout.FULL else want
        val full = SRect(0.0, 0.0, stageW, stageH)
        var ad = if (useBox) base else full
        var main: SRect? = null
        var scale: Double? = null
        var sx: Double? = null
        var sy: Double? = null
        if (layout == SportsLayout.LBAR) {
            val mx = stageW * margin
            val my = stageH * margin
            val k = ((stageW - 2 * mx) * LBAR_SCALE) / stageW
            scale = k; sx = mx; sy = my
            main = SRect(mx, my, stageW * k, stageH * k)
            ad = full
        }
        val cover = ad.h > 0 && abs(ad.w / ad.h / (16.0 / 9.0) - 1) < 0.25
        val area = safe
        val bh = (area.h * 0.1).coerceIn(40.0, 96.0)
        var banner: SRect? = null
        if (layout == SportsLayout.LBAR && main != null) {
            val top = main.y + main.h + GAP
            val rowH = max(0.0, area.y + area.h - (main.y + main.h) - GAP)
            if (rowH >= 32.0) banner = SRect(area.x, top, area.w, min(rowH, bh))
        } else {
            val bottom = SRect(area.x, area.y + area.h - bh, area.w, bh)
            val topR = SRect(area.x, area.y, area.w, bh)
            banner = clearSides(bottom, marks, area.w * 0.4) ?: clearSides(topR, marks, area.w * 0.4)
        }
        val bs = (area.w * 0.05).coerceIn(28.0, 72.0)
        val corners = listOf(
            SRect(area.x + area.w - bs, area.y + area.h - bs, bs, bs), SRect(area.x, area.y, bs, bs),
            SRect(area.x, area.y + area.h - bs, bs, bs), SRect(area.x + area.w - bs, area.y, bs, bs),
        )
        var bug: SRect? = null
        for (c in corners) {
            if (main != null && c.hits(main)) continue
            if (banner != null && c.hits(banner)) continue
            if (marks.none { c.hits(it) }) { bug = c; break }
        }
        var lt: SRect? = null
        if (layout == SportsLayout.FULL) {
            val lh = (area.h * 0.12).coerceIn(44.0, 88.0)
            val lw = area.w * 0.46
            val y = area.y + area.h - lh - (if (banner != null && banner.y > area.y + area.h / 2) banner.h + GAP else 0.0)
            lt = listOf(SRect(area.x, y, lw, lh), SRect(area.x + area.w - lw, y, lw, lh))
                .firstOrNull { c -> marks.none { c.hits(it) } && (bug == null || !c.hits(bug)) }
        }
        return SportsLayoutOut(layout, safe, ad, main, scale, sx, sy, cover, bug, banner, lt)
    }
}

/** What to draw at one instant of one creative (the views only apply it) */
data class SportsFrame(
    val out: SportsLayoutOut, val script: ChromeScript, val variant: BannerVariant,
    /** the corner "AD" tile is drawn */ val bugOn: Boolean,
    /** the lower-third is in (its slide / fade runs when this flips) */ val lowerThirdOn: Boolean,
    /** the banner strip is in */ val bannerOn: Boolean,
)

/**
 * The parts of one sports break, creative by creative (web `AdBreak` `slots` + `SportsAdChrome`): which layout each creative gets (fixed when it
 * starts), the banner style (rotating, never the same twice in a row, also across breaks through [lastVariant]), and, for a stage, a window,
 * the channel's marks and the creative's length, the positions and the on/off state of each part. Pure and cheap: [frame] is called a few times
 * a second.
 */
class SportsAdDirector(announcedSec: Double?, private val tvMargin: Boolean, lastVariant: BannerVariant?, private val rnd: () -> Double = { Math.random() }) {
    val cls: SportsBreakClass = SportsAds.classify(announcedSec)
    private var lastV: BannerVariant? = lastVariant
    private var index = -1
    private var variant: BannerVariant = BannerVariant.SLIDE
    private var layout: SportsLayout = SportsLayout.FULL

    /** the banner style that was used last (store it in [AdMemory.lastVariant]) */
    val lastVariantUsed: BannerVariant? get() = lastV

    /** a creative starts: its layout and banner style are chosen once; [stageW] x [stageH] decides whether the stage is wide enough for a squeeze (it never is today, [SportsAds.NATIVE_CAN_SQUEEZE]) */
    fun startCreative(stageW: Double, stageH: Double, boxed: Boolean) {
        index++
        variant = SportsAds.pickVariant(lastV, rnd)
        lastV = variant
        layout = SportsAds.layoutFor(cls, SportsAds.nativeCaps(stageW, stageH), boxed, index)
    }

    /** the creative on screen: [durSec] its length when known, [box] / [bugs] what the sampler found, [vw] x [vh] the channel's picture size, [ms] into the creative */
    fun frame(stageW: Double, stageH: Double, vw: Double, vh: Double, box: Frac?, bugs: List<Frac>, durSec: Double?, ms: Long): SportsFrame {
        val out = SportsAdLayout.layout(stageW, stageH, vw, vh, box, bugs, tvMargin, layout, boxOk = true)
        val script = SportsAds.chromeScript(out.layout, durSec, index == 0, cls)
        return SportsFrame(
            out = out, script = script, variant = variant,
            bugOn = script.bug && out.bug != null,
            lowerThirdOn = out.lowerThird != null && SportsAds.onAt(script.lowerThird, ms),
            bannerOn = out.banner != null && script.banner != null && (out.layout == SportsLayout.LBAR || SportsAds.onAt(script.banner, ms)),
        )
    }
}
