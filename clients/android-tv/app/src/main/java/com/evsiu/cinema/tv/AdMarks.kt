package com.evsiu.cinema.tv

import android.annotation.TargetApi
import android.graphics.Bitmap
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.PixelCopy
import android.view.SurfaceView
import android.widget.FrameLayout
import android.widget.ImageView
import com.evsiu.cinema.core.MarkPlace

/**
 * The channel's marks (logo, score bug, clock) redrawn on top of our ad, exactly where they are on air, while the ad sits in the channel's own
 * window (web `AdBreak` `Bug` canvases). Each mark is a small [ImageView] fed by a [PixelCopy] of just that rectangle of the channel's video
 * surface (the channel keeps playing underneath, silent), a few times a second: marks are small and a logo needs no more than 8 fps. Where
 * the marks go and what they copy is decided by core `MarkPlacement`. A surface that cannot be read stops the redrawing for good (the
 * window then simply has no marks, as before). Everything runs on the main thread.
 */
class AdMarks(private val host: FrameLayout, private val surface: () -> SurfaceView?) {
    private val main = Handler(Looper.getMainLooper())
    private var places: List<MarkPlace> = emptyList()
    private var views: List<ImageView> = emptyList()
    private var bitmaps: List<Bitmap> = emptyList()
    private var busy = 0
    private var failures = 0
    private var broken = false
    private var on = false
    private val step = object : Runnable {
        override fun run() {
            if (!on) return
            copyAll()
            main.postDelayed(this, GAP_MS)
        }
    }

    /** show these marks (an empty list hides them all); the same marks again change nothing */
    fun show(list: List<MarkPlace>) {
        // (copying a rectangle of a surface needs API 26; Android TV 7.x / Fire OS 5 simply show no marks)
        if (Build.VERSION.SDK_INT < 26) return
        if (list == places && on) return
        clearViews()
        if (list.isEmpty() || broken) return
        places = list
        val vs = ArrayList<ImageView>()
        val bs = ArrayList<Bitmap>()
        for (p in list) {
            val bmp = Bitmap.createBitmap(p.w, p.h, Bitmap.Config.ARGB_8888)
            val iv = ImageView(host.context)
            iv.scaleType = ImageView.ScaleType.FIT_XY
            iv.setImageBitmap(bmp)
            iv.isClickable = false
            iv.isFocusable = false
            val lp = FrameLayout.LayoutParams(p.w, p.h)
            lp.leftMargin = p.dstX
            lp.topMargin = p.dstY
            host.addView(iv, lp)
            vs.add(iv)
            bs.add(bmp)
        }
        views = vs
        bitmaps = bs
        on = true
        main.removeCallbacks(step)
        main.post(step)
    }

    fun hide() {
        clearViews()
    }

    private fun clearViews() {
        on = false
        main.removeCallbacks(step)
        for (v in views) host.removeView(v)
        views = emptyList()
        bitmaps = emptyList()
        places = emptyList()
    }

    @TargetApi(26)
    private fun copyAll() {
        val sv = surface()
        if (broken || sv == null || !sv.holder.surface.isValid) return
        // (one round at a time: a slow device skips a round rather than queueing copies)
        if (busy > 0) return
        for (i in places.indices) {
            val p = places[i]
            val bmp = bitmaps.getOrNull(i) ?: continue
            val view = views.getOrNull(i) ?: continue
            val src = android.graphics.Rect(p.srcLeft, p.srcTop, p.srcLeft + p.w, p.srcTop + p.h)
            busy++
            try {
                PixelCopy.request(
                    sv, src, bmp,
                    PixelCopy.OnPixelCopyFinishedListener { result ->
                        busy--
                        if (result == PixelCopy.SUCCESS) {
                            failures = 0
                            view.invalidate()
                        } else {
                            failures++
                            if (failures >= MAX_FAILURES) {
                                broken = true
                                clearViews()
                            }
                        }
                    },
                    main,
                )
            } catch (_: IllegalArgumentException) {
                busy--
                broken = true
                clearViews()
                return
            }
        }
    }

    private companion object {
        const val GAP_MS = 125L
        const val MAX_FAILURES = 6
    }
}
