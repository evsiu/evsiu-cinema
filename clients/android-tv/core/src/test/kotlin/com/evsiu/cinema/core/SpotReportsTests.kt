package com.evsiu.cinema.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class SpotReportsTest {
    private fun spec(extra: String = "") = PlaySpec.parse("""{"url":"http://box/v","itemId":"i1","mediaSourceId":"m1","playSessionId":"p1","durationSec":6000$extra}""")
    private val spot = Spot("http://box", "sess", "i1", "m1", "p1", 2322.5, PlayerEvents.STOP, 1000L, 6000.0, 5700.0)

    @Test fun aFilmsPlaceIsKept() {
        assertTrue(Spot.keeps(spec(), PlayerEvents.PROGRESS, 40.0))
        assertTrue(Spot.keeps(spec(), PlayerEvents.STOP, 40.0))
        assertFalse(Spot.keeps(spec(), PlayerEvents.START, 40.0))
        assertFalse(Spot.keeps(spec(), PlayerEvents.STOP, 0.2)) // a player that never got going must not say "at the start"
    }

    @Test fun liveSavedCopiesAndTestsAreNot() {
        assertFalse(Spot.keeps(spec(""","live":{"channelId":"c"}"""), PlayerEvents.STOP, 40.0))
        assertFalse(Spot.keeps(spec(""","offline":"abc123"""" ), PlayerEvents.STOP, 40.0))
        assertFalse(Spot.keeps(spec(""","untracked":true"""), PlayerEvents.STOP, 40.0))
    }

    @Test fun theBodyIsTheServersReport() {
        val o = Json.parse(spot.body(2000L, true)).obj()!!
        assertEquals(2322.5, o.num("positionSec"))
        assertEquals("stop", o.str("event"))
        assertEquals("p1", o.str("playSessionId"))
        assertEquals(1000.0, o.num("at"))
        assertEquals(2000.0, o.num("sentAt"))
        assertEquals(true, o.bool("backup"))
        assertEquals(true, o.bool("queued"))
        assertFalse(spot.body(2000L, false).contains("queued"))
        assertFalse(spot.body(2000L, false).contains("sess")) // the sign-in goes in the header only
    }

    @Test fun keptAndReadBack() {
        assertEquals(spot, Spot.parse(spot.toJson()))
        assertNull(Spot.parse("{half a fi"))
        assertNull(Spot.parse("{}"))
    }

    @Test fun thePageGoesFirst() {
        val s = SpotSchedule()
        assertNull(s.delay("p1", PlayerEvents.PROGRESS, 0L))
        assertNull(s.delay("p1", PlayerEvents.PROGRESS, 20_000L))
        assertEquals(0L, s.delay("p1", PlayerEvents.PROGRESS, 30_000L))
        assertNull(s.delay("p1", PlayerEvents.PROGRESS, 40_000L))
        assertEquals(4_000L, s.delay("p1", PlayerEvents.STOP, 41_000L))
        assertNull(s.delay("p2", PlayerEvents.PROGRESS, 90_000L)) // the next film counts from its own start
    }
}
