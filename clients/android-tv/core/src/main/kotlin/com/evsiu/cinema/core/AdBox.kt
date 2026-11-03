package com.evsiu.cinema.core

import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/** A rectangle as fractions of the picture (0..1), the web's `Frac` */
data class Frac(val x: Double, val y: Double, val w: Double, val h: Double)

/** A small grey frame (the player samples 128 x 72), values 0..255 */
class Gray(val w: Int, val h: Int, val px: IntArray)

/** What was found for a channel: where its own ad window is (null = the whole picture). The web also keeps the channel's marks (bugs); the native player does not draw them. */
data class AdGeo(val box: Frac?) {
    fun toJson(): String {
        val m = LinkedHashMap<String, Any?>()
        val b = box
        m["box"] = if (b == null) null else linkedMapOf<String, Any?>("x" to b.x, "y" to b.y, "w" to b.w, "h" to b.h)
        return Json.stringify(m)
    }

    companion object {
        fun parse(text: String?): AdGeo? {
            if (text == null) return null
            val o = try {
                Json.parse(text).obj()
            } catch (_: IllegalArgumentException) {
                null
            } ?: return null
            val b = o["box"].obj() ?: return AdGeo(null)
            val x = b.num("x") ?: return null
            val y = b.num("y") ?: return null
            val w = b.num("w") ?: return null
            val h = b.num("h") ?: return null
            if (w <= 0 || h <= 0 || x < 0 || y < 0 || x + w > 1.0001 || y + h > 1.0001) return null
            return AdGeo(Frac(x, y, w, h))
        }
    }
}

/**
 * Where a channel's own ad plays, found from the picture itself (port of shared/ad-box.ts and web/src/player/adCover.ts `frameRect`). News
 * and sports channels squeeze the ad into a window and keep their frame around it. Frames sampled while the break runs show it: the pixels of
 * the ad MOVE densely, and what is around it much less (the frame is graphics, with a little animated chrome: a changing thumbnail, a
 * crawling headline, a clock). The box is the band where motion is dense; it counts when the surroundings are sparse. One measurement is
 * only a vote: [confirm] trusts a window once two of the last three agree.
 */
object AdBox {
    private const val MOVE = 16 // grey levels a moving pixel changes by across the sampled frames

    /** per-pixel (max - min) over the frames */
    private fun range(frames: List<Gray>): IntArray {
        val n = frames[0].px.size
        val lo = IntArray(n) { 255 }
        val hi = IntArray(n)
        for (f in frames) {
            for (i in 0 until n) {
                val v = f.px[i]
                if (v < lo[i]) lo[i] = v
                if (v > hi[i]) hi[i] = v
            }
        }
        val r = IntArray(n)
        for (i in 0 until n) r[i] = hi[i] - lo[i]
        return r
    }

    /** the longest run of indices whose value is >= thr, bridging gaps of up to [gap] */
    private fun longestRun(v: DoubleArray, thr: Double, gap: Int): IntArray? {
        var best: IntArray? = null
        var start = -1
        var last = -1
        for (i in 0..v.size) {
            val on = i < v.size && v[i] >= thr
            if (on) {
                if (start < 0) start = i
                last = i
            } else if (start >= 0 && (i >= v.size || i - last > gap)) {
                val b = best
                if (b == null || last - start > b[1] - b[0]) best = intArrayOf(start, last)
                start = -1
            }
        }
        return best
    }

    /** the band of rows (or columns) the ad window occupies: where motion is dense relative to the densest part, so a little animated chrome falls below it */
    private fun band(density: DoubleArray): IntArray? {
        val sorted = density.filter { it > 0 }.sorted()
        if (sorted.isEmpty()) return null
        val peak = sorted.getOrNull(floor(sorted.size * 0.9).toInt()) ?: sorted.last()
        return longestRun(density, max(0.2, peak * 0.45), 2)
    }

    /** the ad window among [during] frames (sampled while the break runs). null = it fills the picture (or there is too little motion to say) */
    fun detect(during: List<Gray>): Frac? {
        if (during.size < 4) return null
        val w = during[0].w
        val h = during[0].h
        val r = range(during)
        var moving = 0
        for (i in r.indices) if (r[i] >= MOVE) moving++
        if (moving.toDouble() / r.size < 0.06) return null // a still ad: nothing to measure
        val rows = DoubleArray(h)
        for (y in 0 until h) {
            var c = 0
            for (x in 0 until w) if (r[y * w + x] >= MOVE) c++
            rows[y] = c.toDouble() / w
        }
        val ry = band(rows) ?: return null
        val cols = DoubleArray(w)
        for (x in 0 until w) {
            var c = 0
            for (y in ry[0]..ry[1]) if (r[y * w + x] >= MOVE) c++
            cols[x] = c.toDouble() / (ry[1] - ry[0] + 1)
        }
        val rx = band(cols) ?: return null
        // the rows again, across the window's columns only (a ticker under the window that spans the width must not make it taller)
        val rows2 = DoubleArray(h)
        for (y in 0 until h) {
            var c = 0
            for (x in rx[0]..rx[1]) if (r[y * w + x] >= MOVE) c++
            rows2[y] = c.toDouble() / (rx[1] - rx[0] + 1)
        }
        val ry2 = band(rows2) ?: ry
        val box = Frac(rx[0].toDouble() / w, ry2[0].toDouble() / h, (rx[1] - rx[0] + 1).toDouble() / w, (ry2[1] - ry2[0] + 1).toDouble() / h)
        if (box.w * box.h >= 0.9 || box.w < 0.2 || box.h < 0.2) return null
        // proof: the window is dense with motion and what is around it is not; if the surroundings move about as much this is not a framed window
        val bx0 = floor(box.x * w).toInt() - 2
        val bx1 = ceil((box.x + box.w) * w).toInt() + 2
        val by0 = floor(box.y * h).toInt() - 2
        val by1 = ceil((box.y + box.h) * h).toInt() + 2
        var outside = 0
        var outMoving = 0
        var inside = 0
        var inMoving = 0
        for (y in 0 until h) {
            for (x in 0 until w) {
                val mv = r[y * w + x] >= MOVE
                if (x >= bx0 && x < bx1 && y >= by0 && y < by1) {
                    if (x >= bx0 + 2 && x < bx1 - 2 && y >= by0 + 2 && y < by1 - 2) {
                        inside++
                        if (mv) inMoving++
                    }
                    continue
                }
                outside++
                if (mv) outMoving++
            }
        }
        if (outside < w * h * 0.1 || inside == 0) return null
        val inDen = inMoving.toDouble() / inside
        val outDen = outMoving.toDouble() / outside
        if (inDen < 0.3 || outDen > 0.3 || outDen > inDen * 0.4) return null
        // moving pixels stop a hair inside a dark edge: give back a pixel each side
        val px = 1.0 / w
        val py = 1.0 / h
        val x0 = max(0.0, box.x - px)
        val y0 = max(0.0, box.y - py)
        return Frac(x0, y0, min(1 - x0, box.w + 2 * px), min(1 - y0, box.h + 2 * py))
    }

    /** overlap of two boxes over their union (1 = the same box) */
    fun iou(a: Frac, b: Frac): Double {
        val ix = max(0.0, min(a.x + a.w, b.x + b.w) - max(a.x, b.x))
        val iy = max(0.0, min(a.y + a.h, b.y + b.h) - max(a.y, b.y))
        val i = ix * iy
        val u = a.w * a.h + b.w * b.h - i
        return if (u > 0) i / u else 0.0
    }

    /** What [confirm] decided: [box] is the window (null = the whole picture) */
    class Verdict(val box: Frac?)

    /**
     * One measurement can be fooled; the channel's window is the same every time, so it is trusted once two of the last three measurements
     * agree (overlap >= 0.85), and dropped (whole picture) when the last two found none. [history] = this break's measurements, oldest first
     * (null = none found). Returns null while there is nothing to decide on yet (keep what is shown).
     */
    fun confirm(history: List<Frac?>): Verdict? {
        val h = history.takeLast(3)
        for (i in h.size - 1 downTo 1) {
            for (j in i - 1 downTo 0) {
                val a = h[i]
                val b = h[j]
                if (a != null && b != null && iou(a, b) >= 0.85) {
                    return Verdict(Frac((a.x + b.x) / 2, (a.y + b.y) / 2, (a.w + b.w) / 2, (a.h + b.h) / 2))
                }
            }
        }
        if (h.size >= 2 && h[h.size - 1] == null && h[h.size - 2] == null) return Verdict(null)
        return null
    }

    /** the rectangle (container pixels) a picture of vw x vh occupies when fitted inside w x h (object-fit: contain); the whole container while the size is unknown */
    fun frameRect(w: Double, h: Double, vw: Double, vh: Double): Frac {
        if (!(vw > 0 && vh > 0)) return Frac(0.0, 0.0, w, h)
        val s = min(w / vw, h / vh)
        val fw = vw * s
        val fh = vh * s
        return Frac((w - fw) / 2, (h - fh) / 2, fw, fh)
    }

    /** the ad window in container pixels: the fraction box laid over the picture's frame; null = the whole container */
    fun placed(box: Frac?, frame: Frac): Frac? {
        val b = box ?: return null
        return Frac(frame.x + b.x * frame.w, frame.y + b.y * frame.h, b.w * frame.w, b.h * frame.h)
    }
}
