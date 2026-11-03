package com.evsiu.cinema.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

private fun seg(sec: String, vararg tags: String): List<String> = tags.toList() + "#EXTINF:$sec,"

class AdCuesTest {
    @Test
    fun relayTagWithOffsetAndEnd() {
        val c = AdCues.fromTags(listOf("#EXT-X-EVSIU-AD:OFFSET=2.400,END=5.000"))
        assertTrue(c.ad)
        assertEquals(2.4, c.startOffsetSec)
        assertEquals(5.0, c.endOffsetSec)
        val plain = AdCues.fromTags(listOf("#EXT-X-EVSIU-AD"))
        assertTrue(plain.ad)
        assertNull(plain.startOffsetSec)
        assertNull(plain.endOffsetSec)
    }

    @Test
    fun cueOutInContAndDaterange() {
        val o = AdCues.fromTags(listOf("#EXT-X-CUE-OUT:DURATION=30"))
        assertTrue(o.out)
        assertEquals(30.0, o.outSec)
        assertEquals(15.5, AdCues.fromTags(listOf("#EXT-X-CUE-OUT:15.5")).outSec)
        assertNull(AdCues.fromTags(listOf("#EXT-X-CUE-OUT")).outSec)
        assertTrue(AdCues.fromTags(listOf("#EXT-X-CUE-OUT-CONT:10/30")).cont)
        assertTrue(AdCues.fromTags(listOf("#EXT-X-CUE-IN")).inn)
        val d = AdCues.fromTags(listOf("#EXT-X-DATERANGE:ID=\"x\",START-DATE=\"2026-11-03T20:00:00Z\",PLANNED-DURATION=60,SCTE35-OUT=0xFC30"))
        assertTrue(d.out)
        assertEquals(60.0, d.outSec)
        assertTrue(AdCues.fromTags(listOf("#EXT-X-DATERANGE:ID=\"x\",START-DATE=\"2026-11-03T20:01:00Z\",SCTE35-IN=0xFC30")).inn)
        assertFalse(AdCues.fromTags(listOf("#EXT-X-PROGRAM-DATE-TIME:2026-11-03T20:00:00Z", "#EXT-X-DISCONTINUITY")).inAd)
    }

    @Test
    fun daterangeStartDateInsideTheSegment() {
        val c = AdCues.fromTags(
            listOf(
                "#EXT-X-PROGRAM-DATE-TIME:2026-11-03T20:00:00.000Z",
                "#EXT-X-DATERANGE:ID=\"a\",START-DATE=\"2026-11-03T20:00:03.500Z\",SCTE35-OUT=0xFC",
            ),
        )
        assertEquals(3.5, c.startOffsetSec)
    }

    @Test
    fun isoDates() {
        assertEquals(0L, AdCues.isoMs("1970-01-01T00:00:00Z"))
        assertEquals(1_000L, AdCues.isoMs("1970-01-01T00:00:01.000Z"))
        assertEquals(1_793_736_000_000L, AdCues.isoMs("2026-11-03T20:00:00Z"))
        assertEquals(AdCues.isoMs("2026-11-03T20:00:00Z"), AdCues.isoMs("2026-11-03T22:00:00+02:00"))
        assertEquals(AdCues.isoMs("2026-11-03T20:00:00Z"), AdCues.isoMs("2026-11-03T15:00:00-0500"))
        assertNull(AdCues.isoMs("soon"))
        assertNull(AdCues.isoMs(null))
    }

    @Test
    fun taggedSegmentsAreOneSpanEndingAtTheFirstCleanSegment() {
        val tags = seg("6.0") + seg("6.0") + seg("6.0", "#EXT-X-EVSIU-AD") + seg("6.0", "#EXT-X-EVSIU-AD") + seg("6.0") + seg("6.0")
        val spans = AdCues.spans(tags)
        assertEquals(1, spans.size)
        assertEquals(12_000L, spans[0].startMs)
        assertEquals(24_000L, spans[0].endMs)
        assertTrue(spans[0].frag)
        assertNull(AdCues.at(spans, 11_999L))
        assertEquals(spans[0], AdCues.at(spans, 12_000L))
        assertEquals(spans[0], AdCues.at(spans, 23_999L))
        assertNull(AdCues.at(spans, 24_000L))
    }

    @Test
    fun spliceOffsetStartsInsideTheSegmentAndEndStopsInsideTheLast() {
        val tags = seg("6.0") + seg("6.0", "#EXT-X-EVSIU-AD:OFFSET=2.400") + seg("6.0", "#EXT-X-EVSIU-AD") + seg("6.0", "#EXT-X-EVSIU-AD:END=1.500") + seg("6.0")
        val spans = AdCues.spans(tags)
        assertEquals(1, spans.size)
        assertEquals(8_400L, spans[0].startMs)
        assertEquals(19_500L, spans[0].endMs)
    }

    @Test
    fun bareCueOutRunsToTheCueInAndKnowsItsAnnouncedEnd() {
        val tags = seg("6.0") + seg("6.0", "#EXT-X-CUE-OUT:DURATION=18") + seg("6.0") + seg("6.0") + seg("6.0", "#EXT-X-CUE-IN") + seg("6.0")
        val spans = AdCues.spans(tags)
        assertEquals(1, spans.size)
        assertEquals(6_000L, spans[0].startMs)
        assertEquals(24_000L, spans[0].endMs)
        assertEquals(24_000L, spans[0].announcedEndMs)
        assertFalse(spans[0].frag)
    }

    @Test
    fun anOpenBreakAtTheLiveEdgeIsBoundedByItsAnnouncedLengthPlusFour() {
        val open = seg("6.0") + seg("6.0", "#EXT-X-CUE-OUT:DURATION=30") + seg("6.0") + seg("6.0")
        val s = AdCues.spans(open)
        assertEquals(1, s.size)
        assertEquals(6_000L + 34_000L, s[0].endMs)
        // no length announced: 300 s
        val noLen = AdCues.spans(seg("6.0", "#EXT-X-EVSIU-AD") + seg("6.0", "#EXT-X-EVSIU-AD"))
        assertEquals(304_000L, noLen[0].endMs)
    }

    @Test
    fun aBreakThatOutlastsItsAnnouncedLengthIsCutAtTheBound() {
        // CUE-OUT 6 s long but no CUE-IN comes: the bound is 6 + 4 = 10 s after the start
        val tags = seg("6.0", "#EXT-X-CUE-OUT:DURATION=6") + seg("6.0") + seg("6.0") + seg("6.0")
        val s = AdCues.spans(tags)
        assertEquals(1, s.size)
        assertEquals(0L, s[0].startMs)
        assertEquals(10_000L, s[0].endMs)
    }

    @Test
    fun contSegmentsKeepItGoingAndTwoBreaksAreTwoSpans() {
        val tags = seg("5.0", "#EXT-X-CUE-OUT:DURATION=10") + seg("5.0", "#EXT-X-CUE-OUT-CONT:5/10") + seg("5.0", "#EXT-X-CUE-IN") +
            seg("5.0") + seg("5.0", "#EXT-X-EVSIU-AD") + seg("5.0")
        val spans = AdCues.spans(tags)
        assertEquals(2, spans.size)
        assertEquals(0L, spans[0].startMs)
        assertEquals(10_000L, spans[0].endMs)
        assertEquals(20_000L, spans[1].startMs)
        assertEquals(25_000L, spans[1].endMs)
    }

    @Test
    fun headerTagsAndNoAdsGiveNothing() {
        val tags = listOf("#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-TARGETDURATION:6", "#EXT-X-MEDIA-SEQUENCE:100") + seg("6.0") + seg("6.0") + listOf("#EXT-X-ENDLIST")
        assertEquals(0, AdCues.spans(tags).size)
        assertEquals(0, AdCues.spans(emptyList()).size)
    }

    @Test
    fun aBareCueOutThatSlidOutOfTheWindowIsCarried() {
        // the CUE-OUT segment left the playlist: the first segments carry no tag. Without the carry the break would look over
        val tags = seg("6.0") + seg("6.0") + seg("6.0", "#EXT-X-CUE-IN") + seg("6.0")
        assertEquals(0, AdCues.spans(tags).size)
        val carried = AdCues.spans(tags, AdCarry(hardEndMs = 100_000L))
        assertEquals(1, carried.size)
        assertEquals(0L, carried[0].startMs)
        assertEquals(12_000L, carried[0].endMs)
        // the safety bound still applies
        val bounded = AdCues.spans(seg("6.0") + seg("6.0") + seg("6.0"), AdCarry(hardEndMs = 9_000L))
        assertEquals(9_000L, bounded[0].endMs)
    }
}

class AdPlannerTest {
    private val span = AdSpan(0, 10_000, 34_000, null, true)

    @Test
    fun aMarkedBreakStartsWhileTheSpanIsUnderThePlayheadAndStopsWhenItIsNot() {
        val p = LiveAdPlanner(overLive = true, everyMin = 0, startWallMs = 0)
        assertEquals(AdDecision.NONE, p.tick(1000, false, false, null, true))
        assertEquals(AdDecision.START_TAG, p.tick(2000, false, false, span, true))
        assertEquals(AdDecision.NONE, p.tick(2250, true, true, span, true))
        assertEquals(AdDecision.STOP_TAG, p.tick(12_000, true, true, null, true))
    }

    @Test
    fun withoutOverLiveTheTagsAreIgnored() {
        val p = LiveAdPlanner(overLive = false, everyMin = 0, startWallMs = 0)
        assertEquals(AdDecision.NONE, p.tick(2000, false, false, span, true))
    }

    @Test
    fun aClockBreakIsNeverStoppedByTheTagLogicAndNeedsPlayback() {
        val q = 15 * 60_000L
        val p = LiveAdPlanner(overLive = true, everyMin = 30, startWallMs = 0)
        // the first quarter-hour mark after 30 min (less the 5 min a snap may borrow): at 30:00 exactly
        assertEquals(AdDecision.NONE, p.tick(2 * q + 60_000, false, false, null, true), "past the mark window")
        assertEquals(AdDecision.NONE, p.tick(2 * q + 5_000, false, false, null, false), "paused")
        assertEquals(AdDecision.START_CLOCK, p.tick(2 * q + 5_000, false, false, null, true))
        assertEquals(AdDecision.NONE, p.tick(2 * q + 5_250, true, false, null, true), "a clock break ends with its ad, not with the tags")
    }

    @Test
    fun aChannelThatMarkedABreakRecentlyGetsNoClockBreak() {
        val q = 15 * 60_000L
        val p = LiveAdPlanner(overLive = true, everyMin = 30, startWallMs = 0)
        assertEquals(AdDecision.START_TAG, p.tick(q, false, false, span, true))
        assertEquals(AdDecision.NONE, p.tick(2 * q + 5_000, false, false, null, true))
    }

    @Test
    fun breakClockMatchesTheWeb() {
        val q = 15 * 60_000L
        assertFalse(LiveBreakClock.due(10 * q + 5_000, 10 * q, 0))
        assertFalse(LiveBreakClock.due(q + 5_000, 0, 30), "too early")
        assertTrue(LiveBreakClock.due(2 * q + 5_000, 0, 30))
        assertFalse(LiveBreakClock.due(2 * q + 30_000, 0, 30), "26 s into the quarter hour: outside the 25 s window")
        assertFalse(LiveBreakClock.due(2 * q + 5_000, 2 * q - 60_000, 30), "tuned in a minute ago")
    }
}

class AdRunTest {
    private val ads = listOf(AdSpec("a", "A", "http://nas/a.mp4"), AdSpec("b", "B", "http://nas/b.mp4"), AdSpec("c", "C", "http://nas/c.mp4"))

    @Test
    fun counterAndFooterTexts() {
        val r = AdRun(AdRun.Kind.PRE, 1, ads, null) { 0.0 }
        r.onTime(1_000, 7_200)
        assertEquals("Ad 1 of 1 · 0:06", r.counter())
        assertEquals("Your show starts right after", r.footer(null))
        val live = AdRun(AdRun.Kind.LIVE, 0, ads, null) { 0.0 }
        live.onTime(0, 65_000)
        assertEquals("Ad · 1:05", live.counter())
        assertEquals("Back to live when the break ends", live.footer(null))
        assertEquals("Back to live in 0:42", live.footer(42_900))
        assertEquals("Back to live in 0:00", live.footer(-5))
    }

    @Test
    fun skipComesAfterFiveSecondsAndOnlyBeforeTheChannel() {
        val pre = AdRun(AdRun.Kind.PRE, 2, ads, null) { 0.0 }
        pre.onTime(4_999, 20_000)
        assertFalse(pre.canSkip())
        pre.onTime(5_000, 20_000)
        assertTrue(pre.canSkip())
        val live = AdRun(AdRun.Kind.LIVE, 0, ads, null) { 0.0 }
        live.onTime(20_000, 30_000)
        assertFalse(live.canSkip(), "a channel's own break cannot be skipped")
    }

    @Test
    fun countedBreakEndsAfterItsLastAdAndCountsUp() {
        val r = AdRun(AdRun.Kind.PRE, 2, ads, null) { 0.0 }
        assertNotNull(r.current)
        assertEquals("Ad 1 of 2 · 0:00", r.counter())
        assertEquals(AdRun.Step.PLAY, r.next())
        assertEquals("Ad 2 of 2 · 0:00", r.counter())
        assertEquals(0L, r.playedMs)
        assertEquals(AdRun.Step.DONE, r.next())
        assertTrue(r.finished)
    }

    @Test
    fun anEndlessBreakKeepsAppendingAndNeverRepeatsBackToBack() {
        var n = 0.0
        val r = AdRun(AdRun.Kind.LIVE, 0, ads, "a") { n = (n + 0.37) % 1.0; n }
        val seen = ArrayList<String>()
        seen.add(r.current!!.id)
        for (i in 0 until 12) {
            assertEquals(AdRun.Step.PLAY, r.next())
            seen.add(r.current!!.id)
        }
        assertFalse(seen[0] == "a", "the previous break's last ad does not start this one")
        for (i in 1 until seen.size) assertFalse(seen[i] == seen[i - 1], "no repeat at $i")
    }

    @Test
    fun threeFailuresInARowGiveUpButProgressResetsTheCount() {
        val r = AdRun(AdRun.Kind.LIVE, 0, ads, null) { 0.0 }
        assertEquals(AdRun.Step.PLAY, r.failed())
        assertEquals(AdRun.Step.PLAY, r.failed())
        assertEquals(AdRun.Step.DONE, r.failed())
        val ok = AdRun(AdRun.Kind.LIVE, 0, ads, null) { 0.0 }
        assertEquals(AdRun.Step.PLAY, ok.failed())
        assertEquals(AdRun.Step.PLAY, ok.failed())
        ok.onTime(1_000, 10_000)
        assertEquals(AdRun.Step.PLAY, ok.failed())
        assertEquals(AdRun.Step.PLAY, ok.failed())
    }

    @Test
    fun noAdsMeansNothingToPlay() {
        val r = AdRun(AdRun.Kind.PRE, 1, emptyList(), null)
        assertTrue(r.empty())
        val e = AdRun(AdRun.Kind.LIVE, 0, emptyList(), null)
        assertEquals(AdRun.Step.DONE, e.next())
    }

    @Test
    fun clockTextAndFraction() {
        assertEquals("0:00", adClock(-3.0))
        assertEquals("1:05", adClock(65.9))
        assertEquals("10:00", adClock(600.0))
        val r = AdRun(AdRun.Kind.PRE, 1, ads, null) { 0.0 }
        r.onTime(5_000, 20_000)
        assertEquals(0.25, r.fraction(20_000))
        assertEquals(0.0, r.fraction(0))
    }
}

class AdMemoryAndSpecTest {
    @Test
    fun preRollOncePerItem() {
        val m = AdMemory()
        assertTrue(m.claimPreRoll("ch1"))
        assertFalse(m.claimPreRoll("ch1"), "a recovery's fresh session of the same channel")
        assertTrue(m.claimPreRoll("ch2"))
        assertTrue(m.claimPreRoll("ch1"), "back on the first channel is a new visit")
    }

    @Test
    fun specParsingKeepsOnlyUsableAdsAndClampsTheTriggers() {
        val json = """{"list":[{"id":"a","name":"A","url":"http://nas/api/ads/file/a"},{"id":"b","url":"file:///x"},{"name":"no id","url":"http://nas/x"}],
            "overLive":true,"pre":9,"everyMin":-4}"""
        val s = AdsSpec.parse(Json.parse(json).obj())
        assertNotNull(s)
        assertEquals(1, s.list.size)
        assertEquals("a", s.list[0].id)
        assertTrue(s.overLive)
        assertEquals(5, s.pre)
        assertEquals(0, s.everyMin)
        assertTrue(s.any)
        assertFalse(AdsSpec(emptyList(), true, 1, 12).any, "no ads in the folder: nothing to run")
        assertFalse(AdsSpec(s.list, false, 0, 0).any)
        assertNull(AdsSpec.parse(null))
    }

    @Test
    fun playSpecCarriesAds() {
        val base = """{"v":1,"url":"http://nas/api/live/hls/t/c.m3u8?ads=1","protocol":"hls","live":{"channelId":"c1","number":"7","name":"N"},
            "ads":{"list":[{"id":"a","name":"A","url":"http://nas/api/ads/file/a"}],"overLive":true,"pre":1,"everyMin":12}}"""
        val spec = PlaySpec.parse(base)
        assertEquals(12, spec.ads?.everyMin)
        assertNull(PlaySpec.parse("""{"v":1,"url":"http://nas/x.m3u8","protocol":"hls"}""").ads)
    }
}

class AdBoxTest {
    private val w = 32
    private val h = 18

    /** a still frame with a bright border (the channel's frame) and a moving window in the middle */
    private fun frame(t: Int, window: Boolean): Gray {
        val px = IntArray(w * h)
        for (y in 0 until h) {
            for (x in 0 until w) {
                val border = x < 8 || x >= 24 || y < 4 || y >= 14
                px[y * w + x] = if (border) 200 else if (window) (if ((x + y + t) % 2 == 0) 40 else 220) else 120
            }
        }
        return Gray(w, h, px)
    }

    @Test
    fun findsTheFramedWindowAndNothingWithoutProof() {
        val before = List(5) { frame(it, false) }
        val during = List(8) { frame(it, true) }
        val box = AdBox.detect(during, before)
        assertNotNull(box)
        assertTrue(box.x > 0.2 && box.x < 0.3, "x ${box.x}")
        assertTrue(box.w > 0.45 && box.w < 0.6, "w ${box.w}")
        assertTrue(box.y > 0.1 && box.y < 0.3, "y ${box.y}")
        assertNull(AdBox.detect(during, emptyList()), "no frames from before the break: stay full-picture")
        assertNull(AdBox.detect(during.take(3), before), "too few frames")
    }

    @Test
    fun aWholePictureOfMotionIsNotABox() {
        val moving = List(8) { t -> Gray(w, h, IntArray(w * h) { i -> if ((i + t) % 2 == 0) 30 else 230 }) }
        val still = List(5) { Gray(w, h, IntArray(w * h) { 100 }) }
        assertNull(AdBox.detect(moving, still))
    }

    @Test
    fun aStillAdHasNothingToMeasure() {
        val still = List(8) { frame(0, false) }
        assertNull(AdBox.detect(still, List(5) { frame(0, false) }))
    }

    @Test
    fun frameRectLetterboxesAndPlacesTheBox() {
        val fr = AdBox.frameRect(1920.0, 1080.0, 1440.0, 1080.0)
        assertEquals(1440.0, fr.w)
        assertEquals(240.0, fr.x)
        assertEquals(0.0, fr.y)
        assertEquals(Frac(0.0, 0.0, 800.0, 600.0), AdBox.frameRect(800.0, 600.0, 0.0, 0.0))
        val placed = AdBox.placed(Frac(0.25, 0.5, 0.5, 0.25), fr)
        assertNotNull(placed)
        assertEquals(240.0 + 360.0, placed.x)
        assertEquals(540.0, placed.y)
        assertEquals(720.0, placed.w)
        assertEquals(270.0, placed.h)
        assertNull(AdBox.placed(null, fr))
    }

    @Test
    fun geoRoundTripsAndRejectsGarbage() {
        val g = AdGeo(Frac(0.25, 0.1, 0.5, 0.6))
        assertEquals(g, AdGeo.parse(g.toJson()))
        assertEquals(AdGeo(null), AdGeo.parse(AdGeo(null).toJson()))
        assertNull(AdGeo.parse("not json"))
        assertNull(AdGeo.parse(null))
        assertNull(AdGeo.parse("""{"box":{"x":0.9,"y":0,"w":0.5,"h":1}}"""))
    }
}
