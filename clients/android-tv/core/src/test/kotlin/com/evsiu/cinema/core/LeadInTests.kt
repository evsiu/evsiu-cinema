package com.evsiu.cinema.core

import kotlin.test.*

class LeadInTest {
    @Test fun onlyDolbyFramesOf32ms() {
        assertTrue(LeadIn.AC3_SILENCE === LeadIn.frameFor(Passthrough.AC3, 48_000, 1536))
        assertTrue(LeadIn.EAC3_SILENCE === LeadIn.frameFor(Passthrough.EAC3, 48_000, 1536))
        assertTrue(LeadIn.EAC3_SILENCE === LeadIn.frameFor(Passthrough.EAC3_JOC, 48_000, 1536))
        assertNull(LeadIn.frameFor(Passthrough.TRUEHD, 48_000, 1536))
        assertNull(LeadIn.frameFor(Passthrough.DTS_HD, 48_000, 1536))
        assertNull(LeadIn.frameFor(null, 48_000, 1536))
        assertNull(LeadIn.frameFor(Passthrough.EAC3, 44_100, 1536))
        assertNull(LeadIn.frameFor(Passthrough.EAC3, 48_000, 256))
    }

    @Test fun theSilenceIsOneWholeFrame() {
        for (f in listOf(LeadIn.AC3_SILENCE, LeadIn.EAC3_SILENCE)) {
            assertEquals(1024, f.size)
            assertEquals(0x0B, f[0].toInt() and 0xFF)
            assertEquals(0x77, f[1].toInt() and 0xFF)
        }
        // E-AC-3: the header's own frame size (words - 1)
        val e = LeadIn.EAC3_SILENCE
        assertEquals(1024, ((((e[2].toInt() and 0x07) shl 8) or (e[3].toInt() and 0xFF)) + 1) * 2)
    }

    @Test fun coversTheAskedTime() {
        assertEquals(0, LeadIn.frames(0))
        assertEquals(8, LeadIn.frames(250)) // 256 ms
        assertEquals(32, LeadIn.frames(1000)) // 1024 ms
    }

    @Test fun theFilmStandsStillUntilTheSilenceIsOver() {
        assertEquals(0L, LeadIn.filmUs(0, 8))
        assertEquals(0L, LeadIn.filmUs(256_000, 8))
        assertEquals(40_000L, LeadIn.filmUs(296_000, 8))
        assertEquals(296_000L, LeadIn.filmUs(296_000, 0))
    }

    @Test fun theSilenceGoesInFirstEvenWhenTheStreamIsFull() {
        val feed = LeadInFeed(Passthrough.EAC3_JOC, 48_000, 250)
        assertTrue(feed.undecided)
        assertNotNull(feed.first(1536))
        var room = 3
        var silent = 0
        val write = { if (room > 0) { room--; silent++; true } else false }
        assertFalse(feed.pump(write)) // full after 3: the film's sound must wait
        room = 100
        assertTrue(feed.pump(write))
        assertEquals(8, silent)
        assertTrue(feed.pump(write)) // and no more silence afterwards
        assertEquals(8, silent)
        assertEquals(1_000_000L, feed.filmUs(1_256_000))
    }

    @Test fun aStreamItDoesNotFitIsLeftAlone() {
        val feed = LeadInFeed(Passthrough.EAC3, 48_000, 1000)
        assertNull(feed.first(256))
        assertFalse(feed.undecided)
        assertTrue(feed.pump { error("no silence belongs here") })
        assertEquals(700L, feed.filmUs(700))
    }

    @Test fun stepsGoRound() {
        var ms = 0
        val seen = LeadIn.STEPS.map { ms.also { ms = LeadIn.next(it) } }
        assertEquals(LeadIn.STEPS.toList(), seen)
        assertEquals(0, ms)
        assertTrue(LeadIn.DEFAULT_MS in LeadIn.STEPS)
    }
}

class SkipTimesTest {
    @Test fun oneLinePerSkip() {
        val s = SkipTimes()
        s.picture(5) // nothing began yet
        s.begin(1_000, 0)
        s.picture(1_300)
        s.picture(1_900) // only the first picture counts
        s.sound(1_520, 0)
        s.begin(5_000, 1_234_000)
        s.sound(5_400, 768)
        assertEquals(listOf("to 0 s: picture 300, sound 520", "to 1234 s: picture -1, sound 400 + 768"), s.lines())
    }

    @Test fun aResumeTimesOnlyTheSound() {
        val s = SkipTimes()
        s.begin(1_000, 60_000, resume = true)
        s.sound(1_040, 1024)
        assertEquals(listOf("resume at 60 s: sound 40 + 1024"), s.lines())
    }

    @Test fun keepsTheLatest() {
        val s = SkipTimes()
        repeat(SkipTimes.MAX + 3) { s.begin(it.toLong(), it * 1000L) }
        assertEquals(SkipTimes.MAX, s.lines().size)
        assertTrue(s.lines().first().startsWith("to 3 s"))
    }
}
