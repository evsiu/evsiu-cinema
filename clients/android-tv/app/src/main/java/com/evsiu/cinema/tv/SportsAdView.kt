package com.evsiu.cinema.tv

import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.provider.Settings
import android.util.AttributeSet
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.animation.DecelerateInterpolator
import android.view.animation.LinearInterpolator
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import com.evsiu.cinema.core.BannerVariant
import com.evsiu.cinema.core.SRect
import com.evsiu.cinema.core.SportsFrame
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * The broadcast-style parts drawn over a sports ad (web `SportsAdChrome` + the `.sa-*` rules of app.css): the corner "AD" tile, the
 * lower-third ("Brought to you by <sponsor>"), the banner strip and the stinger that wipes over the cut into a creative. WHERE each goes, and
 * WHEN each is in, is decided by core/SportsAds.kt ([SportsFrame], unit-tested); this class only applies it. Only `alpha` and `translation`
 * ever animate (hardware layers, no layout animation): a Fire TV Stick has no budget for more. The parts are siblings above the ad window,
 * inside the safe area the layout calculator returned, and never over a mark of the channel.
 *
 * L-bar (the channel's picture squeezed into a corner) is NOT drawn here: see `SportsAds.NATIVE_CAN_SQUEEZE` and `PlayerActivity.applySqueeze`.
 */
class SportsAdView @JvmOverloads constructor(context: Context, attrs: AttributeSet? = null) : FrameLayout(context, attrs) {
    private val bug = TextView(context)
    private val ltBar = View(context)
    private val ltSmall = TextView(context)
    private val ltName = TextView(context)
    private val lowerThird = LinearLayout(context)
    private val bnName = TextView(context)
    private val bnSide = TextView(context)
    private val bnEdge = View(context)
    private val banner = FrameLayout(context)
    private val stingerText = TextView(context)
    private val stingerEdge = View(context)
    private val stinger = FrameLayout(context)

    private var ltOn = false
    private var bnOn = false
    private var variant = BannerVariant.SLIDE
    private var ltRect: SRect? = null
    private var bnRect: SRect? = null
    private var bugRect: SRect? = null
    private var stingerRun: Runnable? = null
    private val still: Boolean

    init {
        // (a viewer who turned animations off gets the parts without motion, as `prefers-reduced-motion` does on the web)
        still = try {
            Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
        } catch (_: RuntimeException) {
            false
        }
        isClickable = false
        isFocusable = false
        clipChildren = true

        bug.text = "AD"
        bug.gravity = Gravity.CENTER
        bug.setTextColor(GOLD)
        bug.typeface = Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD)
        bug.letterSpacing = 0.08f
        bug.includeFontPadding = false

        ltBar.setBackgroundColor(GOLD)
        ltSmall.text = "BROUGHT TO YOU BY"
        ltSmall.setTextColor(GOLD)
        ltSmall.typeface = Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD)
        ltSmall.letterSpacing = 0.12f
        ltSmall.includeFontPadding = false
        ltName.setTextColor(Color.WHITE)
        ltName.typeface = Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD)
        ltName.maxLines = 1
        ltName.ellipsize = android.text.TextUtils.TruncateAt.END
        ltName.includeFontPadding = false
        val col = LinearLayout(context)
        col.orientation = LinearLayout.VERTICAL
        col.gravity = Gravity.CENTER_VERTICAL
        col.addView(ltSmall, LinearLayout.LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
        col.addView(ltName, LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
        lowerThird.orientation = LinearLayout.HORIZONTAL
        lowerThird.background = GradientDrawable(GradientDrawable.Orientation.LEFT_RIGHT, intArrayOf(0xE60A0C12.toInt(), 0x9E0A0C12.toInt()))
        lowerThird.addView(ltBar, LinearLayout.LayoutParams(dp(4), LayoutParams.MATCH_PARENT))
        lowerThird.addView(col, LinearLayout.LayoutParams(0, LayoutParams.MATCH_PARENT, 1f))

        bnName.setTextColor(Color.WHITE)
        bnName.typeface = Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD)
        bnName.maxLines = 1
        bnName.ellipsize = android.text.TextUtils.TruncateAt.END
        bnName.includeFontPadding = false
        bnSide.setTextColor(0xCCFFFFFF.toInt())
        bnSide.maxLines = 1
        bnSide.includeFontPadding = false
        bnEdge.setBackgroundColor(GOLD)
        banner.background = GradientDrawable(GradientDrawable.Orientation.LEFT_RIGHT, intArrayOf(0xFF1B2338.toInt(), 0xFF0D1220.toInt()))
        val row = LinearLayout(context)
        row.orientation = LinearLayout.HORIZONTAL
        row.gravity = Gravity.CENTER_VERTICAL
        row.addView(bnName, LinearLayout.LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
        row.addView(bnSide, LinearLayout.LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
        banner.addView(row, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
        banner.addView(bnEdge, LayoutParams(LayoutParams.MATCH_PARENT, dp(2), Gravity.TOP))

        stingerText.setTextColor(Color.WHITE)
        stingerText.typeface = Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD)
        stingerText.letterSpacing = 0.06f
        stingerText.gravity = Gravity.CENTER
        stinger.setBackgroundColor(0xFF10131C.toInt())
        stinger.addView(stingerEdge, LayoutParams(1, LayoutParams.MATCH_PARENT, Gravity.START))
        stinger.addView(stingerText, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT, Gravity.CENTER))
        stingerEdge.setBackgroundColor(GOLD)

        for (v in listOf(bug, lowerThird, banner, stinger)) {
            v.visibility = View.GONE
            addView(v, LayoutParams(1, 1))
        }
    }

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density).roundToInt()

    private fun px(v: View, r: SRect) {
        val lp = (v.layoutParams as? LayoutParams) ?: LayoutParams(1, 1)
        lp.width = max(1, r.w.roundToInt())
        lp.height = max(1, r.h.roundToInt())
        lp.leftMargin = r.x.roundToInt()
        lp.topMargin = r.y.roundToInt()
        lp.gravity = Gravity.TOP or Gravity.START
        v.layoutParams = lp
    }

    private fun size(v: TextView, px: Double) = v.setTextSize(TypedValue.COMPLEX_UNIT_PX, px.toFloat())

    /** a creative starts: the parts go out, and the stinger wipes over the cut when the script has one ([stingerMs]) */
    fun startCreative(sponsor: String, stingerMs: Int?) {
        ltOn = false
        bnOn = false
        // (the next apply parks them again, on the side this creative's banner style comes from)
        ltRect = null
        bnRect = null
        for (v in listOf(lowerThird, banner)) {
            v.animate().cancel()
            v.alpha = 0f
        }
        ltName.text = sponsor
        bnName.text = sponsor
        runStinger(sponsor, stingerMs)
    }

    private fun runStinger(sponsor: String, ms: Int?) {
        stingerRun?.let { removeCallbacks(it) }
        stingerRun = null
        stinger.animate().cancel()
        if (ms == null || still || width <= 0) {
            stinger.visibility = View.GONE
            return
        }
        stingerText.text = sponsor.uppercase()
        size(stingerText, max(18.0, height * 0.045))
        px(stinger, SRect(0.0, 0.0, width.toDouble(), height.toDouble()))
        // (the gold edge of the web's gradient: 70 % to 76 % of the width)
        val edge = stingerEdge.layoutParams as? LayoutParams
        if (edge != null) {
            edge.width = max(1, (width * 0.06).roundToInt())
            edge.leftMargin = (width * 0.7).roundToInt()
            stingerEdge.layoutParams = edge
        }
        val w = width.toFloat()
        stinger.translationX = -w * 1.1f
        stinger.visibility = View.VISIBLE
        // (the web keyframes: in 0-40 %, held to 62 %, out to 100 %; translation only)
        val tIn = (ms * 0.4).toLong()
        val tHold = (ms * 0.22).toLong()
        val tOut = (ms * 0.38).toLong()
        stinger.animate().translationX(0f).setDuration(tIn).setInterpolator(DecelerateInterpolator()).withLayer().withEndAction {
            val out = Runnable {
                stinger.animate().translationX(w * 1.1f).setDuration(tOut).setInterpolator(LinearInterpolator()).withLayer().withEndAction {
                    stinger.visibility = View.GONE
                }.start()
            }
            stingerRun = out
            postDelayed(out, tHold)
        }.start()
    }

    /**
     * Apply what the calculator decided for the creative on screen: positions (only when they changed), and the on / off state of each part
     * (a change runs its slide / fade). [foot] = "Back to live in 0:42", shown at the right of the banner instead of "Sponsor" when given.
     */
    fun apply(f: SportsFrame, sponsor: String, foot: String?) {
        variant = f.variant
        val out = f.out
        val bg = out.bug
        if (f.bugOn && bg != null) {
            if (bugRect != bg) {
                bugRect = bg
                px(bug, bg)
                size(bug, bg.h * 0.36)
                val d = GradientDrawable()
                d.cornerRadius = (bg.w * 0.22).toFloat()
                d.setColor(0x9E080A10.toInt())
                d.setStroke(max(1, dp(1)), 0x99FFD27A.toInt())
                bug.background = d
            }
            bug.visibility = View.VISIBLE
        } else {
            bug.visibility = View.GONE
            bugRect = null
        }
        val lt = out.lowerThird
        if (lt != null) {
            if (ltRect != lt) {
                ltRect = lt
                px(lowerThird, lt)
                ltName.text = sponsor
                size(ltSmall, lt.h * 0.17)
                size(ltName, lt.h * 0.3)
                lowerThird.setPadding(0, 0, 0, 0)
                (ltSmall.parent as? View)?.setPadding(dp(18), 0, dp(8), 0)
                if (!ltOn) rest(lowerThird, 'L')
            }
            if (f.lowerThirdOn != ltOn) {
                ltOn = f.lowerThirdOn
                slide(lowerThird, ltOn, 'L')
            }
        } else if (ltRect != null) {
            ltRect = null
            lowerThird.animate().cancel()
            lowerThird.visibility = View.GONE
            ltOn = false
        }
        val bn = out.banner
        if (bn != null && f.script.banner != null) {
            val side = foot ?: "Sponsor"
            if (bnSide.text.toString() != side) bnSide.text = side
            if (bnRect != bn) {
                bnRect = bn
                px(banner, bn)
                bnName.text = sponsor
                size(bnName, bn.h * 0.33)
                size(bnSide, bn.h * 0.26)
                banner.setPadding(dp(22), 0, dp(22), 0)
                if (!bnOn) rest(banner, edge())
            }
            if (f.bannerOn != bnOn) {
                bnOn = f.bannerOn
                slide(banner, bnOn, edge())
            }
        } else if (bnRect != null) {
            bnRect = null
            banner.animate().cancel()
            banner.visibility = View.GONE
            bnOn = false
        }
    }

    /** which side the banner comes from (the banner style rotates: slide from the left, sweep from the right, rise from below) */
    private fun edge(): Char = when (variant) {
        BannerVariant.SLIDE -> 'L'
        BannerVariant.SWEEP -> 'R'
        BannerVariant.RISE -> 'B'
    }

    /** the parked position of a part that is out: off to its side (translate -110 % for the lower-third, 100 % for the banner), transparent */
    private fun rest(v: View, side: Char) {
        v.animate().cancel()
        v.alpha = 0f
        v.translationX = when (side) {
            'L' -> -v.layoutParams.width * (if (v === lowerThird) 1.1f else 1f)
            'R' -> v.layoutParams.width.toFloat()
            else -> 0f
        }
        v.translationY = if (side == 'B') v.layoutParams.height.toFloat() else 0f
        v.visibility = View.VISIBLE
    }

    private fun slide(v: View, on: Boolean, side: Char) {
        v.visibility = View.VISIBLE
        val a = v.animate()
        a.cancel()
        if (still) {
            if (on) {
                v.translationX = 0f
                v.translationY = 0f
                v.alpha = 1f
            } else rest(v, side)
            return
        }
        if (on) {
            a.translationX(0f).translationY(0f).alpha(1f).setDuration(if (v === lowerThird) 350L else 400L)
        } else {
            val w = v.layoutParams.width.toFloat()
            val h = v.layoutParams.height.toFloat()
            a.translationX(when (side) { 'L' -> -w * (if (v === lowerThird) 1.1f else 1f); 'R' -> w; else -> 0f })
                .translationY(if (side == 'B') h else 0f).alpha(0f).setDuration(300L)
        }
        a.setInterpolator(DecelerateInterpolator()).withLayer().start()
    }

    /** the break is over: everything goes at once (the channel is back this very moment) */
    fun clear() {
        stingerRun?.let { removeCallbacks(it) }
        stingerRun = null
        for (v in listOf(bug, lowerThird, banner, stinger)) {
            v.animate().cancel()
            v.visibility = View.GONE
        }
        ltOn = false
        bnOn = false
        ltRect = null
        bnRect = null
        bugRect = null
    }

    private companion object {
        const val GOLD = 0xFFFFD27A.toInt()
    }
}
