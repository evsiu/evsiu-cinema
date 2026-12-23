package com.evsiu.cinema.tv

import android.content.Context
import android.graphics.Canvas
import android.animation.ValueAnimator
import android.graphics.Paint
import android.graphics.RectF
import android.util.AttributeSet
import android.view.MotionEvent
import android.view.View
import com.evsiu.cinema.core.TapTracker

/**
 * The transport's progress line, drawn like the web player's: a thin well, buffered in a lighter line, played in ink,
 * and the D-pad cursor: while the bar has focus a single glass pill (a slim lit capsule, thin dark edge) stands on the
 * playhead, growing in when focus arrives; while scrubbing it follows the pending target and the played part follows it. Times are in milliseconds.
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

    /** chapter starts (ms), drawn as small notches in the bar */
    var chaptersMs: LongArray = LongArray(0)
        set(v) {
            field = v
            invalidate()
        }

    private val dp = resources.displayMetrics.density
    private val well = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0x33FFFFFF } // the web bar's track: white at 20 %
    private val buffered = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = context.getColor(R.color.ink2) and 0x80FFFFFF.toInt() }
    private val played = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = context.getColor(R.color.bar_fill) } // the web bar's .vp-fill
    private val thumbGap = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = context.getColor(R.color.cursor_gap) }
    private val thumbPill = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = context.getColor(R.color.ink) }
    private val r = RectF()

    /** 0 → 1 while the thumb grows in after the bar takes focus (and 1 → 0 when it leaves) */
    private var grow = 0f
    private var growAnim: ValueAnimator? = null

    /**
     * Touch: a tap or drag on the bar picks a position. Called with the position under the finger and `done = false` while the
     * finger is down, `done = true` when it lifts (commit the seek), and with `null` when the gesture is cancelled.
     * D-pad use is unchanged; this only runs when the screen is touched.
     */
    var onTouchScrub: ((ms: Long?, done: Boolean) -> Unit)? = null

    override fun onTouchEvent(e: MotionEvent): Boolean {
        val cb = onTouchScrub
        if (cb == null || durationMs <= 0L) return super.onTouchEvent(e)
        val at = { TapTracker.barPosition(e.x, paddingLeft.toFloat(), (width - paddingRight).toFloat(), durationMs) }
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                // a horizontal drag on the bar must not turn into a page gesture
                parent?.requestDisallowInterceptTouchEvent(true)
                cb(at(), false)
            }
            MotionEvent.ACTION_MOVE -> cb(at(), false)
            MotionEvent.ACTION_UP -> {
                cb(at(), true)
                performClick()
            }
            MotionEvent.ACTION_CANCEL -> cb(null, true)
            else -> return super.onTouchEvent(e)
        }
        return true
    }

    override fun performClick(): Boolean = super.performClick()

    private fun x(ms: Long): Float {
        val w = width - paddingLeft - paddingRight
        if (durationMs <= 0) return paddingLeft.toFloat()
        return paddingLeft + w * (ms.coerceIn(0L, durationMs).toFloat() / durationMs)
    }

    override fun onFocusChanged(gainFocus: Boolean, direction: Int, previouslyFocusedRect: android.graphics.Rect?) {
        super.onFocusChanged(gainFocus, direction, previouslyFocusedRect)
        growAnim?.cancel()
        val anim = ValueAnimator.ofFloat(grow, if (gainFocus) 1f else 0f)
        anim.duration = 140
        anim.addUpdateListener {
            grow = it.animatedValue as Float
            invalidate()
        }
        growAnim = anim
        anim.start()
        invalidate()
    }

    override fun onDetachedFromWindow() {
        growAnim?.cancel()
        super.onDetachedFromWindow()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        // the focused scrubber thickens (the web transport does the same on focus)
        val h = (if (isFocused) 5 else 4) * dp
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
        if (durationMs > 0) {
            for (c in chaptersMs) {
                if (c <= 0L || c >= durationMs) continue
                val cx = x(c)
                r.set(cx - dp, top, cx + dp, top + h)
                canvas.drawRect(r, thumbGap)
            }
        }
        if (grow > 0f || s != null) {
            // the cursor: ONE glass pill standing on the line (no ring, no dot, no accent colour); it grows in on focus
            // to the web head's focused size (.vp-head: 26 dp tall) and stays inside the view. Opaque fills only (TV GPUs).
            val t = if (s != null) 1f else grow
            val k = 0.6f + 0.4f * t
            val halfW = 4.5f * dp * k
            val halfH = 13f * dp * k
            // whole at both ends of the line (it was cut in half there)
            val edge = halfW + dp
            val tx = x(s ?: positionMs).coerceIn(edge, maxOf(edge, width - edge))
            r.set(tx - halfW - dp, cy - halfH - dp, tx + halfW + dp, cy + halfH + dp)
            canvas.drawRoundRect(r, halfW + dp, halfW + dp, thumbGap)
            r.set(tx - halfW, cy - halfH, tx + halfW, cy + halfH)
            canvas.drawRoundRect(r, halfW, halfW, thumbPill)
        }
    }
}
