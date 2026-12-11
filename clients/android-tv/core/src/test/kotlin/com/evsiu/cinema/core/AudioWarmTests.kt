package com.evsiu.cinema.core

import kotlin.test.Test
import kotlin.test.assertEquals

class AudioWarmTests {
    @Test
    fun warmsEveryOtherLanguageAtThePlayhead() {
        val m = "http://nas:8473/api/stream/tok123/evsiu/master.m3u8"
        assertEquals(listOf("http://nas:8473/api/stream/tok123/evsiu/a/3/1562.m4s?warm=1"), AudioWarm.urls(m, listOf(3, 5), 5, 6_000_000))
        assertEquals(listOf("http://nas:8473/api/stream/tok123/evsiu/a/4/0.m4s?warm=1", "http://nas:8473/api/stream/tok123/evsiu/a/5/0.m4s?warm=1"), AudioWarm.urls("$m?x=1", listOf(3, 4, 5, 3), 3, 0))
    }

    @Test
    fun nothingWithoutTheSidecarOrAKnownTrack() {
        assertEquals(emptyList(), AudioWarm.urls("http://nas/api/stream/t/videos/x/master.m3u8", listOf(1, 2), 1, 1000))
        assertEquals(emptyList(), AudioWarm.urls("http://nas/api/stream/t/evsiu/master.m3u8", listOf(1, 2), null, 1000))
    }
}

class AudioSwitchTests {
    @Test
    fun onlyAnHlsRenditionSwitchKeepsThePictureGoing() {
        assertEquals(false, AudioSwitch.seekAfter(isHls = true, tunneling = false))
        assertEquals(true, AudioSwitch.seekAfter(isHls = false, tunneling = false))
        assertEquals(true, AudioSwitch.seekAfter(isHls = true, tunneling = true))
    }

    @Test
    fun aSwitchResumesOnOnePieceOfTheNewSoundNotSixSeconds() {
        assertEquals(false, AudioSwitch.resumeNow(rebuffering = true, bufferedUs = 400_000, sinceSwitchMs = 300))
        assertEquals(true, AudioSwitch.resumeNow(rebuffering = true, bufferedUs = 3_840_000, sinceSwitchMs = 600))
        // a slow network long after the switch, a first start, or no switch at all: the player's own rule
        assertEquals(null, AudioSwitch.resumeNow(rebuffering = true, bufferedUs = 3_840_000, sinceSwitchMs = 9_000))
        assertEquals(null, AudioSwitch.resumeNow(rebuffering = false, bufferedUs = 3_840_000, sinceSwitchMs = 300))
        assertEquals(null, AudioSwitch.resumeNow(rebuffering = true, bufferedUs = 3_840_000, sinceSwitchMs = -1))
    }
}
