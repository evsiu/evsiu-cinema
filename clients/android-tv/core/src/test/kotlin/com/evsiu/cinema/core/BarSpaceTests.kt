package com.evsiu.cinema.core

import kotlin.test.Test
import kotlin.test.assertEquals

class BarSpaceTests {
    /** 23 Dec: the scrub preview reached 3 dp into the bar and Skip (a fixed 128 dp) sat on the title and the scrub line */
    @Test
    fun `everything above the bar clears it by the same gap, one row or two`() {
        val d = 2f
        val margin = 54 // 27 dp
        for (barHeight in listOf(302, 402, 520)) {
            assertEquals(24, BarSpace.above(barHeight, margin, d) - (barHeight + margin))
        }
    }
}
