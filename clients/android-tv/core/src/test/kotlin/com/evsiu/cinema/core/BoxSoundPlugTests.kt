package com.evsiu.cinema.core

import kotlin.test.Test
import kotlin.test.assertEquals

class BoxSoundPlugTest {
    private val list = """"outputData":[{"name":"HDMI","tag":"HDMI","enable":true},{"name":"OPT\/COAX","tag":"SPDIF","enable":true},{"name":"L\/R analog audio","tag":"AV","enable":true},{"name":"USB audio output","tag":"USB","enable":false}]"""

    @Test
    fun readsTheSelectedPlug() {
        val at = { i: Int -> BoxSoundPlug.selected("""{"status":200,"inputIndex":0,$list,"outputIndex":$i}""") }
        assertEquals("HDMI", at(0))
        assertEquals("SPDIF", at(1))
        assertEquals(listOf(false, true, true, false), listOf(0, 1, 2, 3).map { BoxSoundPlug.silentOverHdmi(at(it)) })
    }

    @Test
    fun saysNothingWhenTheBoxDoesNot() {
        for (b in listOf(null, "", "not json", "[]", """{"status":805}""", """{"outputIndex":9,$list}""", """{"outputIndex":-1,$list}""")) {
            assertEquals(null, BoxSoundPlug.selected(b))
            assertEquals(false, BoxSoundPlug.silentOverHdmi(BoxSoundPlug.selected(b)))
        }
    }
}
