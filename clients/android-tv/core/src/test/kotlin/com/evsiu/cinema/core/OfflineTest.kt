package com.evsiu.cinema.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class OfflineTest {
    private val h = OfflineCopy.HOUR
    private val d = OfflineCopy.DAY
    private fun copy(expiresAt: Long = 14 * d, after: Int = 48) =
        OfflineCopy("d1", "t", null, "Film", null, "http://nas:8473/api/stream/x/master.m3u8", 6000.0, expiresAt, after)

    @Test
    fun firstPlayStartsTheShortClockAndNeverLengthens() {
        val p = copy().played(2 * d)
        assertEquals(2 * d + 48 * h, p.expiresAt)
        assertEquals(p, p.played(3 * d)) // later plays change nothing
        assertEquals(14 * d, copy().played(13 * d).expiresAt) // the save window ends sooner
        assertEquals(2 * d + 168 * h, copy(30 * d, 168).played(2 * d).expiresAt)
    }

    @Test
    fun linesAndExpiry() {
        assertEquals("Watch within 13 days", copy().remainingLine(d))
        assertEquals("Leaves in 2 days", copy().played(0).remainingLine(0))
        assertEquals("Expired", copy().remainingLine(14 * d))
        assertTrue(copy().expired(14 * d))
        assertFalse(copy().expired(14 * d - 1))
    }

    @Test
    fun jsonRoundTripAndRefusesUnsafeIds() {
        val c = copy().copy(subs = listOf(OfflineSub("English", "eng", "sub0.vtt")), positionSec = 120.0)
        assertEquals(listOf(c), Offline.parseList(Offline.stringify(listOf(c))))
        assertNull(OfflineCopy.fromJson(c.toJson() + ("id" to "../x")))
        assertNull(OfflineCopy.fromJson(c.toJson() + ("url" to "file:///etc/passwd")))
        assertEquals(emptyList(), OfflineCopy.fromJson(c.toJson() + ("subs" to listOf(mapOf("file" to "../a.vtt"))))!!.subs)
        assertEquals(emptyList(), Offline.parseList("not json"))
    }

    @Test
    fun sweepMergeStartAndSpace() {
        val (keep, drop) = Offline.sweep(listOf(copy(), copy(d).copy(id = "d2")), 2 * d)
        assertEquals(listOf("d1"), keep.map { it.id })
        assertEquals(listOf("d2"), drop.map { it.id })
        // played here offline, renewed copy from the server that has not heard yet: the earlier end stands
        val local = copy().played(d)
        val merged = Offline.merge(local, copy(30 * d))
        assertEquals(d + 48 * h, merged.expiresAt)
        assertEquals(d, merged.firstPlayedAt)
        assertEquals(0.0, copy().copy(positionSec = 20.0).startSec())
        assertEquals(600.0, copy().copy(positionSec = 600.0).startSec())
        assertEquals(0.0, copy().copy(positionSec = 5950.0).startSec())
        assertTrue(Offline.fits(1_000_000_000, 2_000_000_000, 8_000_000_000))
        assertFalse(Offline.fits(1_600_000_000, 2_000_000_000, 8_000_000_000))
    }
}

class OfflineSpecTest {
    @Test
    fun aSavedCopyBecomesAPlaySpecThatNamesIt() {
        val c = OfflineCopy("d1", "t1", "e1", "Show", "S1 · E2", "http://nas:8473/api/stream/x/master.m3u8", 3000.0, 10L, 48, positionSec = 600.0)
        val s = PlaySpec.parse(c.playSpecJson())
        assertEquals("d1", s.offlineId)
        assertEquals(600.0, s.startSec)
        assertEquals("offline-d1", s.playSessionId)
        assertTrue(s.isHls)
        assertNull(PlaySpec.parse(c.playSpecJson().replace("\"offline\":\"d1\"", "\"offline\":\"../d1\"")).offlineId)
    }
}
