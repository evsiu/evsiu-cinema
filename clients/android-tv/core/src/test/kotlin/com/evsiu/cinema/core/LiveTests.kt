package com.evsiu.cinema.core

import java.util.TimeZone
import kotlin.math.abs
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class LiveBufferTest {
    @Test
    fun `the live load control numbers are accepted by DefaultLoadControl and start sooner than its defaults`() {
        assertTrue(LiveBuffer.valid())
        assertTrue(LiveBuffer.PLAYBACK_START_MS < 2_500, "earlier than the Media3 default start (2500 ms)")
        assertTrue(LiveBuffer.AFTER_REBUFFER_MS >= 5_000, "a stall on live restarts on at least the default buffer")
    }
}

class LiveShiftTest {
    @Test
    fun `Start from beginning goes to the programme's real start by the stream's clock, and is not offered when it isn't kept`() {
        val ws = 1_797_310_792_000L // the window's first moment, 04:59:52Z (ESPN, 15 Dec)
        val so = LiveShift.startOver(ws + 30_000, ws, 210_000, 155_000, 150_000)
        assertNotNull(so)
        assertEquals(30_000L, so.targetMs)
        assertNull(LiveShift.startOver(ws - 30 * 60_000, ws, 210_000, 155_000, 150_000), "began long before anything was kept")
        assertNull(LiveShift.startOver(ws + 30_000, null, 210_000, 155_000, 150_000), "no clock: no guess")
        assertNull(LiveShift.startOver(ws + 30_000, ws, 210_000, 155_000, 31_000), "already there")
        assertNull(LiveShift.startOver(ws + 200_000, ws, 210_000, 155_000, 10_000), "after the live position")
    }

    private val span = LiveShift.Span(0, 60_000)

    @Test
    fun behindLiveIsMeasuredFromTheDefaultLivePosition() {
        assertEquals(0L, LiveShift.behindMs(45_000, 45_000))
        assertEquals(0L, LiveShift.behindMs(45_000, 50_000), "ahead of the default position is still live")
        assertEquals(30_000L, LiveShift.behindMs(45_000, 15_000))
        assertTrue(LiveShift.isLive(45_000, 37_001))
        assertFalse(LiveShift.isLive(45_000, 36_000), "more than 8 s behind shows Go live")
    }

    @Test
    fun seekIsClampedInsideTheServedWindow() {
        assertEquals(0L, LiveShift.clampSeek(-5_000, 60_000))
        assertEquals(59_000L, LiveShift.clampSeek(80_000, 60_000), "the newest second is not seekable (web: win.b - 1)")
        assertEquals(30_000L, LiveShift.clampSeek(30_000, 60_000))
        assertNull(LiveShift.clampSeek(1_000, 0), "no window yet: no seeking")
    }

    @Test
    fun resumeInPlaceWhileTheSpotIsInsideTheWindow() {
        assertNull(LiveShift.resumeTarget(20_000, span, emptyList()))
        assertNull(LiveShift.resumeTarget(1_500, span, emptyList()), "exactly at the margin is still inside")
    }

    @Test
    fun resumeRejoinsLiveWhenTheSpotExpiredAndNothingHeldReachesTheWindow() {
        // the paused spot fell behind the window start (window moved to 100..160 s)
        val moved = LiveShift.Span(100_000, 160_000)
        assertEquals(156_000L, LiveShift.resumeTarget(40_000, moved, listOf(LiveShift.Span(38_000, 60_000))), "4 s behind the newest segment")
        // what we hold reaches into the window: continues without a gap
        assertNull(LiveShift.resumeTarget(95_000, moved, listOf(LiveShift.Span(90_000, 101_000))))
        assertNull(LiveShift.resumeTarget(10_000, null, emptyList()), "unknown window: leave it alone")
    }

    @Test
    fun pauseTimeLeftCountsTheDataWeHold() {
        assertEquals(20, LiveShift.pauseTimeLeftSec(20_000, span, emptyList()))
        assertEquals(35, LiveShift.pauseTimeLeftSec(20_000, span, listOf(LiveShift.Span(18_000, 35_000))))
        assertNull(LiveShift.pauseTimeLeftSec(20_000, null, emptyList()))
    }

    @Test
    fun pauseNoteIsHonestAboutExpiry() {
        assertEquals("Paused, 12 s behind live", LiveShift.pauseNote(12.0, null))
        assertEquals("Paused, 12 s behind live", LiveShift.pauseNote(12.0, 90))
        assertEquals("Paused, 12 s behind live", LiveShift.pauseNote(12.0, 20))
        assertEquals("Paused, 12 s behind live. This spot is about to expire; play rejoins live", LiveShift.pauseNote(12.0, 8))
        assertEquals("Paused, 1 min 5 s behind live. This spot is about to expire; play rejoins live", LiveShift.pauseNote(65.0, 2))
    }

    @Test
    fun behindLabel() {
        assertEquals("", LiveShift.behindLabel(3_000))
        assertEquals("−0:42", LiveShift.behindLabel(42_000))
        assertEquals("−12:05", LiveShift.behindLabel(725_000))
        assertEquals("−1:01:01", LiveShift.behindLabel(3_661_000))
    }
}

class ChannelZapTest {
    private fun ch(vararg ids: String) = ids.mapIndexed { i, id -> LiveChannelSpec(id, "${i + 1}", id.uppercase()) }

    @Test
    fun upIsThePreviousEntryDownTheNextAndTheRingWraps() {
        val z = ChannelZap(ch("a", "b", "c"), "a")
        assertEquals("c", z.press(0, -1)?.id, "channel up from the first wraps to the last (web zap: dir -1)")
        val z2 = ChannelZap(ch("a", "b", "c"), "c")
        assertEquals("a", z2.press(0, 1)?.id)
    }

    @Test
    fun severalPressesTuneOnlyTheLastAfterTheyWentQuiet() {
        val z = ChannelZap(ch("a", "b", "c", "d", "e"), "a", quietMs = 600)
        assertEquals("b", z.press(1_000, 1)?.id)
        assertEquals("c", z.press(1_200, 1)?.id)
        assertEquals("d", z.press(1_400, 1)?.id)
        assertNull(z.due(1_900), "still within the quiet period of the last press")
        assertEquals("d", z.highlighted?.id)
        assertEquals("d", z.due(2_000)?.id)
        assertNull(z.due(2_500), "tuned once")
        assertFalse(z.waiting)
    }

    @Test
    fun pressingBackToTheCurrentChannelCancels() {
        val z = ChannelZap(ch("a", "b", "c"), "a", quietMs = 600)
        z.press(0, 1)
        assertEquals("a", z.press(100, -1)?.id)
        assertNull(z.due(5_000))
        assertFalse(z.waiting)
    }

    @Test
    fun noLineupOrASingleChannelCannotZap() {
        assertFalse(ChannelZap(emptyList(), "a").canZap)
        assertNull(ChannelZap(ch("a"), "a").press(0, 1))
    }

    @Test
    fun aChannelMissingFromTheLineupStartsAtTheEnds() {
        val z = ChannelZap(ch("a", "b", "c"), "x")
        assertEquals("a", z.press(0, 1)?.id)
        assertEquals("c", ChannelZap(ch("a", "b", "c"), "x").press(0, -1)?.id)
    }
}

class LiveGuideTest {
    private val now = LiveProgramSpec("News", 1_000_000, 2_000_000)
    private val next = LiveProgramSpec("Film", 2_000_000, 3_000_000)

    @Test
    fun theNextProgrammeTakesOverWhenTheCurrentOneEnds() {
        assertEquals(now to next, LiveGuide.nowNext(now, next, 1_500_000))
        assertEquals(next to null, LiveGuide.nowNext(now, next, 2_000_000))
        assertEquals(null to null, LiveGuide.nowNext(now, null, 2_500_000))
    }

    @Test
    fun progressIsClamped() {
        assertEquals(0.5f, LiveGuide.progress(now, 1_500_000))
        assertEquals(0f, LiveGuide.progress(now, 0))
        assertEquals(1f, LiveGuide.progress(now, 9_000_000))
        assertEquals(0f, LiveGuide.progress(null, 1))
    }

    @Test
    fun clockMatchesTheWebFormat() {
        val utc = TimeZone.getTimeZone("UTC")
        assertEquals("8:30 PM", LiveGuide.clock(20L * 3600_000 + 30 * 60_000, utc))
        assertEquals("12:05 AM", LiveGuide.clock(5 * 60_000L, utc))
    }

    @Test
    fun specParsesTheLiveBlockAndOlderWebBuildsSendNone() {
        val s = PlaySpec.parse(
            """{"url":"http://nas/api/stream/t/live.m3u8","protocol":"hls","live":{"channelId":"c2","number":7,"name":"Sports 1","safeStart":true,
               "now":{"title":"Game","startMs":1000,"endMs":9000},"next":{"title":"Post","startMs":9000,"endMs":12000},
               "channels":[{"id":"c1","number":"6.1","name":"News"},{"id":"c2","number":7,"name":"Sports 1"},{"name":"broken"}]}}""",
        )
        val l = assertNotNull(s.live)
        assertTrue(s.isLive)
        assertEquals("7", l.number)
        assertEquals("6.1", l.channels[0].number)
        assertEquals(2, l.channels.size, "an entry without an id is dropped")
        assertEquals(LiveProgramSpec("Game", 1000, 9000), l.now)
        assertTrue(l.safeStart)
        assertFalse(PlaySpec.parse("""{"url":"http://nas/a"}""").isLive)
        assertNull(PlaySpec.parse("""{"url":"http://nas/a","live":{"name":"no id"}}""").live)
    }

    @Test
    fun channelAndPageKeysMapToZapping() {
        assertEquals(PlayerAction.CHANNEL_UP, KeyMap.action(KeyCodes.CHANNEL_UP, false))
        assertEquals(PlayerAction.CHANNEL_UP, KeyMap.action(KeyCodes.PAGE_UP, true))
        assertEquals(PlayerAction.CHANNEL_DOWN, KeyMap.action(KeyCodes.CHANNEL_DOWN, false))
        assertEquals(PlayerAction.CHANNEL_DOWN, KeyMap.action(KeyCodes.PAGE_DOWN, false))
        assertEquals(PlayerAction.SEEK_BACK, KeyMap.action(KeyCodes.DPAD_LEFT, false), "D-pad behaviour unchanged")
    }
}

class TapTrackerTest {
    private val w = 900f

    @Test
    fun zonesAreThirds() {
        val t = TapTracker()
        assertEquals(TapTracker.Zone.LEFT, t.zone(100f, w))
        assertEquals(TapTracker.Zone.CENTER, t.zone(450f, w))
        assertEquals(TapTracker.Zone.RIGHT, t.zone(800f, w))
    }

    @Test
    fun aLoneTapWaitsThenTogglesTheControls() {
        val t = TapTracker()
        assertEquals(TapTracker.Action.WAIT, t.tap(1_000, 450f, w))
        val seq = t.seq
        assertTrue(t.singleDue(seq))
        assertFalse(t.singleDue(seq), "once")
    }

    @Test
    fun doubleTapSeeksByThirdAndKeepsSeekingWhileTheTapsContinue() {
        val t = TapTracker()
        assertEquals(TapTracker.Action.WAIT, t.tap(1_000, 100f, w))
        val first = t.seq
        assertEquals(TapTracker.Action.SEEK_BACK, t.tap(1_200, 120f, w))
        assertFalse(t.singleDue(first), "the first tap's controls toggle is cancelled by the second")
        assertEquals(TapTracker.Action.SEEK_BACK, t.tap(1_400, 90f, w), "a third quick tap seeks again")
        assertEquals(TapTracker.Action.WAIT, t.tap(2_000, 800f, w))
        assertEquals(TapTracker.Action.SEEK_FORWARD, t.tap(2_150, 850f, w))
    }

    @Test
    fun tapsInDifferentZonesOrTooSlowAreNotADoubleTap() {
        val t = TapTracker()
        t.tap(1_000, 100f, w)
        assertEquals(TapTracker.Action.WAIT, t.tap(1_100, 800f, w))
        assertEquals(TapTracker.Action.WAIT, t.tap(1_600, 800f, w))
    }

    @Test
    fun doubleTapInTheMiddlePlaysOrPauses() {
        val t = TapTracker()
        t.tap(1_000, 450f, w)
        assertEquals(TapTracker.Action.TOGGLE_PLAY, t.tap(1_150, 460f, w))
    }

    @Test
    fun barPositionAndHint() {
        assertEquals(0L, TapTracker.barPosition(-10f, 20f, 220f, 100_000))
        assertEquals(50_000L, TapTracker.barPosition(120f, 20f, 220f, 100_000))
        assertEquals(100_000L, TapTracker.barPosition(900f, 20f, 220f, 100_000))
        assertEquals(0L, TapTracker.barPosition(50f, 20f, 220f, 0))
        assertEquals("+20 s", TapTracker.hintText(20_000))
        assertEquals("−10 s", TapTracker.hintText(-10_000))
    }
}

class LiveBarSmootherTest {
    /** a 60 s window of 6 s segments refreshed every 6 s while the viewer plays at 1x, 15 s behind the newest second */
    private fun run(seconds: Int, every: Long = 250L): List<LiveBarSmoother.Bar> {
        val s = LiveBarSmoother()
        val out = mutableListOf<LiveBarSmoother.Bar>()
        var t = 0L
        while (t <= seconds * 1000L) {
            val stream = 100_000L + t // where the picture is in the stream: grows smoothly
            val offset = 40_000L + (t / 6_000L) * 6_000L // the window start steps a segment at every refresh
            val window = 60_000L
            out += s.update(t, offset, window, stream - offset, window - 15_000L)
            t += every
        }
        return out
    }

    @Test
    fun `the playhead never jumps back while the window steps forward a segment at a time`() {
        val bars = run(120).drop(40) // past the first ease-in
        for (i in 1 until bars.size) {
            val step = bars[i].positionMs - bars[i - 1].positionMs
            assertTrue(step > -400, "position went back by ${-step} ms at tick $i")
            assertTrue(step < 900, "position jumped by $step ms at tick $i")
        }
        // and it still sits where the player says live is (15 s behind the newest second; the raw value saws within one segment)
        val last = bars.last()
        assertTrue(abs(last.windowMs - 60_000L) < 6_000L)
        assertTrue(LiveShift.isLive(last.defaultPositionMs, last.positionMs))
    }

    @Test
    fun `a seek or a retune snaps instead of easing`() {
        val s = LiveBarSmoother()
        s.update(0, 40_000, 60_000, 45_000, 45_000)
        val b = s.update(250, 400_000, 60_000, 10_000, 45_000) // a new channel: a different stream clock
        assertEquals(60_000L, b.windowMs)
        assertEquals(10_000L, b.positionMs)
        val c = s.update(500, 400_000, 60_000, 50_000, 45_000) // a seek 40 s forward in the same window
        // the playhead jumps at once; only the window edge has crept on by wall-clock time (a quarter second, part eased back)
        assertTrue(abs(c.positionMs - 50_000L) < 300, "position ${c.positionMs}")
    }
}
