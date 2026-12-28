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
        // the real list is back (21 Dec's, without TrueHD in it): everything as before but the AC-4 it never lists
        val back = PassthroughResolver.resolve(e.copy(hdmi = setOf(Passthrough.AC3, Passthrough.DTS, Passthrough.DTS_HD, Passthrough.EAC3, Passthrough.EAC3_JOC)))
        assertTrue(!back.bare)
        assertEquals(all - Passthrough.AC4, back.formats)
        // an Android that says nothing about its sink is not doubted
        assertEquals(all, PassthroughResolver.resolve(e.copy(hdmi = emptySet())).formats)
        // a plain Dolby Digital sink the box agrees with: nothing to correct
        assertTrue(!PassthroughResolver.resolve(e.copy(media3 = setOf(Passthrough.AC3))).bare)
    }

    @Test
    fun ac4NeedsASinkThatListsIt() {
        // the Zidoo claims AC-4, the Vizio's list doesn't have it (28 Dec 2026): the server converts instead of silence
        val box = zidoo.copy(media3 = zidoo.media3 + Passthrough.AC4 + Passthrough.TRUEHD, hdmi = zidoo.hdmi - Passthrough.TRUEHD)
        val r = PassthroughResolver.resolve(box)
        assertEquals(setOf(Passthrough.AC4), r.unheard)
        assertTrue(Passthrough.AC4 !in r.formats && Passthrough.TRUEHD in r.formats, "TrueHD is never dropped for a missing line")
        assertEquals(setOf("audio/ac3"), r.decoders(setOf("audio/ac3", "audio/ac4")))
        // a TV that lists it, and an Android that says nothing about its sink, keep it
        for (h in listOf(box.hdmi + Passthrough.AC4, emptySet())) {
            val k = PassthroughResolver.resolve(box.copy(hdmi = h))
            assertTrue(Passthrough.AC4 in k.formats && "audio/ac4" in k.decoders(setOf("audio/ac4")))
        }
    }

    @Test
    fun theOutputsOwnListDecidesWhatPasses() {
        val atmos = Passthrough.EAC3_JOC
        // Soundbar audio "PCM" and "Dolby Digital": the box could pass Atmos, this player's output doesn't
        assertEquals(emptySet<Passthrough>(), PassthroughResolver.fixedList(zidoo, SoundOutput.PCM))
        assertEquals(setOf(Passthrough.AC3), PassthroughResolver.fixedList(zidoo, SoundOutput.DOLBY_DIGITAL))
        assertEquals(null, PassthroughResolver.reaches(atmos, PassthroughResolver.fixedList(zidoo, SoundOutput.DOLBY_DIGITAL)!!))
        assertEquals(emptySet<Passthrough>(), PassthroughResolver.fixedList(zidoo.copy(media3 = emptySet()), SoundOutput.DOLBY_DIGITAL))
        // best: the added lossless formats count, although Media3 doesn't know them; nothing added = Media3's live list
        assertEquals(Passthrough.TRUEHD, PassthroughResolver.reaches(Passthrough.TRUEHD, PassthroughResolver.fixedList(zidoo, SoundOutput.BEST)!!))
        assertEquals(null, PassthroughResolver.fixedList(zidoo.copy(direct = emptyMap()), SoundOutput.BEST))
        // an older receiver gets the part it knows
        assertEquals(Passthrough.EAC3, PassthroughResolver.reaches(atmos, setOf(Passthrough.EAC3)))
        assertEquals(Passthrough.DTS, PassthroughResolver.reaches(Passthrough.DTS_HD, setOf(Passthrough.DTS)))
        assertEquals(null, PassthroughResolver.reaches(Passthrough.TRUEHD, setOf(Passthrough.AC3)))
    }

    @Test
    fun refusedRoundTrip() {
        assertEquals("DTS_HD,TRUEHD", PassthroughResolver.formatRefused(setOf(P.getValue("TRUEHD"), P.getValue("DTS_HD"))))
        assertEquals(setOf(Passthrough.TRUEHD, Passthrough.DTS_HD), PassthroughResolver.parseRefused("TRUEHD, DTS_HD,bogus"))
        assertEquals(emptySet(), PassthroughResolver.parseRefused(null))
    }
}
