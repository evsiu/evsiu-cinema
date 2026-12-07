package com.evsiu.cinema.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class SoundOutputTest {
    private val stick = Fixtures.fireTvStick4k
    private val shield = Fixtures.shield

    @Test
    fun bestKeepsEverythingTheSinkTakes() {
        val a = CapabilityMapper.map(stick).audio
        assertTrue(a.eac3 && a.eac3Atmos && a.ac3)
        assertEquals("best", CapabilityMapper.map(stick).native!!.soundOutput)
    }

    @Test
    fun dolbyDigitalLeavesOnlyAc3() {
        val c = CapabilityMapper.map(stick.copy(soundOutput = SoundOutput.DOLBY_DIGITAL))
        assertTrue(c.audio.ac3)
        assertFalse(c.audio.eac3, "DD+ must not reach the player (it would pass through)")
        assertFalse(c.audio.eac3Atmos)
        assertTrue(c.passthrough, "AC-3 still passes through: 5.1 surround kept")
        assertEquals(6, c.audio.maxChannels)
        assertEquals("dd", c.native!!.soundOutput)
        val s = CapabilityMapper.map(shield.copy(soundOutput = SoundOutput.DOLBY_DIGITAL))
        assertFalse(s.audio.truehd || s.audio.dts || s.audio.dtsHd || s.losslessBitstream)
    }

    @Test
    fun pcmPassesNothingThrough() {
        val c = CapabilityMapper.map(stick.copy(soundOutput = SoundOutput.PCM))
        assertFalse(c.passthrough)
        assertFalse(c.audio.eac3Atmos || c.audio.truehd)
        // the device still decodes DD / DD+ to PCM itself
        assertTrue(c.audio.ac3 && c.audio.eac3)
    }

    @Test
    fun prefParsing() {
        assertEquals(SoundOutput.BEST, SoundOutput.fromPref(null))
        assertEquals(SoundOutput.DOLBY_DIGITAL, SoundOutput.fromPref("dd"))
        assertEquals(SoundOutput.PCM, SoundOutput.fromPref("pcm"))
        assertEquals(SoundOutput.BEST, AudioHealth.effective("auto", false))
        assertEquals(SoundOutput.DOLBY_DIGITAL, AudioHealth.effective("auto", true))
        assertEquals(SoundOutput.DOLBY_DIGITAL, AudioHealth.effective(null, true))
        assertEquals(SoundOutput.BEST, AudioHealth.effective("best", true), "an explicit Best wins over the fallback")
        assertEquals(SoundOutput.PCM, AudioHealth.effective("pcm", false))
    }
}

class AudioHealthTest {
    private var t = 0L
    private fun health() = AudioHealth { t }

    @Test
    fun aBurstOfUnderrunsTripsOnce() {
        val h = health()
        t = 10_000
        assertFalse(h.underrun(true))
        t = 20_000
        assertFalse(h.underrun(true))
        t = 30_000
        assertTrue(h.underrun(true))
        t = 31_000
        assertFalse(h.underrun(true), "only once")
        assertTrue(h.tripped)
    }

    @Test
    fun graceAfterStartAndSeek() {
        val h = health()
        t = 1_000; h.underrun(true); t = 2_000; h.underrun(true); t = 3_000
        assertFalse(h.underrun(true), "start-up underruns don't count")
        t = 50_000; h.underrun(true); t = 51_000; h.underrun(true)
        h.restart()
        t = 52_000
        assertFalse(h.underrun(true), "a seek clears the count and starts a grace period")
    }

    @Test
    fun spreadOutUnderrunsDontTrip() {
        val h = health()
        for (i in 1..10) {
            t = i * 61_000L
            assertFalse(h.underrun(true))
        }
    }

    @Test
    fun onlyHeavyPassthroughCounts() {
        val h = health()
        for (i in 1..5) {
            t = 10_000L + i * 1000
            assertFalse(h.underrun(false))
        }
        assertFalse(AudioHealth.heavy(Passthrough.AC3))
        assertFalse(AudioHealth.heavy(null))
        assertTrue(AudioHealth.heavy(Passthrough.EAC3_JOC))
        assertTrue(AudioHealth.heavy(Passthrough.TRUEHD))
    }
}
