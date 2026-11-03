package com.evsiu.cinema.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

private fun folder(n: Int): List<AdSpec> = (0 until n).map { AdSpec("a$it", "Sponsor $it", "https://x/a$it.mp4") }
private fun seededRnd(start: Long): () -> Double {
    var s = start
    return { s = (s * 1664525L + 1013904223L) % 4294967296L; s.toDouble() / 4294967296.0 }
}

/** a 128 x 72 frame: [bg] decides the moving background, [logo] paints a static block of alternating 30 / 220 grey */
private fun frame(t: Int, logo: List<IntArray>): Gray {
    val w = 128
    val h = 72
    val px = IntArray(w * h)
    for (y in 0 until h) for (x in 0 until w) px[y * w + x] = (60 + ((x * 7 + y * 3 + t * 40) % 120))
    for (r in logo) {
        for (y in r[1] until r[1] + r[3]) for (x in r[0] until r[0] + r[2]) px[y * w + x] = if ((x + y) % 2 == 0) 30 else 220
    }
    return Gray(w, h, px)
}

class NativeAdsBugsTest {
    @Test
    fun logoInACornerIsFoundAndAnInnerBlockIsNot() {
        val logo = listOf(intArrayOf(112, 4, 12, 8), intArrayOf(54, 30, 12, 8))
        val before = (0 until 4).map { frame(it, logo) }
        val during = (4 until 9).map { frame(it, logo) }
        val bugs = AdBox.findBugs(before, during, null)
        assertEquals(1, bugs.size, "the corner logo only: $bugs")
        val b = bugs[0]
        assertTrue(b.x > 0.8 && b.y < 0.2, "top-right: $b")
        assertTrue(b.w < 0.2 && b.h < 0.25)
    }

    @Test
    fun movingCornerIsNoMarkAndTooFewFramesFindNothing() {
        val moving = (0 until 8).map { frame(it, emptyList()) }
        assertTrue(AdBox.findBugs(moving.take(4), moving.drop(4), null).isEmpty())
        val logo = listOf(intArrayOf(112, 4, 12, 8))
        assertTrue(AdBox.findBugs(listOf(frame(0, logo)), listOf(frame(1, logo), frame(2, logo), frame(3, logo)), null).isEmpty())
    }

    @Test
    fun geoKeepsBugsAndReadsOldValues() {
        val g = AdGeo(Frac(0.25, 0.1, 0.5, 0.6), listOf(Frac(0.8, 0.05, 0.1, 0.1), Frac(0.0, 0.8, 0.1, 0.1)))
        assertEquals(g, AdGeo.parse(g.toJson()))
        assertEquals(AdGeo(null, listOf(Frac(0.8, 0.05, 0.1, 0.1))), AdGeo.parse(AdGeo(null, listOf(Frac(0.8, 0.05, 0.1, 0.1))).toJson()))
        assertEquals(AdGeo(Frac(0.1, 0.1, 0.5, 0.5), emptyList()), AdGeo.parse("""{"box":{"x":0.1,"y":0.1,"w":0.5,"h":0.5}}"""))
        // a bad mark is dropped, the rest is kept
        assertEquals(1, AdGeo.parse("""{"box":null,"bugs":[{"x":0.9,"y":0,"w":0.5,"h":1},{"x":0.1,"y":0.1,"w":0.1,"h":0.1}]}""")?.bugs?.size)
    }
}

class NativeAdsVodSpecTest {
    @Test
    fun specCarriesPreAndEveryMin() {
        val json = """{"list":[{"id":"a","name":"A","url":"https://x/a.mp4"}],"overLive":false,"pre":1,"everyMin":-1}"""
        val s = assertNotNull(AdsSpec.parse(Json.parse(json).obj()))
        assertEquals(1, s.pre)
        assertEquals(-1, s.everyMin)
        assertTrue(s.anyVod)
        assertFalse(s.any, "not a live channel's cover")
        val live = assertNotNull(AdsSpec.parse(Json.parse("""{"list":[{"id":"a","url":"https://x/a.mp4"}],"overLive":true}""").obj()))
        assertTrue(live.any)
        assertFalse(live.anyVod, "an older web sends neither")
        assertFalse(AdsSpec(folder(1), false, 0, 0).anyVod)
        assertFalse(AdsSpec(emptyList(), false, 1, 10).anyVod)
        assertEquals(1, AdsSpec.parse(Json.parse("""{"list":[],"pre":7}""").obj())?.pre, "clamped to on")
    }

    @Test
    fun liveSpecKnowsSports() {
        val j = """{"channelId":"c1","number":5,"name":"ESPN","sports":true}"""
        assertTrue(assertNotNull(LiveSpec.parse(Json.parse(j).obj())).sports)
        assertFalse(assertNotNull(LiveSpec.parse(Json.parse("""{"channelId":"c1"}""").obj())).sports)
    }

    @Test
    fun memoryKeepsPreRollAndTakenPointsPerItem() {
        val m = AdMemory()
        assertTrue(m.claimPreRoll("ep1"))
        assertFalse(m.claimPreRoll("ep1"), "a recovery's session of the same item")
        m.takenFor("ep1").add(600)
        assertTrue(600 in m.takenFor("ep1"))
        assertTrue(m.claimPreRoll("ep2"), "the next episode starts clean")
        assertTrue(m.takenFor("ep2").isEmpty())
        m.lastVariant = BannerVariant.RISE
        assertEquals(BannerVariant.RISE, m.lastVariant)
    }

    @Test
    fun aFilmAdIsOneAdSkippableAfterFiveSeconds() {
        val run = AdRun(folder(4), "a1", AdKind.PRE, seededRnd(3))
        assertNotNull(run.current)
        assertTrue(run.current?.id != "a1", "never the ad before")
        assertNull(run.upcoming, "one ad, nothing to prefetch")
        assertEquals("Your show starts right after", run.footer(null))
        assertEquals("Back to your show right after", AdRun(folder(2), null, AdKind.MID, seededRnd(1)).footer(null))
        assertEquals(AdRun.Step.DONE, run.next())
        assertTrue(run.finished)
        assertFalse(AdSkip.canSkip(AdKind.PRE, 4999))
        assertTrue(AdSkip.canSkip(AdKind.MID, 5000))
        assertFalse(AdSkip.canSkip(AdKind.LIVE, 60000), "a live break cannot be skipped")
    }

    @Test
    fun aLiveRunKeepsTheNextAdReadyAndNeverRepeats() {
        val run = AdRun(folder(3), null, rnd = seededRnd(9))
        var prev = run.current?.id
        for (i in 0 until 12) {
            val up = assertNotNull(run.upcoming, "the next ad is already chosen")
            assertTrue(up.id != run.current?.id)
            assertEquals(AdRun.Step.PLAY, run.next())
            assertEquals(up.id, run.current?.id, "what was prefetched is what plays")
            assertTrue(run.current?.id != prev)
            prev = run.current?.id
        }
    }

    @Test
    fun prefetchAppendsOnlyWhatIsMissing() {
        val a = AdSpec("a", "A", "https://x/a.mp4")
        assertEquals(a, AdPrefetch.missing(0, a))
        assertNull(AdPrefetch.missing(1, a))
        assertNull(AdPrefetch.missing(0, null))
    }
}

class NativeAdsPlanTest {
    @Test
    fun noPointsInTheFirstOrLastFiveMinutesOrForShortFiles() {
        assertTrue(VodAds.planBreaks(500.0, 10, emptyList(), emptyList()).isEmpty())
        assertTrue(VodAds.planBreaks(7200.0, 0, emptyList(), emptyList()).isEmpty())
        val p = VodAds.planBreaks(2400.0, 10, emptyList(), emptyList())
        assertEquals(listOf(600, 1200, 1800), p)
        assertTrue(p.all { it >= 300 && it <= 2400 - 300 })
    }

    @Test
    fun pointsSnapToSeamsAndSkipIntrosAndCredits() {
        val ch = listOf(ChapterSpec("a", 590.0), ChapterSpec("b", 1230.0), ChapterSpec("c", 2000.0))
        val p = VodAds.planBreaks(2700.0, 10, ch, emptyList())
        assertTrue(590 in p && 1230 in p, "nudged onto the chapter starts: $p")
        val seg = listOf(SegmentSpec("Intro", 540.0, 700.0), SegmentSpec("Outro", 2300.0, 2700.0))
        val q = VodAds.planBreaks(2700.0, 10, emptyList(), seg)
        assertTrue(q.none { it in 538..702 }, "out of the intro: $q")
        assertTrue(q.contains(703), "right after the intro: $q")
        assertTrue(q.all { it <= 2300 - 30 }, "nothing in the credits: $q")
    }

    @Test
    fun automaticSpacingFollowsTheRunningTime() {
        assertEquals(8, VodAds.suggestEveryMin(22 * 60.0))
        assertEquals(12, VodAds.suggestEveryMin(50 * 60.0))
        assertEquals(25, VodAds.suggestEveryMin(120 * 60.0))
        assertEquals(12, VodAds.everyMinutes(-1, 3000.0))
        assertEquals(20, VodAds.everyMinutes(20, 3000.0))
    }

    @Test
    fun aPointPlayedThroughIsDueOnceAndAJumpedPointIsTaken() {
        val taken = HashSet<Int>()
        val b = VodBreaks(listOf(600, 1200), taken)
        assertNull(b.tick(0.0, 0.25, 0.25))
        assertNull(b.tick(599.8, 599.99, 0.25))
        assertEquals(600, b.tick(599.9, 600.1, 0.25))
        assertTrue(600 in taken)
        assertNull(b.tick(600.1, 600.35, 0.25), "not again")
        // a late poll (the main thread stalled 3 s) still catches the seam
        assertEquals(1200, b.tick(1198.0, 1201.0, 3.0))
        // a seek over a point takes it without an ad
        val t2 = HashSet<Int>()
        val b2 = VodBreaks(listOf(600, 1200), t2)
        assertNull(b2.tick(100.0, 700.0, 0.25))
        assertTrue(600 in t2)
        assertFalse(1200 in t2)
        // a resume at a saved position: the points behind the first tick are passed
        val t3 = HashSet<Int>()
        val b3 = VodBreaks(listOf(600, 1200), t3)
        assertNull(b3.tick(1500.0, 1500.25, 0.25))
        assertEquals(setOf(600, 1200), t3.toSet())
    }

    @Test
    fun theAdOfTheNextPointIsChosenShortlyBefore() {
        val b = VodBreaks(listOf(600, 1200), HashSet())
        assertNull(b.prefetchPoint(500.0))
        assertEquals(600, b.prefetchPoint(580.0))
        assertEquals(600, b.prefetchPoint(599.0))
        assertNull(b.prefetchPoint(601.0), "behind the playhead")
    }
}

class NativeSportsDirectorTest {
    @Test
    fun noLbarYetWhateverTheBreakClass() {
        assertFalse(SportsAds.NATIVE_CAN_SQUEEZE)
        for (sec in listOf(20.0, 90.0, 200.0, null)) {
            val d = SportsAdDirector(sec, true, null, seededRnd(5))
            for (i in 0 until 4) {
                d.startCreative(1920.0, 1080.0, false)
                val f = d.frame(1920.0, 1080.0, 1920.0, 1080.0, null, emptyList(), 30.0, 0)
                assertEquals(SportsLayout.FULL, f.out.layout)
                assertNull(f.out.main, "the channel's picture is never scaled")
                assertNull(f.out.squeezeScale)
            }
        }
    }

    @Test
    fun partsKeepInsideTheTvSafeAreaAndOffTheChannelsMarks() {
        val d = SportsAdDirector(120.0, true, null, seededRnd(2))
        d.startCreative(1920.0, 1080.0, false)
        // a score bug bottom-left and a logo top-left (fractions of the picture)
        val bugs = listOf(Frac(0.02, 0.86, 0.2, 0.1), Frac(0.02, 0.03, 0.08, 0.1))
        val f = d.frame(1920.0, 1080.0, 1920.0, 1080.0, null, bugs, 30.0, 0)
        val safe = f.out.safe
        assertTrue(Math.abs(safe.x - 96.0) < 0.01, "5 % of 1920")
        assertTrue(Math.abs(safe.y - 54.0) < 0.01, "5 % of 1080")
        val marks = bugs.map { SRect(it.x * 1920, it.y * 1080, it.w * 1920, it.h * 1080) }
        for (r in listOfNotNull(f.out.bug, f.out.banner, f.out.lowerThird)) {
            assertTrue(r.x >= safe.x - 0.01 && r.y >= safe.y - 0.01 && r.x + r.w <= safe.x + safe.w + 0.01 && r.y + r.h <= safe.y + safe.h + 0.01, "inside the safe area: $r")
            assertTrue(marks.none { it.hits(r) }, "never over a mark: $r")
        }
        assertNotNull(f.out.bug)
    }

    @Test
    fun partsComeAndGoOnTheScript() {
        val d = SportsAdDirector(120.0, true, null, seededRnd(4))
        d.startCreative(1920.0, 1080.0, false)
        val dur = 30.0
        val s = SportsAds.chromeScript(SportsLayout.FULL, dur, true, d.cls)
        val lt = assertNotNull(s.lowerThird)
        val bn = assertNotNull(s.banner)
        val at0 = d.frame(1920.0, 1080.0, 1920.0, 1080.0, null, emptyList(), dur, 0)
        assertFalse(at0.lowerThirdOn)
        assertFalse(at0.bannerOn)
        assertTrue(at0.bugOn)
        assertTrue(d.frame(1920.0, 1080.0, 1920.0, 1080.0, null, emptyList(), dur, (lt.at + 100).toLong()).lowerThirdOn)
        assertTrue(d.frame(1920.0, 1080.0, 1920.0, 1080.0, null, emptyList(), dur, (bn.at + 100).toLong()).bannerOn)
        assertFalse(d.frame(1920.0, 1080.0, 1920.0, 1080.0, null, emptyList(), dur, (bn.at + bn.dur + 10).toLong()).bannerOn)
        // a 4 s creative has no parts but the stinger
        val tiny = d.frame(1920.0, 1080.0, 1920.0, 1080.0, null, emptyList(), 4.0, 100)
        assertFalse(tiny.bugOn)
        assertFalse(tiny.lowerThirdOn)
    }

    @Test
    fun bannerStyleRotatesAndRemembersAcrossBreaks() {
        val d = SportsAdDirector(90.0, true, BannerVariant.SLIDE, seededRnd(8))
        var prev: BannerVariant? = BannerVariant.SLIDE
        for (i in 0 until 10) {
            d.startCreative(1920.0, 1080.0, false)
            val v = d.frame(1920.0, 1080.0, 1920.0, 1080.0, null, emptyList(), 30.0, 0).variant
            assertTrue(v != prev)
            prev = v
        }
        assertEquals(prev, d.lastVariantUsed)
    }

    @Test
    fun theChannelsOwnWindowIsUsedOnATvToo() {
        val d = SportsAdDirector(90.0, true, null, seededRnd(1))
        d.startCreative(1920.0, 1080.0, true)
        val box = Frac(0.2, 0.15, 0.6, 0.6)
        val f = d.frame(1920.0, 1080.0, 1920.0, 1080.0, box, emptyList(), 30.0, 0)
        val banner = assertNotNull(f.out.banner)
        assertTrue(banner.x >= 0.2 * 1920 && banner.x + banner.w <= 0.8 * 1920 + 0.01, "the parts stay inside the window: $banner")
    }

    @Test
    fun sportsFlagFollowsTheWeb() {
        assertTrue(SportsAds.isSportsLive(true, false))
        assertTrue(SportsAds.isSportsLive(false, true))
        assertFalse(SportsAds.isSportsLive(false, false))
    }
}

class NativeMarkPlacementTest {
    @Test
    fun aMarkIsCopiedFromWhereItIsOnTheSurfaceAndDrawnWhereItIsOnAir() {
        // a 16:9 picture on a 1920 x 1200 stage: letterboxed top and bottom
        val frame = AdBox.frameRect(1920.0, 1200.0, 1920.0, 1080.0)
        val p = MarkPlacement.place(listOf(Frac(0.8, 0.05, 0.1, 0.1)), frame, 1920, 1080)
        assertEquals(1, p.size)
        assertEquals(1536, p[0].srcLeft)
        assertEquals(54, p[0].srcTop)
        assertEquals(192, p[0].w)
        assertEquals(108, p[0].h)
        assertEquals(1536, p[0].dstX)
        assertEquals(60 + 54, p[0].dstY)
    }

    @Test
    fun tinyOrOutOfRangeMarksAreClamped() {
        val frame = Frac(0.0, 0.0, 1280.0, 720.0)
        val p = MarkPlacement.place(listOf(Frac(0.999, 0.999, 0.5, 0.5), Frac(0.0, 0.0, 0.0001, 0.0001)), frame, 1280, 720)
        assertEquals(2, p.size)
        assertTrue(p[0].srcLeft + p[0].w <= 1280 && p[0].srcTop + p[0].h <= 720)
        assertTrue(p[1].w >= 2 && p[1].h >= 2)
        assertTrue(MarkPlacement.place(listOf(Frac(0.1, 0.1, 0.1, 0.1)), frame, 0, 0).isEmpty(), "no surface size yet")
    }
}
