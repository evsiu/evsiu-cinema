package com.evsiu.cinema.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class PassthroughEvidenceTest {
    private val P = Passthrough.entries.associateBy { it.name }

    /** the Zidoo Z9X 8K as seen 19 Dec: Media3 found the Dolby lossy formats only, the soundbar lists MAT + DTS-HD */
    private val zidoo = PassthroughEvidence(
        media3 = setOf(Passthrough.AC3, Passthrough.EAC3, Passthrough.EAC3_JOC, Passthrough.DTS),
        media3MaxChannels = 8,
        direct = mapOf(Passthrough.TRUEHD to 8, Passthrough.DTS_HD to 8, Passthrough.AC3 to 6),
        hdmi = setOf(Passthrough.AC3, Passthrough.EAC3, Passthrough.EAC3_JOC, Passthrough.DTS, Passthrough.DTS_HD, Passthrough.TRUEHD),
    )

    @Test
    fun losslessAddedWhenTrackOpensAndSinkListsIt() {
        val r = PassthroughResolver.resolve(zidoo)
        assertEquals(setOf(Passthrough.TRUEHD, Passthrough.DTS_HD), r.added)
        assertTrue(Passthrough.TRUEHD in r.formats && Passthrough.DTS_HD in r.formats && Passthrough.EAC3_JOC in r.formats)
        assertEquals(8, r.maxChannels)
        val caps = CapabilityMapper.map(Fixtures.shield.copy(passthrough = r.formats, maxChannels = r.maxChannels))
        assertTrue(caps.audio.truehd && caps.audio.dtsHd && caps.losslessBitstream)
    }

    @Test
    fun noGuessing() {
        // the sink lists TrueHD but the track never opened: not claimed (the server converts, as before)
        assertEquals(emptySet(), PassthroughResolver.resolve(zidoo.copy(direct = emptyMap())).added)
        // the track opens, but only as stereo: not a film layout
        assertEquals(emptySet(), PassthroughResolver.resolve(zidoo.copy(direct = mapOf(Passthrough.TRUEHD to 2))).added)
        // the track opens but the soundbar doesn't take it (plain ARC TV speakers)
        assertEquals(emptySet(), PassthroughResolver.resolve(zidoo.copy(hdmi = setOf(Passthrough.AC3))).added)
    }

    @Test
    fun refusedIsNeverClaimedAgain() {
        val r = PassthroughResolver.resolve(zidoo.copy(refused = setOf(Passthrough.TRUEHD, Passthrough.EAC3)))
        assertTrue(Passthrough.TRUEHD !in r.formats && Passthrough.TRUEHD !in r.added)
        assertTrue(Passthrough.EAC3 !in r.formats, "even Media3's own format, once its track failed here")
        assertTrue(Passthrough.DTS_HD in r.formats)
    }

    @Test
    fun otherBoxesUnchanged() {
        // a Shield / Fire TV whose Media3 set already holds everything: nothing added, nothing lost
        val all = setOf(Passthrough.AC3, Passthrough.EAC3, Passthrough.TRUEHD, Passthrough.DTS_HD)
        val r = PassthroughResolver.resolve(PassthroughEvidence(all, 8, mapOf(Passthrough.TRUEHD to 8), all))
        assertEquals(all, r.formats)
        assertEquals(emptySet(), r.added)
        assertEquals(8, r.maxChannels)
    }

    @Test
    fun bareSinkListIsBelievedOverTheBox() {
        // 22 Dec 2026: the Zidoo started with the soundbar on another input; every format still "opened", the film was silent
        val all = setOf(Passthrough.AC3, Passthrough.EAC3, Passthrough.EAC3_JOC, Passthrough.AC4, Passthrough.DTS, Passthrough.DTS_HD, Passthrough.TRUEHD)
        val e = PassthroughEvidence(all, 8, all.associateWith { if (it == Passthrough.AC3) 6 else 8 }, setOf(Passthrough.AC3))
        val r = PassthroughResolver.resolve(e)
        assertTrue(r.bare)
        assertEquals(setOf(Passthrough.AC3), r.formats)
        assertTrue(!CapabilityMapper.map(Fixtures.shield.copy(passthrough = r.formats, maxChannels = r.maxChannels)).losslessBitstream)
        // the real list is back (21 Dec's, without TrueHD in it): everything as before
        val back = PassthroughResolver.resolve(e.copy(hdmi = setOf(Passthrough.AC3, Passthrough.DTS, Passthrough.DTS_HD, Passthrough.EAC3, Passthrough.EAC3_JOC)))
        assertTrue(!back.bare)
        assertEquals(all, back.formats)
        // an Android that says nothing about its sink is not doubted
        assertEquals(all, PassthroughResolver.resolve(e.copy(hdmi = emptySet())).formats)
        // a plain Dolby Digital sink the box agrees with: nothing to correct
        assertTrue(!PassthroughResolver.resolve(e.copy(media3 = setOf(Passthrough.AC3))).bare)
    }

    @Test
    fun refusedRoundTrip() {
        assertEquals("DTS_HD,TRUEHD", PassthroughResolver.formatRefused(setOf(P.getValue("TRUEHD"), P.getValue("DTS_HD"))))
        assertEquals(setOf(Passthrough.TRUEHD, Passthrough.DTS_HD), PassthroughResolver.parseRefused("TRUEHD, DTS_HD,bogus"))
        assertEquals(emptySet(), PassthroughResolver.parseRefused(null))
    }
}
