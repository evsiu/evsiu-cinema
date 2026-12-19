package com.evsiu.cinema.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class HdrEvidenceTest {
    private val zidooAndroid = setOf(HdrType.DOLBY_VISION, HdrType.HDR10, HdrType.HLG)
    private val s95cHdrCap = """
        HDR10Plus Supported: 1
        HDR Static Metadata:
            Supported EOTF:
                Traditional SDR: 1
                Traditional HDR: 0
                SMPTE ST 2084: 1
                Hybrid Log-Gamma: 1
            Supported SMD type1: 1
    """.trimIndent()

    @Test
    fun zidooOnS95cDropsDolbyVisionAndKeepsHdr10Plus() {
        val sink = SinkHdr.parse("The Rx don't support DolbyVision", s95cHdrCap)
        assertEquals(SinkHdr(dv = false, hdr10 = true, hdr10plus = true, hlg = true), sink)
        val types = HdrResolver.resolve(zidooAndroid, sink)
        assertEquals(setOf(HdrType.HDR10, HdrType.HDR10_PLUS, HdrType.HLG), types)
        val caps = CapabilityMapper.map(Fixtures.shield.copy(hdrTypes = types))
        assertFalse(caps.hdr.dv)
        assertTrue(caps.hdr.hdr10 && caps.hdr.hdr10plus && caps.hdr.baseLayer)
    }

    @Test
    fun unreadableFilesChangeNothing() {
        assertEquals(SinkHdr.UNKNOWN, SinkHdr.parse(null, null))
        assertEquals(zidooAndroid, HdrResolver.resolve(zidooAndroid, SinkHdr.UNKNOWN))
        assertEquals(zidooAndroid, HdrResolver.resolve(zidooAndroid, SinkHdr.parse("", "garbage")))
    }

    @Test
    fun dolbyVisionTvKeepsDolbyVision() {
        val sink = SinkHdr.parse("DolbyVision RX support list:\n  2160p30hz: 1\n  2160p60hz: 1\n", s95cHdrCap)
        assertEquals(true, sink.dv)
        assertTrue(HdrType.DOLBY_VISION in HdrResolver.resolve(zidooAndroid, sink))
    }

    @Test
    fun hdr10PlusNeedsHdr10() {
        val sdrTv = SinkHdr.parse(null, "HDR10Plus Supported: 1\nSMPTE ST 2084: 0")
        assertEquals(emptySet(), HdrResolver.resolve(setOf(HdrType.HDR10), sdrTv))
    }
}
