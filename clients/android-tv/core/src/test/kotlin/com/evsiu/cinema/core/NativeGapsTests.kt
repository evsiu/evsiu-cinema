package com.evsiu.cinema.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class SwipeAdjustTest {
    @Test
    fun axisNeedsASlopAndAClearlyVerticalDrag() {
        assertEquals(SwipeAdjust.Axis.NONE, SwipeAdjust.axis(3f, 4f, 8f))
        assertEquals(SwipeAdjust.Axis.VERTICAL, SwipeAdjust.axis(2f, 20f, 8f))
        assertEquals(SwipeAdjust.Axis.HORIZONTAL, SwipeAdjust.axis(20f, 18f, 8f))
    }

    @Test
    fun leftHalfAndRightHalf() {
        assertEquals(SwipeAdjust.Side.LEFT, SwipeAdjust.side(100f, 1000f))
        assertEquals(SwipeAdjust.Side.RIGHT, SwipeAdjust.side(500f, 1000f))
    }

    @Test
    fun draggingUpRaisesAndIsClamped() {
        assertEquals(0.5f, SwipeAdjust.level(0.5f, 0f, 1000f))
        assertTrue(SwipeAdjust.level(0.5f, -300f, 1000f) > 0.5f)
        assertTrue(SwipeAdjust.level(0.5f, 300f, 1000f) < 0.5f)
        assertEquals(1f, SwipeAdjust.level(0.9f, -900f, 1000f))
        assertEquals(0f, SwipeAdjust.level(0.1f, 900f, 1000f))
        assertEquals(0.4f, SwipeAdjust.level(0.4f, -50f, 0f), "no height: unchanged")
    }

    @Test
    fun brightnessNeverBlackAndVolumeSteps() {
        assertEquals(0.02f, SwipeAdjust.brightness(0f))
        assertEquals(8, SwipeAdjust.volumeStep(0.5f, 15))
        assertEquals(0, SwipeAdjust.volumeStep(-1f, 15))
        assertEquals(15, SwipeAdjust.volumeStep(2f, 15))
        assertEquals(60, SwipeAdjust.percent(0.6f))
    }
}

class PipTest {
    @Test
    fun aspectIsClampedToWhatAndroidAccepts() {
        assertEquals(16 to 9, Pip.aspect(0, 0))
        assertEquals(1778 to 1000, Pip.aspect(1920, 1080))
        assertEquals(2390 to 1000, Pip.aspect(4000, 1000), "ultra-wide is clamped to 2.39")
        assertEquals(418 to 1000, Pip.aspect(100, 1000), "tall is clamped to 1:2.39")
    }

    @Test
    fun onlyTouchDevicesEnterOnHomeWhilePlaying() {
        assertTrue(Pip.shouldEnter(true, true, true, false, false))
        assertFalse(Pip.shouldEnter(false, true, true, false, false), "Fire OS without PiP")
        assertFalse(Pip.shouldEnter(true, false, true, false, false), "TV: Home keeps stopping the stream")
        assertFalse(Pip.shouldEnter(true, true, false, false, false))
        assertFalse(Pip.shouldEnter(true, true, true, true, false))
    }
}

class SleepTimerTest {
    @Test
    fun timerFiresOnceAndTurnsOff() {
        val s = SleepTimer()
        assertFalse(s.armed)
        s.startTimer(1_000, 15)
        assertTrue(s.armed)
        assertFalse(s.due(1_000 + 14 * 60_000))
        assertTrue(s.due(1_000 + 15 * 60_000))
        assertFalse(s.armed)
        assertFalse(s.due(1_000 + 16 * 60_000))
    }

    @Test
    fun pillAndEndOfEpisode() {
        val s = SleepTimer()
        s.startTimer(0, 30)
        assertEquals("Sleep in 29:59", s.pill(1_000, false))
        s.endOfEpisode()
        assertTrue(s.atEnd)
        assertFalse(s.due(Long.MAX_VALUE / 2), "end-of-episode never fires by the clock")
        assertEquals("Sleep at end of movie", s.pill(0, true))
        assertEquals("Sleep at end of episode", s.pill(0, false))
        s.off()
        assertEquals("", s.pill(0, false))
        assertEquals(listOf(15, 30, 60), SleepTimer.MINUTES)
    }
}

class AudioFxTest {
    @Test
    fun availabilityNeedsApi28AndDecodedAudio() {
        assertFalse(AudioFx.availability(27, false).ok)
        assertFalse(AudioFx.availability(34, true).ok)
        assertNotNull(AudioFx.availability(34, true).reason)
        assertTrue(AudioFx.availability(28, false).ok)
    }

    @Test
    fun planMirrorsTheWebGraph() {
        assertNull(AudioFx.plan(false, false))
        val d = assertNotNull(AudioFx.plan(true, false))
        assertEquals(4, d.preEq.size)
        assertNull(d.limiter)
        assertEquals(6f, d.preEq[2].gainDb)
        val n = assertNotNull(AudioFx.plan(false, true))
        assertTrue(n.preEq.isEmpty())
        val lim = assertNotNull(n.limiter)
        assertEquals(-30f, lim.thresholdDb)
        assertEquals(10f, lim.ratio)
    }

    @Test
    fun liveOnATvGetsTheWebBoost() {
        assertEquals(0f, AudioFx.liveBoostDb(live = false, tv = true))
        assertEquals(0f, AudioFx.liveBoostDb(live = true, tv = false))
        assertEquals(4.6f, AudioFx.liveBoostDb(live = true, tv = true))
        assertNull(AudioFx.plan(false, false, 0f))
        val b = assertNotNull(AudioFx.plan(false, false, 4.6f))
        val lim = assertNotNull(b.limiter)
        assertEquals(-10f, lim.thresholdDb)
        assertEquals(3f, lim.ratio)
        assertEquals(4.6f, lim.postGainDb)
        val nb = assertNotNull(AudioFx.plan(false, true, 4.6f))
        assertEquals(4f + 4.6f, assertNotNull(nb.limiter).postGainDb)
    }
}

class CaptionLabelTest {
    @Test
    fun ceaTracksGetReadableNames() {
        assertEquals("Captions CC1", CaptionLabel.of(null, null, "application/cea-608", null, 1, 0))
        assertEquals("Captions CC1 · EN", CaptionLabel.of(null, "en", "application/x-media3-cues", "application/cea-608", 1, 0))
        assertEquals("Captions (708 service 2)", CaptionLabel.of(null, "und", "application/cea-708", null, 2, 0))
        assertEquals("Captions CC3", CaptionLabel.of(null, null, "application/cea-608", null, -1, 2))
        assertTrue(CaptionLabel.isCea("application/x-media3-cues", "application/cea-708"))
        assertFalse(CaptionLabel.isCea("text/vtt", null))
    }

    @Test
    fun namedTracksKeepTheirName() {
        assertEquals("English", CaptionLabel.of("English", "en", "text/vtt", null, -1, 0))
        assertEquals("Subtitles 2", CaptionLabel.of(null, null, "text/vtt", null, -1, 1))
        assertEquals("FR", CaptionLabel.of(null, "fr", "text/vtt", null, -1, 0))
    }
}

class StartOverTest {
    @Test
    fun seeksToTheProgrammeStartInsideTheWindow() {
        // window of 10 min, programme started 6 min ago, viewer at live (window end)
        val r = assertNotNull(LiveShift.startOver(wallMs = 1_000_000, programStartMs = 1_000_000 - 360_000, windowMs = 600_000, positionMs = 585_000))
        assertTrue(r.exact)
        assertEquals(240_000L, r.targetMs)
    }

    @Test
    fun aProgrammeOlderThanTheWindowRestartsFromTheWindowStart() {
        val r = assertNotNull(LiveShift.startOver(1_000_000, 1_000_000 - 3_600_000, 600_000, 585_000))
        assertFalse(r.exact)
        assertEquals(0L, r.targetMs)
    }

    @Test
    fun nothingWithoutAWindowOrWhenAlreadyThere() {
        assertNull(LiveShift.startOver(1_000_000, 900_000, 10_000, 5_000), "window too short")
        assertNull(LiveShift.startOver(1_000_000, 1_000_000 - 3_600_000, 600_000, 1_000), "already at the window start")
    }
}

class GuideRefreshTest {
    @Test
    fun asksEveryMinuteAndAtTheProgrammeBoundary() {
        val g = GuideRefresh()
        assertFalse(g.due(0, 1_000, 5_000_000), "first call arms the clock")
        assertFalse(g.due(59_000, 60_000, 5_000_000))
        assertTrue(g.due(60_000, 61_000, 5_000_000))
        g.asked(60_000)
        assertFalse(g.due(70_000, 71_000, 70_500), "programme ended but asked 10 s ago")
        assertTrue(g.due(76_000, 77_000, 70_500), "programme ended and the gap passed")
        g.asked(76_000)
        assertFalse(g.due(80_000, 81_000, null))
    }
}

class LiveUpdateTest {
    @Test
    fun parsesGuideAndRecordAnswers() {
        val g = LiveUpdate.parse("""{"type":"guide","channelId":"c1","now":{"id":"p1","title":"News","startMs":1000,"endMs":2000,"timerId":"t9"},"next":{"title":"Sport","startMs":2000,"endMs":3000}}""")
        val guide = g as LiveUpdate.Guide
        assertEquals("c1", guide.channelId)
        assertEquals("p1", guide.now?.id)
        assertEquals("t9", guide.now?.timerId)
        assertNull(guide.next?.id)
        val r = LiveUpdate.parse("""{"type":"record","programId":"p1","ok":true,"recording":true,"timerId":"t9","message":"Recording News"}""") as LiveUpdate.RecordResult
        assertTrue(r.recording)
        assertEquals("Recording News", r.message)
        val f = LiveUpdate.parse("""{"type":"favorite","channelId":"jf-c1","ok":true,"favorite":true,"message":"Added to favorites"}""") as LiveUpdate.FavoriteResult
        assertEquals("jf-c1", f.channelId)
        assertTrue(f.favorite)
        val off = LiveUpdate.parse("""{"type":"favorite","channelId":"jf-c1","ok":false}""") as LiveUpdate.FavoriteResult
        assertFalse(off.ok)
        assertFalse(off.favorite)
        assertNull(LiveUpdate.parse("""{"type":"favorite"}"""))
        assertNull(LiveUpdate.parse("not json"))
        assertNull(LiveUpdate.parse("""{"type":"other"}"""))
    }
}

class SubtitleEmbeddedPickTest {
    private fun t(i: Int, lang: String, url: String?, fmt: String?) = TrackSpec(i, "", lang, null, false, url, fmt)

    @Test
    fun pgsTracksWithAUrlStillResolveToTheContainersNthTrack() {
        val tracks = listOf(t(2, "eng", "u2", "vtt"), t(3, "eng", "u3", "pgs"), t(4, "fre", "u4", "pgs"), t(5, "eng", "u5", "pgs"))
        assertEquals("eng" to 1, SubtitlePick.embeddedOrdinal(tracks, 3))
        assertEquals("eng" to 2, SubtitlePick.embeddedOrdinal(tracks, 5))
        assertEquals("fre" to 0, SubtitlePick.embeddedOrdinal(tracks, 4))
        assertNull(SubtitlePick.embeddedOrdinal(tracks, 99))
        assertTrue(SubtitlePick.sideLoaded(tracks[0]))
        assertFalse(SubtitlePick.sideLoaded(tracks[1]), "bitmap subtitles are read from the container")
    }
}
