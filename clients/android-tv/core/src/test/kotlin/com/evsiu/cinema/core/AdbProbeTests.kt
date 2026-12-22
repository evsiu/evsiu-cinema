package com.evsiu.cinema.core

import kotlin.test.Test
import kotlin.test.assertEquals

class AdbProbeTest {
    @Test
    fun helloIsTheAdbConnectPacket() {
        val h = AdbProbe.hello()
        assertEquals(31, h.size)
        assertEquals("CNXN", String(h, 0, 4, Charsets.US_ASCII))
        // magic = command xor 0xffffffff
        assertEquals((0x4e584e43).inv() and 0xff, h[20].toInt() and 0xff)
        assertEquals(7, h[12].toInt())
        assertEquals("host::", String(h, 24, 6, Charsets.US_ASCII))
    }

    @Test
    fun replies() {
        assertEquals("closed", AdbProbe.describe(false, null))
        assertEquals("silent", AdbProbe.describe(true, null))
        assertEquals("AUTH", AdbProbe.describe(true, "AUTH\u0001\u0000".toByteArray()))
        assertEquals("CNXN", AdbProbe.describe(true, "CNXNxxxx".toByteArray()))
        assertEquals("other", AdbProbe.describe(true, "HTTP".toByteArray()))
    }
}
