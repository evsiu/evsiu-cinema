package com.evsiu.cinema.tv

import android.content.res.Resources
import android.content.res.TypedArray
import android.graphics.Canvas
import android.graphics.ColorFilter
import android.graphics.LinearGradient
import android.graphics.Outline
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.drawable.Drawable
import android.util.AttributeSet
import androidx.annotation.Keep
import org.xmlpull.v1.XmlPullParser

/**
 * The player's clear Liquid Glass (the bar, its panels, the corner notes): the look of the web app's glass on this box
 * (web/src/styles/glass-baked.css): a thin tint the film shows through, a sheen from the top left, a bright rim that catches the light
 * at two corners and a faint cool and warm line inside it. The film is on its own video plane, which no app can read or blur, so the
 * glass is made of light only: five shapes, painted when the bar changes, nothing per film frame.
 * Used from res/drawable/glass_bar.xml and glass_panel.xml (`<drawable class=...>`), which also say how much it tints.
 */
@Keep
class GlassDrawable : Drawable() {
    private var radius = 0f
    private var tint = 0x75
    private var dp = 1f
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
    private val sheen = Paint(Paint.ANTI_ALIAS_FLAG)
    private val rim = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private val cool = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private val r = RectF()
    private var alpha = 255

    override fun inflate(res: Resources, parser: XmlPullParser, attrs: AttributeSet, theme: Resources.Theme?) {
        val a: TypedArray = theme?.obtainStyledAttributes(attrs, R.styleable.GlassDrawable, 0, 0) ?: res.obtainAttributes(attrs, R.styleable.GlassDrawable)
        try {
            radius = a.getDimension(R.styleable.GlassDrawable_glassRadius, 0f)
            tint = (a.getFloat(R.styleable.GlassDrawable_glassTint, 0.46f).coerceIn(0f, 1f) * 255).toInt()
        } finally {
            a.recycle()
        }
        dp = res.displayMetrics.density
    }

    override fun onBoundsChange(b: Rect) {
        if (b.isEmpty) return
        val l = b.left.toFloat()
        val t = b.top.toFloat()
        val w = b.width().toFloat()
        val h = b.height().toFloat()
        fill.color = (tint shl 24) or 0x0C0D12
        // the light comes from the top left; across a long, low bar the sheen runs over the height, not the length
        val run = minOf(w, h * 3)
        sheen.shader = LinearGradient(l, t, l + run * 0.5f, t + h, intArrayOf(0x2BFFFFFF, 0x12FFFFFF, 0x09FFFFFF), floatArrayOf(0f, 0.3f, 1f), Shader.TileMode.CLAMP)
        rim.strokeWidth = maxOf(1.5f, 0.9f * dp)
        rim.shader = LinearGradient(l, t, l + w, t + h, intArrayOf(0xB3FFFFFF.toInt(), 0x33FFFFFF, 0x1FFFFFFF, 0x80FFFFFF.toInt()), floatArrayOf(0f, 0.28f, 0.7f, 1f), Shader.TileMode.CLAMP)
        cool.strokeWidth = maxOf(1f, 0.6f * dp)
        cool.shader = LinearGradient(l, t, l, t + h, intArrayOf(0x38A8CDFF, 0x00FFFFFF, 0x24FFD2B0), floatArrayOf(0f, 0.5f, 1f), Shader.TileMode.CLAMP)
    }

    override fun draw(canvas: Canvas) {
        val b = bounds
        if (b.isEmpty) return
        val layer = if (alpha < 255) canvas.saveLayerAlpha(b.left.toFloat(), b.top.toFloat(), b.right.toFloat(), b.bottom.toFloat(), alpha) else -1
        val round = minOf(radius, b.height() / 2f, b.width() / 2f)
        r.set(b)
        canvas.drawRoundRect(r, round, round, fill)
        canvas.drawRoundRect(r, round, round, sheen)
        val half = rim.strokeWidth / 2
        r.inset(half, half)
        canvas.drawRoundRect(r, round - half, round - half, rim)
        val inner = half + cool.strokeWidth / 2
        r.inset(inner, inner)
        canvas.drawRoundRect(r, maxOf(0f, round - half - inner), maxOf(0f, round - half - inner), cool)
        if (layer >= 0) canvas.restoreToCount(layer)
    }

    override fun getOutline(outline: Outline) {
        outline.setRoundRect(bounds, minOf(radius, bounds.height() / 2f))
        outline.alpha = 0f // see-through: no system shadow under it
    }

    override fun setAlpha(a: Int) {
        if (alpha == a) return
        alpha = a
        invalidateSelf()
    }

    override fun getAlpha(): Int = alpha

    override fun setColorFilter(f: ColorFilter?) = Unit

    @Deprecated("Deprecated in Java")
    override fun getOpacity(): Int = PixelFormat.TRANSLUCENT
}
