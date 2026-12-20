package com.evsiu.cinema.tv.home

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Outline
import android.graphics.Paint
import android.graphics.RadialGradient
import android.graphics.Shader
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.view.View
import android.view.ViewOutlineProvider
import android.view.animation.PathInterpolator
import android.widget.FrameLayout
import android.widget.ImageView
import com.evsiu.cinema.core.home.AppEntry

/**
 * One app on the home screen: its own 16:9 TV banner (evsiu Media's red stamp, YouTube's, ...) on a 5:3 rounded tile, or its icon on
 * a dark ground when it has no banner. Focus works the tvOS way: no border; the tile grows (1.18×), lifts with a deep soft shadow,
 * tilts a little toward the way the remote moved and settles, and its glass edge catches light (a brighter rim and a sheen).
 */
@SuppressLint("ViewConstructor")
class AppTile(context: Context, val app: AppEntry, banner: Drawable?, icon: Drawable?, private val radiusPx: Float) : FrameLayout(context) {
    private val rim = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private val sheen = Paint(Paint.ANTI_ALIAS_FLAG)
    private var lit = 0f
    private val spring = PathInterpolator(0.25f, 1.2f, 0.4f, 1f) // a short spring: ~1-2 % overshoot, settles in ~0.3 s

    init {
        isFocusable = true
        isFocusableInTouchMode = true
        clipToOutline = true
        outlineProvider = object : ViewOutlineProvider() {
            override fun getOutline(view: View, outline: Outline) = outline.setRoundRect(0, 0, view.width, view.height, radiusPx)
        }
        background = GradientDrawable(GradientDrawable.Orientation.TL_BR, intArrayOf(0xFF2A2A30.toInt(), 0xFF141418.toInt()))
        contentDescription = app.label
        val img = ImageView(context)
        if (banner != null) {
            img.setImageDrawable(banner)
            img.scaleType = ImageView.ScaleType.CENTER_CROP
            addView(img, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
        } else if (icon != null) {
            img.setImageDrawable(icon)
            img.scaleType = ImageView.ScaleType.FIT_CENTER
            val s = (radiusPx * 3.4f).toInt()
            addView(img, LayoutParams(s, s, android.view.Gravity.CENTER))
        }
        setWillNotDraw(false)
        elevation = 4f * resources.displayMetrics.density
    }

    override fun onSizeChanged(w: Int, h: Int, ow: Int, oh: Int) {
        rim.strokeWidth = 1.5f * resources.displayMetrics.density
        rim.shader = LinearGradient(0f, 0f, w.toFloat(), h.toFloat(), intArrayOf(0xBFFFFFFF.toInt(), 0x1AFFFFFF, 0x0DFFFFFF, 0x59FFFFFF), floatArrayOf(0f, 0.4f, 0.6f, 1f), Shader.TileMode.CLAMP)
        sheen.shader = RadialGradient(w * 0.3f, -h * 0.2f, w * 0.9f, intArrayOf(0x73FFFFFF, 0x1AFFFFFF, 0x00FFFFFF), floatArrayOf(0f, 0.4f, 0.65f), Shader.TileMode.CLAMP)
    }

    override fun dispatchDraw(c: Canvas) {
        super.dispatchDraw(c)
        if (lit > 0f) {
            sheen.alpha = (lit * 255).toInt()
            c.drawRect(0f, 0f, width.toFloat(), height.toFloat(), sheen)
        }
        rim.alpha = (140 + 115 * lit).toInt()
        val i = rim.strokeWidth / 2
        c.drawRoundRect(i, i, width - i, height - i, radiusPx, radiusPx, rim)
    }

    /** [dir]: -1 = came from the left, 1 = from the right, 0 = from above / below */
    fun focusChanged(focused: Boolean, dir: Int) {
        val d = resources.displayMetrics.density
        animate().cancel()
        if (focused) {
            rotationY = (dir * 5).toFloat()
            animate().scaleX(1.18f).scaleY(1.18f).translationZ(22f * d).rotationY(0f).setDuration(320).setInterpolator(spring)
                .setUpdateListener { lit = it.animatedFraction; invalidate() }.start()
        } else {
            animate().scaleX(1f).scaleY(1f).translationZ(0f).rotationY(0f).setDuration(220).setInterpolator(spring)
                .setUpdateListener { lit = 1f - it.animatedFraction; invalidate() }.start()
        }
    }
}
