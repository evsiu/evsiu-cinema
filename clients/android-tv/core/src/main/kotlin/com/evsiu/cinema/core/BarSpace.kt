package com.evsiu.cinema.core

/** Where things that stand above the player bar go (the scrub preview, Skip, the up-next card, the lists): one gap, whatever the bar's height. */
object BarSpace {
    const val GAP_DP = 12

    /** their bottom margin in px: the bar's own height and bottom margin, then the gap */
    fun above(barHeight: Int, barMargin: Int, density: Float): Int = barHeight + barMargin + (GAP_DP * density).toInt()
}
