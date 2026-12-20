package com.evsiu.cinema.tv.home

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Shader
import android.view.View
import com.evsiu.cinema.core.home.StackBlur

/**
 * The home screen's Liquid-Glass-style material, drawn (Android 11 has no live blur): one frosted copy of the current artwork is
 * made per artwork change ([Backdrop.set], ~240×135 px, StackBlur), and every glass shape paints its own part of it through a
 * BitmapShader mapped to its place on screen. On top: a lens band at the edge (the same picture magnified ~6 %, so the rim bends
 * what is behind it), a tint chosen from the brightness underneath (Apple: 35 % dim over bright content), a soft inner shade, and a
 * thin specular rim brightest at the top left. Cost per frame: a few shader fills; nothing is blurred while the remote moves.
 */
class Backdrop {
    var frosted: Bitmap? = null
        private set
    private var previous: Bitmap? = null
    var mix = 1f
        private set
    var luma = 0.3
        private set
    private val views = LinkedHashSet<View>()
    private var anim: ValueAnimator? = null

    fun attach(v: View) { views += v }
    fun detach(v: View) { views -= v }

    /** a new artwork (any size): shrunk, blurred, saturation lifted; the glass cross-fades to it over [fadeMs] */
    fun set(src: Bitmap?, fadeMs: Long = 400) {
        val next = src?.let { frost(it) }
        previous = frosted
        frosted = next
        luma = next?.let { b -> IntArray(b.width * b.height).also { b.getPixels(it, 0, b.width, 0, 0, b.width, b.height) }.let { StackBlur.luma(it, b.width, 0, 0, b.width - 1, b.height - 1) } } ?: 0.15
        anim?.cancel()
        mix = 0f
        anim = ValueAnimator.ofFloat(0f, 1f).setDuration(fadeMs).apply {
            addUpdateListener { mix = it.animatedValue as Float; views.forEach { v -> v.invalidate() } }
            start()
        }
    }

    fun drawInto(c: Canvas, v: View, path: Path, scale: Float, paint: Paint) {
        val loc = IntArray(2)
        v.getLocationInWindow(loc)
        val rootW = v.rootView.width.toFloat().coerceAtLeast(1f)
        val rootH = v.rootView.height.toFloat().coerceAtLeast(1f)
        fun one(b: Bitmap, alpha: Float) {
            val m = Matrix()
            m.setScale(rootW / b.width, rootH / b.height)
            m.postTranslate(-loc[0].toFloat(), -loc[1].toFloat())
            if (scale != 1f) m.postScale(scale, scale, v.width / 2f, v.height / 2f)
            paint.shader = BitmapShader(b, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP).apply { setLocalMatrix(m) }
            paint.alpha = (alpha * 255).toInt().coerceIn(0, 255)
            c.drawPath(path, paint)
        }
        val p = previous
        if (p != null && mix < 1f) one(p, 1f)
        frosted?.let { one(it, if (p != null) mix else 1f) }
        paint.shader = null
        paint.alpha = 255
    }

    private fun frost(src: Bitmap): Bitmap {
        val w = 240
        val h = 135
        val small = Bitmap.createScaledBitmap(src, w, h, true)
        val px = IntArray(w * h)
        small.getPixels(px, 0, w, 0, 0, w, h)
        val out = StackBlur.blur(px, w, h, 6)
        val b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        b.setPixels(out, 0, w, 0, 0, w, h)
        if (small != src) small.recycle()
        return b
    }

    companion object {
        /** saturation lift of the glass (Liquid Glass lets colour through, a little richer than the art) */
        val SATURATE = ColorMatrixColorFilter(ColorMatrix().apply { setSaturation(1.45f) })
    }
}

@SuppressLint("ViewConstructor")
class GlassView(context: Context, private val backdrop: Backdrop, var radius: Float, private val strong: Boolean = false) : View(context) {
    private val path = Path()
    private val inner = Path()
    private val band = Path()
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG).apply { colorFilter = Backdrop.SATURATE }
    private val tint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val shade = Paint(Paint.ANTI_ALIAS_FLAG)
    private val rim = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private val rect = RectF()
    /** 0..1: a highlight sweep (focus); the rim's light angle follows it */
    var sheen = 0f
        set(v) { field = v; invalidate() }

    init {
        setWillNotDraw(false)
    }

    override fun onAttachedToWindow() { super.onAttachedToWindow(); backdrop.attach(this) }
    override fun onDetachedFromWindow() { backdrop.detach(this); super.onDetachedFromWindow() }

    override fun onSizeChanged(w: Int, h: Int, ow: Int, oh: Int) {
        rect.set(0f, 0f, w.toFloat(), h.toFloat())
        path.reset(); path.addRoundRect(rect, radius, radius, Path.Direction.CW)
        val b = (minOf(w, h) * 0.09f).coerceAtMost(18f * resources.displayMetrics.density)
        val r2 = RectF(b, b, w - b, h - b)
        inner.reset(); inner.addRoundRect(r2, (radius - b).coerceAtLeast(0f), (radius - b).coerceAtLeast(0f), Path.Direction.CW)
        band.reset(); band.op(path, inner, Path.Op.DIFFERENCE)
        rim.strokeWidth = 1.5f * resources.displayMetrics.density
        rim.shader = LinearGradient(0f, 0f, w.toFloat(), h.toFloat(), intArrayOf(0xB3FFFFFF.toInt(), 0x1AFFFFFF, 0x08FFFFFF, 0x40FFFFFF), floatArrayOf(0f, 0.3f, 0.65f, 1f), Shader.TileMode.CLAMP)
        shade.shader = LinearGradient(0f, h * 0.55f, 0f, h.toFloat(), 0x00000000, 0x24000000, Shader.TileMode.CLAMP)
    }

    override fun onDraw(c: Canvas) {
        if (width == 0 || height == 0) return
        backdrop.drawInto(c, this, path, 1f, fill)
        backdrop.drawInto(c, this, band, 1.06f, fill) // the lens: the edge shows the art slightly magnified
        val bright = backdrop.luma > 0.6
        tint.color = when {
            strong -> 0x66141418
            bright -> 0x59000000 // Apple: 35 % dark under clear glass on bright art
            else -> 0x14FFFFFF
        }
        c.drawPath(path, tint)
        c.drawPath(path, shade)
        c.save()
        c.clipPath(path)
        if (sheen > 0f) {
            val x = width * (sheen * 1.6f - 0.3f)
            tint.shader = LinearGradient(x - width * 0.25f, 0f, x + width * 0.25f, height.toFloat(), intArrayOf(0x00FFFFFF, 0x26FFFFFF, 0x00FFFFFF), null, Shader.TileMode.CLAMP)
            c.drawPath(path, tint)
            tint.shader = null
        }
        c.restore()
        val inset = rim.strokeWidth / 2
        c.drawRoundRect(inset, inset, width - inset, height - inset, radius, radius, rim)
    }
}
