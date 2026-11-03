package com.evsiu.cinema.core

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Sports ads that follow the broadcast's flow: port of `shared/sports-ads.ts` and `shared/sports-ad-layout.ts` (same cases in `SportsAdsTests.kt`).
 * Pure; the app module (not wired yet, see docs/sports-ads.md) would draw what this decides. The break SIGNAL is still only the channel's own
 * marks ([AdCues]); this decides what is shown while one runs.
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
    fun layout(stageW: Double, stageH: Double, vw: Double, vh: Double, box: Frac?, bugs: List<Frac>, tv: Boolean, want: SportsLayout): SportsLayoutOut {
        val fr = AdBox.frameRect(stageW, stageH, vw, vh)
        val frame = SRect(fr.x, fr.y, fr.w, fr.h)
        val margin = if (tv) TV_MARGIN else OTHER_MARGIN
        val useBox = box != null && !tv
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
