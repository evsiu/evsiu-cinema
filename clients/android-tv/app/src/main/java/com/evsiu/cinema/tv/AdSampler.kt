package com.evsiu.cinema.tv

import android.graphics.Bitmap
import android.os.Handler
import android.os.Looper
import android.view.PixelCopy
import android.view.SurfaceView
import com.evsiu.cinema.core.AdBox
import com.evsiu.cinema.core.Frac
import com.evsiu.cinema.core.Gray

/**
 * Samples the live picture to find where a channel's own ad window is (core/AdBox.kt does the maths; web: web/src/player/adCover.ts).
 * The channel keeps playing under our ad, so its decoder surface can be read at any time with [PixelCopy] (a 128 x 72 copy of the
 * SurfaceView, API 24+). [measure] takes a few frames of the break in progress and adds one vote; the window is trusted once two of the last
 * three measurements agree ([AdBox.confirm]), so the caller measures again every few seconds for as long as the break runs. A surface that
 * cannot be read (protected content, a device that returns nothing) stops the sampling for good: the ad then simply covers the whole picture.
 * Everything runs on the main thread.
 */
class AdSampler(private val surface: () -> SurfaceView?) {
    private val main = Handler(Looper.getMainLooper())
    private val history = ArrayList<Frac?>()
    private val bmp: Bitmap = Bitmap.createBitmap(W, H, Bitmap.Config.ARGB_8888)
    private val pixels = IntArray(W * H)
    private var broken = false
    private var failures = 0
    private var busy = false
    private var gen = 0

    /** a break starts: drop the votes of the last one and any measurement still running */
    fun begin() {
        gen++
        history.clear()
    }

    /** drop a measurement in progress (the break ended, the channel changed) */
    fun cancel() {
        gen++
    }

    /**
     * One measurement of the break in progress. [done] gets: [Measured.Unreadable] (the surface cannot be read: stay full-picture),
     * [Measured.Pending] (nothing decided yet: keep what is shown) or [Measured.Decided] (the window, or null = the whole picture).
     */
    fun measure(done: (Measured) -> Unit) {
        if (broken) {
            done(Measured.Unreadable)
            return
        }
        val mine = ++gen
        val during = ArrayList<Gray>()
        var left = SAMPLES
        val step = object : Runnable {
            override fun run() {
                if (mine != gen) return
                grab { g ->
                    if (mine == gen) {
                        if (g != null) during.add(g)
                        left--
                        if (left > 0) {
                            main.postDelayed(this, GAP_MS)
                        } else if (broken) {
                            done(Measured.Unreadable)
                        } else if (during.size < MIN_FRAMES) {
                            done(Measured.Pending)
                        } else {
                            history.add(AdBox.detect(during))
                            val v = AdBox.confirm(history)
                            done(if (v == null) Measured.Pending else Measured.Decided(v.box))
                        }
                    }
                }
            }
        }
        main.postDelayed(step, GAP_MS)
    }

    sealed class Measured {
        object Unreadable : Measured()
        object Pending : Measured()
        class Decided(val box: Frac?) : Measured()
    }

    private fun grab(cb: (Gray?) -> Unit) {
        val sv = surface()
        if (broken || busy || sv == null || !sv.holder.surface.isValid) {
            cb(null)
            return
        }
        busy = true
        try {
            PixelCopy.request(
                sv,
                bmp,
                PixelCopy.OnPixelCopyFinishedListener { result ->
                    busy = false
                    if (result == PixelCopy.SUCCESS) {
                        failures = 0
                        cb(gray())
                    } else {
                        failures++
                        if (failures >= MAX_FAILURES) broken = true
                        cb(null)
                    }
                },
                main,
            )
        } catch (_: IllegalArgumentException) {
            busy = false
            broken = true
            cb(null)
        }
    }

    private fun gray(): Gray {
        bmp.getPixels(pixels, 0, W, 0, 0, W, H)
        val px = IntArray(W * H)
        for (i in px.indices) {
            val c = pixels[i]
            px[i] = (((c shr 16) and 0xFF) * 77 + ((c shr 8) and 0xFF) * 150 + (c and 0xFF) * 29) shr 8
        }
        return Gray(W, H, px)
    }

    private companion object {
        const val W = 128
        const val H = 72
        const val SAMPLES = 8
        const val GAP_MS = 190L
        const val MIN_FRAMES = 4
        const val MAX_FAILURES = 4
    }
}
