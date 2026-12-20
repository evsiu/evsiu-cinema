package com.evsiu.cinema.core.home

/**
 * The glass's frosted copy of the background: a box blur run three times (≈ a Gaussian), horizontally then vertically, on a small
 * ARGB picture (the launcher shrinks the artwork to about 240×135 first, so this is ~32k pixels: a few ms on the Zidoo, once per
 * artwork change, never per frame). Android 11 has no built-in live blur (RenderEffect is API 31). Pure Kotlin so it is tested here.
 */
object StackBlur {
    fun blur(px: IntArray, w: Int, h: Int, radius: Int, passes: Int = 3): IntArray {
        require(px.size == w * h) { "size" }
        if (radius < 1 || w < 2 || h < 2) return px.copyOf()
        var a = px.copyOf()
        var b = IntArray(px.size)
        repeat(passes) {
            boxH(a, b, w, h, radius)
            boxV(b, a, w, h, radius)
        }
        return a
    }

    private fun boxH(src: IntArray, dst: IntArray, w: Int, h: Int, r: Int) {
        val div = 2 * r + 1
        for (y in 0 until h) {
            val row = y * w
            var sa = 0; var sr = 0; var sg = 0; var sb = 0
            for (i in -r..r) {
                val c = src[row + i.coerceIn(0, w - 1)]
                sa += c ushr 24; sr += (c shr 16) and 255; sg += (c shr 8) and 255; sb += c and 255
            }
            for (x in 0 until w) {
                dst[row + x] = ((sa / div) shl 24) or ((sr / div) shl 16) or ((sg / div) shl 8) or (sb / div)
                val out = src[row + (x - r).coerceIn(0, w - 1)]
                val inn = src[row + (x + r + 1).coerceIn(0, w - 1)]
                sa += (inn ushr 24) - (out ushr 24)
                sr += ((inn shr 16) and 255) - ((out shr 16) and 255)
                sg += ((inn shr 8) and 255) - ((out shr 8) and 255)
                sb += (inn and 255) - (out and 255)
            }
        }
    }

    private fun boxV(src: IntArray, dst: IntArray, w: Int, h: Int, r: Int) {
        val div = 2 * r + 1
        for (x in 0 until w) {
            var sa = 0; var sr = 0; var sg = 0; var sb = 0
            for (i in -r..r) {
                val c = src[i.coerceIn(0, h - 1) * w + x]
                sa += c ushr 24; sr += (c shr 16) and 255; sg += (c shr 8) and 255; sb += c and 255
            }
            for (y in 0 until h) {
                dst[y * w + x] = ((sa / div) shl 24) or ((sr / div) shl 16) or ((sg / div) shl 8) or (sb / div)
                val out = src[(y - r).coerceIn(0, h - 1) * w + x]
                val inn = src[(y + r + 1).coerceIn(0, h - 1) * w + x]
                sa += (inn ushr 24) - (out ushr 24)
                sr += ((inn shr 16) and 255) - ((out shr 16) and 255)
                sg += ((inn shr 8) and 255) - ((out shr 8) and 255)
                sb += (inn and 255) - (out and 255)
            }
        }
    }

    /** average brightness (0..1, Rec. 709) of a region: the glass picks a darker tint over bright art (Apple: 35 % dim) */
    fun luma(px: IntArray, w: Int, x0: Int, y0: Int, x1: Int, y1: Int): Double {
        var sum = 0.0
        var n = 0
        val h = px.size / w
        for (y in y0.coerceIn(0, h - 1)..y1.coerceIn(0, h - 1)) for (x in x0.coerceIn(0, w - 1)..x1.coerceIn(0, w - 1)) {
            val c = px[y * w + x]
            sum += 0.2126 * ((c shr 16) and 255) + 0.7152 * ((c shr 8) and 255) + 0.0722 * (c and 255)
            n++
        }
        return if (n == 0) 0.0 else sum / n / 255.0
    }
}
