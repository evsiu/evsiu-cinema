package com.evsiu.cinema.tv

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Typeface
import android.util.AttributeSet
import android.view.View

/**
 * The scrub preview, like the web player's `.vp-trick`: the thumbnail for the position being scrubbed to (a crop of a
 * Jellyfin sprite sheet) in a rounded glass frame, with the time (and the chapter, when the file has them) under it.
 * Without a thumbnail yet (sheet still loading, or the title has no trickplay) only the label chip is drawn.
 * The activity positions it over the scrub bar with [setTranslationX].
 */
class TrickplayView @JvmOverloads constructor(context: Context, attrs: AttributeSet? = null) : View(context, attrs) {
    private val dp = resources.displayMetrics.density
    private val thumbW = (176 * dp).toInt()
    private var thumbH = (99 * dp).toInt()
    private val pad = (6 * dp)
    private val rad = 8 * dp

    private var bitmap: Bitmap? = null
    private val src = Rect()
    private var time = ""
    private var chapter: String? = null

    private val bg = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = context.getColor(R.color.glass_dark) }
    private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = context.getColor(R.color.glass_line_a)
        style = Paint.Style.STROKE
        strokeWidth = 1 * dp
    }
    private val timePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = context.getColor(R.color.ink)
        textSize = 13 * dp
        typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        textAlign = Paint.Align.CENTER
    }
    private val chapterPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = context.getColor(R.color.ink2)
        textSize = 11 * dp
        textAlign = Paint.Align.CENTER
    }
    private val bmpPaint = Paint(Paint.FILTER_BITMAP_FLAG)
    private val box = RectF()

    /** frame width in px (for positioning) */
    val frameWidth: Int get() = thumbW + (2 * pad).toInt()

    /**
     * @param sheet the sprite sheet, or null while it loads
     * @param crop the thumbnail's pixel box inside [sheet]
     * @param aspect thumbnail width / height (the frame follows it)
     */
    fun show(sheet: Bitmap?, crop: Rect?, aspect: Float, time: String, chapter: String?) {
        val h = (thumbW / aspect.coerceIn(0.5f, 3f)).toInt()
        val resized = h != thumbH || (bitmap == null) != (sheet == null) || chapter.isNullOrEmpty() != this.chapter.isNullOrEmpty()
        thumbH = h
        bitmap = sheet
        if (crop != null) src.set(crop)
        this.time = time
        this.chapter = chapter
        if (resized) requestLayout()
        invalidate()
    }

    private fun labelH(): Float = (if (chapter.isNullOrEmpty()) 24 else 40) * dp

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val thumb = if (bitmap != null) thumbH + pad else 0f
        setMeasuredDimension(frameWidth, (pad + thumb + labelH()).toInt())
    }

    override fun onDraw(canvas: Canvas) {
        box.set(0f, 0f, width.toFloat(), height.toFloat())
        canvas.drawRoundRect(box, rad, rad, bg)
        canvas.drawRoundRect(box, rad, rad, line)
        var y = pad
        val bmp = bitmap
        if (bmp != null) {
            val save = canvas.save()
            box.set(pad, y, width - pad, y + thumbH)
            canvas.clipRect(box)
            canvas.drawBitmap(bmp, src, box, bmpPaint)
            canvas.restoreToCount(save)
            y += thumbH + pad
        }
        canvas.drawText(time, width / 2f, y + 16 * dp, timePaint)
        chapter?.takeIf { it.isNotEmpty() }?.let { canvas.drawText(ellipsize(it, chapterPaint, width - 2 * pad), width / 2f, y + 33 * dp, chapterPaint) }
    }

    private fun ellipsize(s: String, p: Paint, maxPx: Float): String {
        if (p.measureText(s) <= maxPx) return s
        var n = s.length
        while (n > 1 && p.measureText(s, 0, n) + p.measureText("…") > maxPx) n--
        return s.substring(0, n) + "…"
    }
}
