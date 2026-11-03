package com.evsiu.cinema.tv

import android.graphics.Bitmap
import android.os.Handler
import android.os.Looper
import android.view.PixelCopy
import android.view.SurfaceView
import com.evsiu.cinema.core.AdBox
import com.evsiu.cinema.core.AdGeo
import com.evsiu.cinema.core.Gray

/**
 * Samples the live picture to find where a channel's own ad window is (core/AdBox.kt does the maths; web: web/src/player/adCover.ts).
 * The channel keeps playing under our ad, so its decoder surface can be read at any time with [PixelCopy] (a 128 x 72 copy of the
 * SurfaceView, API 24+). A ring of frames from before the break is kept; [measure] takes more while the break runs. A surface that cannot
 * be read (protected content, a device that returns nothing) stops the sampling for good: the ad then simply covers the whole picture.
 * Everything runs on the main thread.
 */
class AdSampler(private val surface: () -> SurfaceView?, private val playing: () -> Boolean) {
    private val main = Handler(Looper.getMainLooper())
    private val ring = ArrayList<Gray>()
    private val bmp: Bitmap = Bitmap.createBitmap(W, H, Bitmap.Config.ARGB_8888)
    private val pixels = IntArray(W * H)
    private var ringOn = false
    private var broken = false
    private var failures = 0
    private var busy = false
    private var gen = 0

    private val ringTick = object : Runnable {
        override fun run() {
            if (!ringOn) return
            if (playing()) {
                grab { g ->
                    if (g != null) {
                        ring.add(g)
                        if (ring.size > RING) ring.removeAt(0)
                    }
                }
            }
            main.postDelayed(this, RING_MS)
        }
    }

    /** keep the last few seconds of the programme: the marks that were already there before a break */
    fun startRing() {
        if (ringOn || broken) return
        ringOn = true
        main.postDelayed(ringTick, RING_MS)
    }

    fun stopRing() {
        ringOn = false
        main.removeCallbacks(ringTick)
    }

    /** drop a measurement in progress (the break ended, the channel changed) */
    fun cancel() {
        gen++
    }

    /** frames from the break against the ring from before it; [done] gets null when nothing could be read */
    fun measure(done: (AdGeo?) -> Unit) {
        if (broken) {
            done(null)
            return
        }
        val mine = ++gen
        val before = ArrayList(ring)
        stopRing()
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
                        } else {
                            done(if (during.size >= MIN_FRAMES) AdGeo(AdBox.detect(during, before)) else null)
                        }
                    }
                }
            }
        }
        main.postDelayed(step, GAP_MS)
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
        const val RING = 6
        const val RING_MS = 600L
        const val SAMPLES = 8
        const val GAP_MS = 190L
        const val MIN_FRAMES = 4
        const val MAX_FAILURES = 4
    }
}
