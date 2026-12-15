package com.evsiu.cinema.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class LiveRetryTest {
    @Test
    fun noServerIsRetriedTwoSecondsApartForAboutAMinute() {
        assertEquals(500L, LiveRetry.delayMs(1, null, true, 0))
        assertEquals(LiveRetry.MAX_DELAY_MS, LiveRetry.delayMs(10, null, true, 0))
        assertEquals(LiveRetry.MAX_DELAY_MS, LiveRetry.delayMs(5, 502, false, 0))
        assertEquals(LiveRetry.MAX_DELAY_MS, LiveRetry.delayMs(5, 504, false, 0))
        val total = (1..LiveRetry.MAX_ERRORS).sumOf { LiveRetry.delayMs(it, null, true, 0) }
        assertTrue(total >= 55_000, "about a minute of retries, was $total")
        assertEquals(LiveRetry.NO_RETRY, LiveRetry.delayMs(LiveRetry.MAX_ERRORS + 1, null, true, 0))
    }

    @Test
    fun aRefusalEndsAtOnceSoRecoveryStartsANewSession() {
        assertEquals(LiveRetry.NO_RETRY, LiveRetry.delayMs(1, 401, false, 1000))
        assertEquals(LiveRetry.NO_RETRY, LiveRetry.delayMs(1, 403, false, 1000))
        assertEquals(1000L, LiveRetry.delayMs(1, 404, false, 1000)) // a piece or window blip keeps Media3's own retries
    }

    @Test
    fun everythingElseKeepsMediaDefaultsAndItsOldCount() {
        assertEquals(1000L, LiveRetry.delayMs(2, 503, false, 1000))
        assertEquals(1000L, LiveRetry.delayMs(3, null, false, 1000))
        assertEquals(LiveRetry.NO_RETRY, LiveRetry.delayMs(4, 503, false, 1000))
        assertEquals(LiveRetry.NO_RETRY, LiveRetry.delayMs(1, null, false, LiveRetry.NO_RETRY))
    }
}
