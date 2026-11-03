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
 * Where a channel's own ad plays, found from the picture itself (port of shared/ad-box.ts `detectAdBox` and web/src/player/adCover.ts
 * `frameRect`). News and sports channels squeeze the ad into a window and keep their frame around it. Frames sampled while the break runs
 * show it: the pixels of the ad MOVE, the frame's graphics do not. The box is the bounding region where pixels change from frame to frame;
 * it only counts when everything outside it was still before the break and stays still through it.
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

    /** the ad window among [during] frames (sampled while the break runs). null = it fills the picture (or there is too little motion to say) */
    fun detect(during: List<Gray>, before: List<Gray>): Frac? {
        // without frames from before the break there is nothing to prove the frame around the window is the channel's own: stay full-picture
        if (during.size < 4 || before.size < 3) return null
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
        val ry = longestRun(rows, 0.2, 2) ?: return null
        val cols = DoubleArray(w)
        for (x in 0 until w) {
            var c = 0
            for (y in ry[0]..ry[1]) if (r[y * w + x] >= MOVE) c++
            cols[x] = c.toDouble() / (ry[1] - ry[0] + 1)
        }
        val rx = longestRun(cols, 0.2, 2) ?: return null
        val box = Frac(rx[0].toDouble() / w, ry[0].toDouble() / h, (rx[1] - rx[0] + 1).toDouble() / w, (ry[1] - ry[0] + 1).toDouble() / h)
        if (box.w * box.h >= 0.9 || box.w < 0.2 || box.h < 0.2) return null
        // proof: everything OUTSIDE the window was still before the break and stays still through it (a border, an L-band, a ticker).
        // If it moves or changes, this is not a framed window (a dark ad, a scene change): the ad covers the whole picture, never a wrong part of it
        val all = range(before + during)
        val bx0 = floor(box.x * w).toInt() - 2
        val bx1 = ceil((box.x + box.w) * w).toInt() + 2
        val by0 = floor(box.y * h).toInt() - 2
        val by1 = ceil((box.y + box.h) * h).toInt() + 2
        var outside = 0
        var still = 0
        for (y in 0 until h) {
            for (x in 0 until w) {
                if (x >= bx0 && x < bx1 && y >= by0 && y < by1) continue
                outside++
                if (all[y * w + x] < 14) still++
            }
        }
        if (outside < w * h * 0.1 || still.toDouble() / outside < 0.85) return null
        // moving pixels stop a hair inside a dark edge: give back a pixel each side
        val px = 1.0 / w
        val py = 1.0 / h
        val x0 = max(0.0, box.x - px)
        val y0 = max(0.0, box.y - py)
        return Frac(x0, y0, min(1 - x0, box.w + 2 * px), min(1 - y0, box.h + 2 * py))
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
