package com.evsiu.cinema.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class DeviceInfoTest {
    @Test
    fun plainWords() {
        val r = DeviceReport(
            manufacturer = "Droidlogic", model = "Z9X 8K", sdkInt = 30, fireTv = false, appVersion = "0.1.0-main.264",
            displayMaxWidth = 3840, displayMaxHeight = 2160, hdrTypes = setOf(HdrType.HDR10_PLUS, HdrType.HDR10, HdrType.HLG),
            videoDecoders = emptyList(), passthrough = setOf(Passthrough.TRUEHD, Passthrough.DTS_HD, Passthrough.EAC3_JOC), maxChannels = 8,
            audioDecoders = emptySet(), ethernet = true, frameRateMatching = "display-mode",
            detail = mapOf("currentMode" to "3840x2160@59.940", "abis" to listOf("armeabi-v7a", "armeabi"), "adbLocal" to "silent"),
        )
        val m = com.evsiu.cinema.core.home.DeviceInfo.lines(r).toMap()
        assertEquals("Droidlogic Z9X 8K · Android API 30", m["Box"])
        assertEquals("now 3840x2160@59.940 · best 3840×2160 · HDR10, HDR10+, HLG", m["Picture"])
        assertEquals("DTS-HD MA / DTS:X, Dolby Atmos (DD+), Dolby TrueHD / Atmos · up to 8 channels", m["Sound to the soundbar"])
        assertEquals("matched to each film", m["Frame rate"])
        assertEquals("Ethernet", m["Network"])
        assertEquals("silent", m["Debugging (port 5555)"])
        assertTrue(m.getValue("App").contains("engines [armeabi-v7a, armeabi]"))
    }
}

class HomeLinkTest {
    @Test
    fun linesRoundTrip() {
        val lines = listOf("Box" to "Droidlogic Z9X 8K · 1.3.80_G", "Sound\tto bar" to "TrueHD\t, DTS-HD MA")
        val back = com.evsiu.cinema.core.home.HomeLink.unpackLines(com.evsiu.cinema.core.home.HomeLink.packLines(lines))
        assertEquals(listOf("Box" to "Droidlogic Z9X 8K · 1.3.80_G", "Sound to bar" to "TrueHD , DTS-HD MA"), back)
        assertEquals(emptyList<Pair<String, String>>(), com.evsiu.cinema.core.home.HomeLink.unpackLines(listOf("no tab", "\tleading")))
        assertEquals("com.evsiu.cinema.tv.homelink", com.evsiu.cinema.core.home.HomeLink.authority("com.evsiu.cinema.tv"))
    }
}
