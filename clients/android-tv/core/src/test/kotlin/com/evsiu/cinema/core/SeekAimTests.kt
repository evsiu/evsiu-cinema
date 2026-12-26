package com.evsiu.cinema.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class SeekAimTests {
    @Test
    fun onlyTheServersOwnStreamsAreTold() {
        assertEquals("http://nas:8473/api/stream/tok/evsiu/aim?sec=61", SeekAim.url("http://nas:8473/api/stream/tok/evsiu/master.m3u8", 61_900))
        assertEquals("http://nas:8473/api/stream/tok/evsiu/aim?sec=5", SeekAim.url("http://nas:8473/api/stream/tok/Videos/x/stream?static=true", 5_000))
        assertEquals(null, SeekAim.url("http://nas:8473/api/live/hls/t/c.m3u8", 5_000))
        assertEquals(null, SeekAim.url("file:///x/film.mkv", 5_000))
    }

    @Test
    fun aSpotIsToldOnceAndOnlyWhenThePlayerDoesNotHoldIt() {
        assertTrue(SeekAim.needed(600_000, null, 10_000, 60_000))
        assertFalse(SeekAim.needed(30_000, null, 10_000, 60_000))
        assertFalse(SeekAim.needed(605_000, 600_000, 10_000, 60_000))
        assertTrue(SeekAim.needed(620_000, 600_000, 10_000, 60_000))
        assertTrue(SeekAim.needed(5_000, null, 10_000, 60_000))
    }
}
