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
}

class AudioAheadTests {
    @Test
    fun fetchesThePlaylistInitAndTheNextPiecesOfAWarmedLanguage() {
        val w = "http://nas:8473/api/stream/tok123/evsiu/a/8/79.m4s?warm=1"
        assertEquals(
            listOf(
                "http://nas:8473/api/stream/tok123/evsiu/a/8.m3u8",
                "http://nas:8473/api/stream/tok123/evsiu/a/8/init.mp4",
                "http://nas:8473/api/stream/tok123/evsiu/a/8/79.m4s?ahead=1",
                "http://nas:8473/api/stream/tok123/evsiu/a/8/80.m4s?ahead=1",
                "http://nas:8473/api/stream/tok123/evsiu/a/8/81.m4s?ahead=1",
                "http://nas:8473/api/stream/tok123/evsiu/a/8/82.m4s?ahead=1",
            ),
            AudioWarm.aheadUrls(w),
        )
        assertEquals(emptyList(), AudioWarm.aheadUrls("http://nas/api/stream/t/videos/x/hls1/main/3.mp4"))
    }

    @Test
    fun keptUnderTheUrlMedia3AsksFor() {
        assertEquals("http://nas/api/stream/t/evsiu/a/8/80.m4s", AudioWarm.key("http://nas/api/stream/t/evsiu/a/8/80.m4s?ahead=1"))
        assertEquals("http://nas/api/stream/t/evsiu/a/8.m3u8", AudioWarm.key("http://nas/api/stream/t/evsiu/a/8.m3u8"))
    }
}

class AudioResumeTests {
    @Test
    fun rightAfterASwitchOneSecondOfNewSoundIsEnough() {
        assertEquals(true, AudioResume.startNow(nowMs = 10_400, switchedAtMs = 10_000, bufferedUs = 1_200_000))
        assertEquals(false, AudioResume.startNow(nowMs = 10_400, switchedAtMs = 10_000, bufferedUs = 400_000))
    }

    @Test
    fun anyOtherStallKeepsTheNormalRule() {
        assertEquals(false, AudioResume.startNow(nowMs = 30_000, switchedAtMs = 10_000, bufferedUs = 5_000_000))
        assertEquals(false, AudioResume.startNow(nowMs = 30_000, switchedAtMs = 0, bufferedUs = 5_000_000))
    }
}
