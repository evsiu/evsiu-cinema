package com.evsiu.cinema.core

import kotlin.test.Test
import kotlin.test.assertEquals

class FrozenPictureTest {
    @Test
    fun `frames moving with the clock is fine`() {
        val f = FrozenPicture()
        for (i in 0 until 20) assertEquals(FrozenPicture.Step.NONE, f.update(i * 500L, 100L + i * 12, i * 500L, true))
    }

    @Test
    fun `the clock runs 2,5 s on a still picture - re-seek, then a stall on the third`() {
        val f = FrozenPicture()
        assertEquals(FrozenPicture.Step.NONE, f.update(0, 500, 0, true))
        assertEquals(FrozenPicture.Step.NONE, f.update(2_000, 500, 2_000, true))
        assertEquals(FrozenPicture.Step.RESEEK, f.update(2_600, 500, 2_600, true))
        // within the cooldown nothing more
        assertEquals(FrozenPicture.Step.NONE, f.update(8_000, 500, 8_000, true))
        assertEquals(FrozenPicture.Step.RESEEK, f.update(13_000, 500, 13_000, true))
        assertEquals(FrozenPicture.Step.STALL, f.update(24_000, 500, 24_000, true))
    }

    @Test
    fun `paused, unknown counts and tunneled playback never trigger`() {
        val f = FrozenPicture()
        for (i in 0 until 20) {
            assertEquals(FrozenPicture.Step.NONE, f.update(i * 1_000L, 500, i * 1_000L, false))
            assertEquals(FrozenPicture.Step.NONE, f.update(i * 1_000L, null, i * 1_000L, true))
            assertEquals(FrozenPicture.Step.NONE, f.update(i * 1_000L, 0, i * 1_000L, true))
        }
    }

    @Test
    fun `a seek back restarts the measurement`() {
        val f = FrozenPicture()
        f.update(0, 500, 60_000, true)
        assertEquals(FrozenPicture.Step.NONE, f.update(3_000, 500, 1_000, true))
        assertEquals(FrozenPicture.Step.NONE, f.update(4_000, 500, 2_000, true))
    }
}
