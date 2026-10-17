package com.evsiu.cinema.tv

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.util.AttributeSet
import android.view.View

/**
 * The transport's progress line, drawn like the web player's: a thin well, buffered in a lighter line, played in ink,
 * and — while scrubbing with the D-pad — a seal-coloured target marker with the played part following it.
 * Times are in milliseconds.
 */
class ScrubBar @JvmOverloads constructor(context: Context, attrs: AttributeSet? = null) : View(context, attrs) {
    var durationMs: Long = 0
        set(v) {
            field = v
            invalidate()
        }
    var positionMs: Long = 0
        set(v) {
            field = v
            invalidate()
        }
    var bufferedMs: Long = 0
        set(v) {
            field = v
            invalidate()
        }

    /** pending scrub target (null when not scrubbing) */
    var scrubMs: Long? = null
        set(v) {
            field = v
            invalidate()
        }

    private val dp = resources.displayMetrics.density
    private val well = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = context.getColor(R.color.glass_line_a) and 0x40FFFFFF }
    private val buffered = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = context.getColor(R.color.ink2) and 0x80FFFFFF.toInt() }
    private val played = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = context.getColor(R.color.ink) }
    private val target = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = context.getColor(R.color.seal) }
    private val r = RectF()

    private fun x(ms: Long): Float {
        val w = width - paddingLeft - paddingRight
        if (durationMs <= 0) return paddingLeft.toFloat()
        return paddingLeft + w * (ms.coerceIn(0L, durationMs).toFloat() / durationMs)
    }

    override fun onFocusChanged(gainFocus: Boolean, direction: Int, previouslyFocusedRect: android.graphics.Rect?) {
        super.onFocusChanged(gainFocus, direction, previouslyFocusedRect)
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        // the focused scrubber thickens (the web transport does the same on focus)
        val h = (if (isFocused) 7 else 5) * dp
        val cy = height / 2f
        val top = cy - h / 2
        val rad = h / 2
        r.set(paddingLeft.toFloat(), top, (width - paddingRight).toFloat(), top + h)
        canvas.drawRoundRect(r, rad, rad, well)
        r.set(paddingLeft.toFloat(), top, x(bufferedMs), top + h)
        canvas.drawRoundRect(r, rad, rad, buffered)
        val s = scrubMs
        r.set(paddingLeft.toFloat(), top, x(s ?: positionMs), top + h)
        canvas.drawRoundRect(r, rad, rad, played)
        if (s != null) {
            val tx = x(s)
            r.set(tx - 2 * dp, cy - 8 * dp, tx + 2 * dp, cy + 8 * dp)
            canvas.drawRoundRect(r, 2 * dp, 2 * dp, target)
        }
    }
}
