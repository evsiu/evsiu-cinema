package com.evsiu.cinema.core

import kotlin.test.Test
import kotlin.test.assertEquals

class BoxSoundSettingsTest {
    /** Edison's Zidoo Z9X 8K, 28 Dec 2026, shortened */
    private fun body(decode: String = "RAW", ac3: Boolean = false, dts: Boolean = false, full: Boolean = false) =
        """{"status":200,"items":[{"title":"Decode","tag":"SettingsItemTagHDMIOutputRAW","selectTitle":"$decode"},{"title":"Downmix for AC3","tag":"SettingsItemHDMIAC3Output","switchStatus":$ac3},{"title":"Downmix for DTS","tag":"SettingsItemHDMIDTSOutput","switchStatus":$dts},{"title":"Volume passthrough mode","tag":"SettingsItemTagHDMIOutVolumePassthrough","switchStatus":$full}]}"""

    @Test
    fun rightSettingsSayNothing() {
        val s = BoxSoundSettings.parse(body())!!
        assertEquals(null, s.fault)
        assertEquals("decode RAW, downmix off, own volume", s.line())
        assertEquals("decode RAW, downmix off, full volume", BoxSoundSettings.parse(body(full = true))!!.line())
    }

    @Test
    fun aChangedSettingIsNamed() {
        assertEquals(BoxSoundSettings.Fault.NOT_RAW, BoxSoundSettings.parse(body(decode = "PCM", ac3 = true))!!.fault)
        assertEquals(BoxSoundSettings.Fault.DOWNMIX, BoxSoundSettings.parse(body(ac3 = true))!!.fault)
        assertEquals(BoxSoundSettings.Fault.DOWNMIX, BoxSoundSettings.parse(body(dts = true))!!.fault)
    }

    @Test
    fun otherBoxesSayNothing() {
        for (b in listOf(null, "", "not json", "[]", """{"status":804}""", """{"status":200,"items":[]}""", """{"items":[{"tag":"other"}]}""")) assertEquals(null, BoxSoundSettings.parse(b))
    }
}
