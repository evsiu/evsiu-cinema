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

    @Test
    fun theCarryIsNotUsedWhileTheCueOutIsStillInTheWindow() {
        // the cover is up for the CUE-OUT at 6 s (16 s long): the next look at the same window still sees it from 6 s, with its length
        val tags = seg("6.0") + seg("6.0", "#EXT-X-CUE-OUT:DURATION=16") + seg("6.0") + seg("6.0") + seg("6.0", "#EXT-X-CUE-IN") + seg("6.0")
        val first = AdCues.spans(tags)[0]
        assertEquals(6_000L, first.startMs)
        assertEquals(22_000L, first.announcedEndMs)
        val again = AdCues.spans(tags, AdCarry(first.hardEndMs, first.startMs))[0]
        assertEquals(6_000L, again.startMs)
        assertEquals(22_000L, again.announcedEndMs, "the length is not lost, so the countdown and the fit rule keep working")
    }
}

class AdPlannerTest {
    private val span = AdSpan(0, 10_000, 34_000, null, true)

    @Test
    fun aMarkedBreakStartsWhileTheSpanIsUnderThePlayheadAndStopsWhenItIsNot() {
        val p = LiveAdPlanner(overLive = true)
        assertEquals(AdDecision.NONE, p.tick(false, null))
        assertEquals(AdDecision.START_TAG, p.tick(false, span))
        assertEquals(AdDecision.NONE, p.tick(true, span))
        assertEquals(AdDecision.STOP_TAG, p.tick(true, null))
    }

    @Test
    fun withoutOverLiveTheTagsAreIgnored() {
        val p = LiveAdPlanner(overLive = false)
        assertEquals(AdDecision.NONE, p.tick(false, span))
    }

    @Test
    fun noMarkedBreakNeverStartsAnAdNotOnTuneNorByTheClock() {
        val p = LiveAdPlanner(overLive = true)
        for (i in 0 until 1000) assertEquals(AdDecision.NONE, p.tick(false, null))
    }

    @Test
    fun joiningInsideARunningBreakStartsAtOnce() {
        val p = LiveAdPlanner(overLive = true)
        assertEquals(AdDecision.START_TAG, p.tick(false, AdSpan(0, 90_000, 120_000, 100_000, true)))
    }
}

class AdRunTest {
    private val ads = listOf(AdSpec("a", "A", "http://nas/a.mp4"), AdSpec("b", "B", "http://nas/b.mp4"), AdSpec("c", "C", "http://nas/c.mp4"))

    @Test
    fun counterAndFooterTexts() {
        val live = AdRun(ads, null) { 0.0 }
        live.onTime(0, 65_000)
        assertEquals("Ad · 1:05", live.counter())
        assertEquals("Back to live when the break ends", live.footer(null))
        assertEquals("Back to live in 0:42", live.footer(42_900))
        assertEquals("Back to live in 0:00", live.footer(-5))
    }

    @Test
    fun aBreakKeepsAppendingAndNeverRepeatsBackToBack() {
        var n = 0.0
        val r = AdRun(ads, "a") { n = (n + 0.37) % 1.0; n }
        val seen = ArrayList<String>()
        seen.add(r.current!!.id)
        for (i in 0 until 30) {
            assertEquals(AdRun.Step.PLAY, r.next())
            seen.add(r.current!!.id)
        }
        assertFalse(seen[0] == "a", "the previous break's last ad does not start this one")
        for (i in 1 until seen.size) assertFalse(seen[i] == seen[i - 1], "no repeat at $i")
    }

    @Test
    fun theNextAdIsChosenAheadAndIsTheOneThatPlays() {
        var n = 0.0
        val r = AdRun(ads, null) { n = (n + 0.41) % 1.0; n }
        for (i in 0 until 10) {
            val up = r.upcoming
            assertNotNull(up)
            assertEquals(AdRun.Step.PLAY, r.next())
            assertEquals(up.id, r.current!!.id)
        }
    }

    @Test
    fun aFolderWithOneAdRepeatsIt() {
        val one = listOf(ads[0])
        val r = AdRun(one, "a") { 0.5 }
        assertEquals("a", r.current!!.id)
        assertEquals(AdRun.Step.PLAY, r.next())
        assertEquals("a", r.current!!.id)
    }

    @Test
    fun threeFailuresInARowGiveUpButProgressResetsTheCount() {
        val r = AdRun(ads, null) { 0.0 }
        assertEquals(AdRun.Step.PLAY, r.failed())
        assertEquals(AdRun.Step.PLAY, r.failed())
        assertEquals(AdRun.Step.DONE, r.failed())
        val ok = AdRun(ads, null) { 0.0 }
        assertEquals(AdRun.Step.PLAY, ok.failed())
        assertEquals(AdRun.Step.PLAY, ok.failed())
        ok.onTime(1_000, 10_000)
        assertEquals(AdRun.Step.PLAY, ok.failed())
        assertEquals(AdRun.Step.PLAY, ok.failed())
    }

    @Test
    fun noAdsMeansNothingToPlay() {
        val r = AdRun(emptyList(), null)
        assertTrue(r.empty())
        assertEquals(AdRun.Step.DONE, r.next())
    }

    @Test
    fun clockTextAndFraction() {
        assertEquals("0:00", adClock(-3.0))
        assertEquals("1:05", adClock(65.9))
        assertEquals("10:00", adClock(600.0))
        val r = AdRun(ads, null) { 0.0 }
        r.onTime(5_000, 20_000)
        assertEquals(0.25, r.fraction(20_000))
        assertEquals(0.0, r.fraction(0))
    }
}

class AdMemoryAndSpecTest {
    @Test
    fun theLastAdIsRememberedAcrossBreaks() {
        val ads = listOf(AdSpec("a", "A", "http://nas/a.mp4"), AdSpec("b", "B", "http://nas/b.mp4"))
        val m = AdMemory()
        val first = AdRun(ads, m.lastShown) { 0.0 }
        m.lastShown = first.current!!.id
        val second = AdRun(ads, m.lastShown) { 0.0 }
        assertFalse(second.current!!.id == first.current!!.id, "the next break never opens with the last ad")
    }

    @Test
    fun specParsingKeepsOnlyUsableAdsAndIgnoresTheOldTriggers() {
        val json = """{"list":[{"id":"a","name":"A","url":"http://nas/api/ads/file/a"},{"id":"b","url":"file:///x"},{"name":"no id","url":"http://nas/x"}],
            "overLive":true,"pre":9,"everyMin":4}"""
        val s = AdsSpec.parse(Json.parse(json).obj())
        assertNotNull(s)
        assertEquals(1, s.list.size)
        assertEquals("a", s.list[0].id)
        assertTrue(s.overLive)
        assertTrue(s.any)
        assertFalse(AdsSpec(emptyList(), true).any, "no ads in the folder: nothing to run")
        assertFalse(AdsSpec(s.list, false).any)
        assertNull(AdsSpec.parse(null))
    }

    @Test
    fun aNewWebSpecWithoutTheOldFieldsStillParses() {
        val base = """{"v":1,"url":"http://nas/api/live/hls/t/c.m3u8?ads=1","protocol":"hls","live":{"channelId":"c1","number":"7","name":"N"},
            "ads":{"list":[{"id":"a","name":"A","url":"http://nas/api/ads/file/a"}],"overLive":true}}"""
        val spec = PlaySpec.parse(base)
        assertTrue(spec.ads!!.any)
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
    fun findsTheFramedWindowWithoutAnyFramesFromBeforeTheBreak() {
        val during = List(8) { frame(it, true) }
        val box = AdBox.detect(during)
        assertNotNull(box)
        assertTrue(box.x > 0.2 && box.x < 0.3, "x ${box.x}")
        assertTrue(box.w > 0.45 && box.w < 0.6, "w ${box.w}")
        assertTrue(box.y > 0.1 && box.y < 0.3, "y ${box.y}")
        assertNull(AdBox.detect(during.take(3)), "too few frames")
    }

    /** a squeeze-back as CNN's election-night feed really shows it (same generator as tests/unit/ad-box.test.ts): window top-right, animated chrome around it */
    private fun squeeze(t: Int): Gray {
        val W = 128
        val H = 72
        val px = IntArray(W * H)
        for (y in 0 until H) for (x in 0 until W) {
            var v = 200 - ((x + y) % 7) * 3
            if (x in 35 until 123 && y in 5 until 52) v = ((x * 11 + y * 17 + t * 53) % 200) + 20
            else if (x < 33 && y in 4 until 22) v = if (x % 3 != 0) 250 else 20
            else if (x < 33 && y in 30 until 44) v = ((x * 5 + y * 7 + t * 61) % 180) + 30
            else if (y in 58 until 66 && x in 20 until 100) v = if ((x + t * 3) % 6 < 3) 20 else 235
            else if (y in 58 until 66 && x >= 100) v = if ((t * 7) % 3 != 0) 240 else 30
            px[y * W + x] = v
        }
        return Gray(W, H, px)
    }

    @Test
    fun aSqueezeBackWithAnimatedChromeStillGivesTheWindowAndDoesNotWidenIt() {
        val box = AdBox.detect(List(8) { squeeze(it) })
        assertNotNull(box)
        assertTrue(Math.abs(box.x - 35.0 / 128) < 0.05, "x ${box.x}")
        assertTrue(Math.abs(box.y - 5.0 / 72) < 0.05, "y ${box.y}")
        assertTrue(Math.abs(box.w - 88.0 / 128) < 0.05, "w ${box.w}")
        assertTrue(Math.abs(box.h - 47.0 / 72) < 0.06, "h ${box.h}")
    }

    @Test
    fun aWholePictureOfMotionIsNotABox() {
        val moving = List(8) { t -> Gray(w, h, IntArray(w * h) { i -> if ((i + t) % 2 == 0) 30 else 230 }) }
        assertNull(AdBox.detect(moving))
    }

    @Test
    fun aStillPictureHasNothingToMeasure() {
        val still = List(8) { frame(0, false) }
        assertNull(AdBox.detect(still))
    }

    @Test
    fun aWindowIsOnlyTrustedWhenTwoOfTheLastThreeMeasurementsAgree() {
        val a = Frac(0.25, 0.1, 0.5, 0.6)
        val near = Frac(0.26, 0.1, 0.5, 0.6)
        val other = Frac(0.0, 0.0, 0.3, 0.3)
        assertNull(AdBox.confirm(listOf(a)))
        assertNull(AdBox.confirm(listOf(a, other)))
        assertNotNull(AdBox.confirm(listOf(a, near)))
        assertNotNull(AdBox.confirm(listOf(other, a, near)))
        assertTrue(AdBox.iou(a, a) > 0.99)
        assertTrue(AdBox.iou(a, other) < 0.1)
    }

    @Test
    fun twoUnreadableMeasurementsInARowSettleOnTheFullPicture() {
        val v = AdBox.confirm(listOf(null, null))
        assertNotNull(v)
        assertNull(v.box)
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
