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

    @Test
    fun aFreshStreamFindsThePiecesOfTheOldOne() {
        val a = "http://nas:8473/api/stream/tokA/videos/abc/hls1/main/12.mp4?PlaySessionId=1&runtimeTicks=5"
        val b = "http://nas:8473/api/stream/tokB/Videos/abc/hls1/main/12.mp4?PlaySessionId=2&runtimeTicks=5"
        assertEquals(Offline.pieceKey("d1", a), Offline.pieceKey("d1", b))
        assertFalse(Offline.pieceKey("d1", a) == Offline.pieceKey("d2", a))
        assertFalse(Offline.pieceKey("d1", a) == Offline.pieceKey("d1", a.replace("12.mp4", "13.mp4")))
        // a playlist names its own stream's token: each stream keeps its own
        assertFalse(Offline.pieceKey("d1", "http://n/api/stream/tokA/main.m3u8?x=1") == Offline.pieceKey("d1", "http://n/api/stream/tokB/main.m3u8?x=1"))
        assertEquals(
            Offline.pieceKey("d1", "http://n/api/stream/tokA/Videos/abc/stream?static=true&playSessionId=1"),
            Offline.pieceKey("d1", "http://n/api/stream/tokB/Videos/abc/stream?static=true&playSessionId=2"),
        )
        assertTrue(Offline.pieceKey("d1", a).startsWith(Offline.prefix("d1")))
    }

    @Test
    fun bytesNoCopyOwnsAreFound() {
        val keyed = copy().copy(id = "k", keyed = true)
        val keys = listOf("dl/k/a", "dl/gone/a", "http://nas/old.ts")
        assertEquals(listOf("dl/gone/a", "http://nas/old.ts"), Offline.orphanKeys(keys, listOf(keyed)))
        // a copy from before keys files its bytes by address: they stay while there is one
        assertEquals(listOf("dl/gone/a"), Offline.orphanKeys(keys, listOf(keyed, copy())))
    }

    @Test
    fun theNewerSpotWins() {
        val local = copy().copy(positionSec = 900.0, positionAt = 50L)
        assertEquals(900.0, Offline.merge(local, copy().copy(positionSec = 100.0, positionAt = 40L)).positionSec)
        assertEquals(100.0, Offline.merge(local, copy().copy(positionSec = 100.0, positionAt = 60L)).positionSec)
        assertEquals(0.0, Offline.merge(local, copy().copy(positionSec = 0.0, positionAt = 60L)).positionSec)
        // an older web app sends no time: as before
        assertEquals(100.0, Offline.merge(local, copy().copy(positionSec = 100.0)).positionSec)
        assertEquals(900.0, Offline.merge(local, copy()).positionSec)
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

    @Test
    fun savedSubtitlesAndTracksCanBePicked() {
        val hls = OfflineCopy("d1", "t1", null, "Film", null, "http://nas/main.m3u8", 3000.0, 10L, 48, subs = listOf(OfflineSub("English", "eng", "sub0.vtt", 4), OfflineSub("Old", "fre", "sub1.vtt")))
        val s = PlaySpec.parse(OfflineCopy.fromJson(Json.parse(Json.stringify(hls.toJson())).obj())!!.playSpecJson())
        assertEquals(listOf(4, 1), s.subtitleTracks.map { it.index })
        assertTrue(s.subtitleTracks.all { SubtitlePick.sideLoaded(it) })
        assertEquals(-1, s.subtitleIndex)
        assertNull(s.audioIndex)
        // the file itself: every track it has, and the sound it was asked for in
        val m = Json.parse("""{"id":"d2","url":"http://nas/api/stream/t/Videos/a/stream?static=true","expiresAt":10,"audioIndex":2,
            "audioTracks":[{"index":1,"label":"Italiano","language":"ita","isDefault":true},{"index":2,"label":"English","language":"eng"}],
            "subtitleTracks":[{"index":3,"label":"English","language":"eng","format":"vtt"},{"index":4,"label":"English (Blu-ray)","language":"eng","format":"pgs"}]}""").obj()
        val f = OfflineCopy.fromJson(m)!!
        val p = PlaySpec.parse(OfflineCopy.fromJson(Json.parse(Json.stringify(f.toJson())).obj())!!.playSpecJson())
        assertFalse(p.isHls)
        assertEquals(2, p.audioIndex)
        assertEquals(listOf(1, 2), p.audioTracks.map { it.index })
        assertFalse(SubtitlePick.sideLoaded(p.subtitleTracks[1]))
        assertEquals("eng" to 1, SubtitlePick.ordinalInLanguage(p.subtitleTracks, 4) ?: SubtitlePick.embeddedOrdinal(p.subtitleTracks, 4))
    }
}
