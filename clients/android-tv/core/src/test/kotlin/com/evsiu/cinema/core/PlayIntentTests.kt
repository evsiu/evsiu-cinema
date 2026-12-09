package com.evsiu.cinema.core

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class PlayIntentTest {
    @Test
    fun `a rebuffer after pressing play keeps the Pause icon and a press pauses`() {
        assertTrue(PlayIntent.showsPause(true, PlayIntent.STATE_BUFFERING))
        assertTrue(PlayIntent.toggleWantsPause(true, PlayIntent.STATE_BUFFERING))
        assertTrue(PlayIntent.showsPause(true, PlayIntent.STATE_READY))
    }

    @Test
    fun `paused, ended or stopped shows Play and a press plays`() {
        assertFalse(PlayIntent.showsPause(false, PlayIntent.STATE_READY))
        assertFalse(PlayIntent.showsPause(false, PlayIntent.STATE_BUFFERING))
        assertFalse(PlayIntent.showsPause(true, PlayIntent.STATE_ENDED))
        assertFalse(PlayIntent.showsPause(true, PlayIntent.STATE_IDLE))
        assertFalse(PlayIntent.toggleWantsPause(false, PlayIntent.STATE_READY))
    }

    @Test
    fun `the numbers match Media3 Player STATE constants`() {
        assertTrue(PlayIntent.STATE_IDLE == 1 && PlayIntent.STATE_BUFFERING == 2 && PlayIntent.STATE_READY == 3 && PlayIntent.STATE_ENDED == 4)
    }
}
