package com.evsiu.cinema.core

import kotlin.test.Test
import kotlin.test.assertEquals

class PlayReportTest {
    @Test
    fun spiderManOnTheZidoo() {
        val r = PlayReport(openedAtMs = 1_000)
        r.videoDecoder = "OMX.amlogic.hevc.decoder.awesome2"
        r.video = PlayReport.videoLine("video/hevc", "hvc1.2.4.L153", 3840, 1608, 23.976f, 6)
        r.audio = PlayReport.audioLine("audio/true-hd", 8)
        r.passthrough = "TRUEHD"
        r.dvDecoderBlocked = true
        r.firstFrame(2_350)
        r.firstFrame(9_000) // only the first counts
        r.modeSwitches = 1
        repeat(7) { r.error("ERROR_CODE_IO_NETWORK_CONNECTION_FAILED") }
        val m = r.toMap(nowMs = 61_000, positionMs = 58_400)
        assertEquals("video/hevc hvc1.2.4.L153 3840x1608 23.976fps PQ", m["video"])
        assertEquals("audio/true-hd 8ch", m["audio"])
        assertEquals(1_350L, m["firstFrameMs"])
        assertEquals(58L, m["watchedSec"])
        assertEquals(60L, m["openSec"])
        assertEquals(PlayReport.MAX_ERRORS, (m["errors"] as List<*>).size)
        assertEquals(true, m["dvDecoderBlocked"])
    }

    @Test
    fun unknownPartsStayOut() {
        assertEquals("video/avc", PlayReport.videoLine("video/avc", null, 0, 0, -1f, 0))
        assertEquals("audio/mp4a-latm", PlayReport.audioLine("audio/mp4a-latm", -1))
    }
}
