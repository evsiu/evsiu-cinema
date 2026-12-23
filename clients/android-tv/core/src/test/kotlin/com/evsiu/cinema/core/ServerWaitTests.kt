package com.evsiu.cinema.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class ServerWaitTests {
    @Test
    fun aRestartIsNoticedWithinSecondsAndAServerThatIsOffIsAskedCalmly() {
        val w = ServerWait()
        assertEquals(1_500L, w.failed())
        val quick = (1 until ServerWait.QUICK_LOOKS).map { w.next() }
        assertTrue(quick.all { it == 2_000L })
        assertEquals(10_000L, w.next())
        assertEquals(10_000L, w.next())
    }

    @Test
    fun aPageThatKeepsFailingWhileTheServerAnswersIsNotReloadedInALoop() {
        val w = ServerWait()
        val waits = (1..20).map { val ms = w.failed(); w.reopened(); ms }
        assertEquals(listOf(1_500L, 6_500L, 11_500L), waits.take(3))
        assertEquals(61_500L, waits.last())
        // "Try again", or a page that drew: quick again
        w.reset()
        assertEquals(1_500L, w.failed())
    }

    @Test
    fun aNewOutageStartsQuickAgain() {
        val w = ServerWait()
        w.failed(); w.reopened(); w.failed()
        assertEquals(1_500L, w.failed()) // not reopened by us in between
    }

    @Test
    fun onlyTheServersOwnAnswerCounts() {
        assertTrue(ServerWait.up(200))
        assertTrue(ServerWait.up(302))
        assertTrue(ServerWait.up(404)) // an older server without the health page
        for (s in listOf(-1, 500, 502, 503, 504)) assertFalse(ServerWait.up(s))
    }
}
