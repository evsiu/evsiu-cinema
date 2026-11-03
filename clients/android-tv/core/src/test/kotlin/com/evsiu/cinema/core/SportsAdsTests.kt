package com.evsiu.cinema.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

private fun creatives(n: Int): List<AdSpec> = (0 until n).map { AdSpec("a$it", "Sponsor $it", "https://x/a$it.mp4") }
private fun seeded(start: Long): () -> Double {
    var s = start
    return { s = (s * 1664525L + 1013904223L) % 4294967296L; s.toDouble() / 4294967296.0 }
}
private fun near(a: Double, b: Double): Boolean = Math.abs(a - b) < 0.01
private val web = SportsCaps(canSqueeze = true, landscape = true)
private val tvCaps = SportsCaps(canSqueeze = false, landscape = true)

class SportsAdsPlanTest {
    @Test
    fun classAndLayout() {
        assertEquals(SportsBreakClass.UNKNOWN, SportsAds.classify(null))
        assertEquals(SportsBreakClass.SHORT, SportsAds.classify(45.0))
        assertEquals(SportsBreakClass.STANDARD, SportsAds.classify(90.0))
        assertEquals(SportsBreakClass.LONG, SportsAds.classify(150.0))
        assertEquals(SportsLayout.LBAR, SportsAds.layoutFor(SportsBreakClass.SHORT, web, false, 0))
        assertEquals(listOf(SportsLayout.FULL, SportsLayout.LBAR, SportsLayout.FULL, SportsLayout.LBAR), (0..3).map { SportsAds.layoutFor(SportsBreakClass.LONG, web, false, it) })
        assertEquals(SportsLayout.FULL, SportsAds.layoutFor(SportsBreakClass.SHORT, tvCaps, false, 0))
        assertEquals(SportsLayout.FULL, SportsAds.layoutFor(SportsBreakClass.SHORT, web, true, 0))
        assertEquals(SportsLayout.FULL, SportsAds.layoutFor(SportsBreakClass.UNKNOWN, web, false, 0))
    }

    @Test
    fun chromeTimings() {
        val s = SportsAds.chromeScript(SportsLayout.FULL, 30.0, true, SportsBreakClass.STANDARD)
        assertEquals(700, s.stingerMs)
        val lt = assertNotNull(s.lowerThird)
        val bn = assertNotNull(s.banner)
        assertTrue(lt.at >= 700)
        assertTrue(bn.at >= lt.at + lt.dur)
        assertTrue(bn.at + bn.dur <= 30000)
        val l = SportsAds.chromeScript(SportsLayout.LBAR, 20.0, false, SportsBreakClass.SHORT)
        assertEquals(Window(0, 20000), l.banner)
        assertNull(l.lowerThird)
        assertEquals(450, l.stingerMs)
        val tiny = SportsAds.chromeScript(SportsLayout.FULL, 4.0, false, SportsBreakClass.UNKNOWN)
        assertNull(tiny.lowerThird); assertNull(tiny.banner); assertFalse(tiny.bug)
    }

    @Test
    fun planRunsToTheEndAndNeverRepeats() {
        val plan = SportsAds.planBreak(creatives(4), 70.0, web, false, null, null, seeded(1))
        assertEquals(listOf(0L, 15000L, 30000L, 45000L, 60000L), plan.map { it.atMs })
        assertTrue(plan[4].clipped)
        assertFalse(plan[3].clipped)
        for (seed in 1L..100L) {
            val p = SportsAds.planBreak(creatives(2 + (seed % 4).toInt()), 200.0, web, false, "a0", BannerVariant.SLIDE, seeded(seed))
            assertTrue(p[0].creative.id != "a0")
            assertTrue(p[0].variant != BannerVariant.SLIDE)
            for (k in 1 until p.size) {
                assertTrue(p[k].creative.id != p[k - 1].creative.id)
                assertTrue(p[k].variant != p[k - 1].variant)
            }
        }
        assertEquals(listOf("a0", "a0", "a0"), SportsAds.planBreak(creatives(1), 40.0, web, false, null, null, seeded(2)).map { it.creative.id })
        assertTrue(SportsAds.planBreak(emptyList(), 40.0, web, false, null, null, seeded(2)).isEmpty())
        assertEquals(20, SportsAds.planBreak(creatives(3), null, web, false, null, null, seeded(2)).size)
    }
}

class SportsAdLayoutTest {
    private fun hitsAny(r: SRect?, marks: List<SRect>) = r != null && marks.any { r.hits(it) }

    @Test
    fun tvKeepsOverscanAndIgnoresWindowAndLbar() {
        val l = SportsAdLayout.layout(1920.0, 1080.0, 1920.0, 1080.0, Frac(0.1, 0.1, 0.5, 0.5), emptyList(), true, SportsLayout.FULL)
        assertEquals(SRect(0.0, 0.0, 1920.0, 1080.0), l.ad)
        assertTrue(near(96.0, l.safe.x))
        assertTrue(near(54.0, l.safe.y))
        assertEquals(SportsLayout.FULL, SportsAdLayout.layout(1920.0, 1080.0, 1920.0, 1080.0, null, emptyList(), true, SportsLayout.LBAR).layout)
        assertEquals(SportsLayout.FULL, SportsAdLayout.layout(390.0, 844.0, 1920.0, 1080.0, null, emptyList(), false, SportsLayout.LBAR).layout)
    }

    @Test
    fun lbarSqueezesTopLeftAndKeepsTheFrameParts() {
        val l = SportsAdLayout.layout(1920.0, 1080.0, 1920.0, 1080.0, null, emptyList(), false, SportsLayout.LBAR)
        val m = assertNotNull(l.main)
        assertTrue(near(16.0 / 9.0, m.w / m.h))
        val k = assertNotNull(l.squeezeScale)
        assertTrue(k > 0.6 && k < 0.75)
        val banner = assertNotNull(l.banner)
        assertTrue(banner.y >= m.y + m.h)
        val bug = assertNotNull(l.bug)
        assertFalse(bug.hits(m)); assertFalse(bug.hits(banner))
        assertNull(l.lowerThird)
    }

    @Test
    fun neverCoversTheChannelsMarks() {
        val bugs = listOf(Frac(0.02, 0.86, 0.2, 0.1), Frac(0.9, 0.88, 0.07, 0.08))
        val marks = bugs.map { SRect(it.x * 1920, it.y * 1080, it.w * 1920, it.h * 1080) }
        val l = SportsAdLayout.layout(1920.0, 1080.0, 1920.0, 1080.0, null, bugs, false, SportsLayout.FULL)
        assertNotNull(l.bug); assertNotNull(l.banner); assertNull(l.lowerThird)
        assertFalse(hitsAny(l.bug, marks)); assertFalse(hitsAny(l.banner, marks)); assertTrue(assertNotNull(l.banner).w < l.safe.w)
        val corners = listOf(Frac(0.0, 0.0, 0.2, 0.2), Frac(0.8, 0.0, 0.2, 0.2), Frac(0.0, 0.8, 0.2, 0.2), Frac(0.8, 0.8, 0.2, 0.2))
        val all = SportsAdLayout.layout(1920.0, 1080.0, 1920.0, 1080.0, null, corners, false, SportsLayout.FULL)
        assertNull(all.bug)
    }

    @Test
    fun partsStayInsideTheChannelWindow() {
        val l = SportsAdLayout.layout(1920.0, 1080.0, 1920.0, 1080.0, Frac(0.1, 0.12, 0.6, 0.7), emptyList(), false, SportsLayout.FULL)
        assertTrue(near(192.0, l.ad.x))
        assertTrue(near(1152.0, l.ad.w))
        for (r in listOf(l.bug, l.banner, l.lowerThird)) {
            val p = assertNotNull(r)
            assertTrue(p.x >= 192.0 - 0.01 && p.x + p.w <= 192.0 + 1152.0 + 0.01 && p.y >= 129.6 - 0.01 && p.y + p.h <= 129.6 + 756.0 + 0.01)
        }
        assertTrue(l.cover)
        assertFalse(SportsAdLayout.layout(1920.0, 1080.0, 1920.0, 1080.0, Frac(0.0, 0.3, 1.0, 0.4), emptyList(), false, SportsLayout.FULL).cover)
    }
}
