package com.evsiu.cinema.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class SittingTest {
    @Test
    fun speedStaysForTheShowAndNeverReachesAnotherTitleOrLive() {
        val s = Sitting()
        assertEquals(1f, s.speedFor("show", false))
        s.setSpeed("show", 1.5f)
        assertEquals(1.5f, s.speedFor("show", false), "the next episode")
        assertEquals(1f, s.speedFor("film", false))
        assertEquals(1f, s.speedFor("show", true))
        assertEquals(1f, s.speedFor("", false))
    }

    @Test
    fun speedButtonGoesRound() {
        assertEquals(1.25f, Sitting.nextSpeed(1f))
        assertEquals(1f, Sitting.nextSpeed(0.75f))
    }

    @Test
    fun sleepTimerRunsOnAcrossEpisodes() {
        val s = Sitting()
        s.sleep.startTimer(0, 15)
        s.open("e2")
        assertTrue(s.sleep.armed)
        assertTrue(s.sleep.due(15 * 60_000))
    }

    @Test
    fun endOfEpisodeBelongsToItsEpisode() {
        val s = Sitting()
        s.sleepAtEnd("e1")
        s.open("e1")
        assertTrue(s.sleep.atEnd, "a reconnect of the same episode keeps it")
        s.open("e2")
        assertFalse(s.sleep.armed)
    }
}
