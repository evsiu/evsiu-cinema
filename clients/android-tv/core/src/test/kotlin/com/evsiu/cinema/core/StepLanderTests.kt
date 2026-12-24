package com.evsiu.cinema.core

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class StepLanderTest {
    @Test
    fun onePressIntoALoadedPartLandsAtOnceAndOnlyOnce() {
        val s = StepLander()
        assertTrue(s.press(600_000, 610_000, 640_000))
        assertFalse(s.rest(610_000))
    }

    @Test
    fun morePressesAddUpAndLandWhenTheyStop() {
        val s = StepLander()
        assertTrue(s.press(600_000, 610_000, 640_000))
        assertFalse(s.press(610_000, 620_000, 640_000))
        assertTrue(s.rest(620_000))
        assertTrue(s.press(620_000, 630_000, 650_000), "a new row")
    }

    @Test
    fun aPartNotLoadedWaitsForTheLastPress() {
        val s = StepLander()
        assertFalse(s.press(600_000, 610_000, 605_000))
        assertFalse(s.press(600_000, 620_000, 605_000))
        assertTrue(s.rest(620_000))
    }

    @Test
    fun aShortStepBackLandsAtOnceALongOneWaits() {
        assertTrue(StepLander().press(600_000, 590_000, 600_000))
        assertFalse(StepLander().press(600_000, 0, 600_000))
    }

    @Test
    fun aRowLeftWithoutLandingStartsFresh() {
        val s = StepLander()
        s.press(600_000, 610_000, 640_000)
        s.rest(-1L)
        assertTrue(s.press(610_000, 620_000, 640_000))
    }
}
