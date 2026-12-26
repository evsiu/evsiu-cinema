package com.evsiu.cinema.core

import kotlin.test.Test
import kotlin.test.assertEquals

class TrackMatchTests {
    private fun t(i: Int, lang: String, codec: String) = TrackSpec(i, lang, lang, codec, false, null, null)
    private val odyssey = listOf(FileTrack("2", "en", "audio/vnd.dts.hd"), FileTrack("3", "en", "audio/eac3"), FileTrack("4", "pt", "audio/eac3"))

    @Test
    fun everyTrackOfTheFileIsFoundInAnyOrder() {
        val tracks = listOf(t(1, "eng", "dts"), t(2, "eng", "eac3"), t(3, "por", "eac3"))
        for (l in listOf(tracks, tracks.reversed())) assertEquals(listOf(0, 1, 2), listOf(1, 2, 3).map { TrackMatch.find(l, it, odyssey) })
        assertEquals(3, TrackMatch.indexOf(tracks, 2, odyssey))
    }

    @Test
    fun aTrackThatIsNotInTheFileHasNoServerIndex() {
        val tracks = listOf(t(1, "eng", "dts"), t(2, "eng", "eac3"))
        assertEquals(null, TrackMatch.indexOf(tracks, -1, emptyList()))
        assertEquals(null, TrackMatch.indexOf(tracks, -1, odyssey))
    }

    @Test
    fun aListThatLeavesATwinOutStillFindsTheRightLanguage() {
        val tracks = listOf(t(1, "eng", "dts"), t(3, "por", "eac3"))
        assertEquals(2, TrackMatch.find(tracks, 3, odyssey))
        assertEquals(null, TrackMatch.indexOf(tracks, 1, odyssey))
    }

    @Test
    fun separateSubtitleFilesShiftTheServersNumbers() {
        val tracks = listOf(t(6, "eng", "dts"), t(7, "eng", "eac3"), t(8, "por", "eac3"))
        assertEquals(listOf(0, 1, 2), listOf(6, 7, 8).map { TrackMatch.find(tracks, it, odyssey) })
    }

    @Test
    fun mergedIdsAndATrackThePlayerSkipped() {
        val file = listOf(FileTrack("0:2", "en", "audio/true-hd"), FileTrack("0:4", "es", "audio/ac3"))
        val tracks = listOf(t(1, "eng", "truehd"), t(2, "fre", "wmav2"), t(3, "spa", "ac3"))
        assertEquals(1, TrackMatch.find(tracks, 3, file))
        assertEquals(-1, TrackMatch.find(tracks, 2, file))
    }

    @Test
    fun aSubtitleFileBesideTheFilmIsNotInTheFilm() {
        val file = listOf(FileTrack("0:5", "en", "application/x-subrip"), FileTrack("0:6", "es", "application/pgs"), FileTrack("1:ext-0", "ar", "text/vtt"))
        val tracks = listOf(t(0, "ara", "subrip"), t(5, "eng", "subrip"), t(6, "spa", "PGSSUB"))
        assertEquals(listOf(-1, 0, 1), listOf(0, 5, 6).map { TrackMatch.find(tracks, it, file) })
    }

    @Test
    fun withoutNumbersTheSameLanguageAndCodecDecide() {
        val file = listOf(FileTrack(null, "en", "audio/ac3"), FileTrack(null, "fr", "audio/ac3"))
        assertEquals(1, TrackMatch.find(listOf(t(2, "fre", "ac3"), t(1, "eng", "ac3")), 2, file))
        assertEquals(-1, TrackMatch.find(listOf(t(1, "eng", "ac3")), 9, file))
    }
}

class CueWindowsTests {
    private val vtt = "WEBVTT\n\n00:29.000 --> 00:31.500\n<i>Hello</i>\nthere\n\n01:00:00.000 --> 01:00:02.000 line:5\n{\\an8}Up\n"

    @Test
    fun readsCues() {
        assertEquals(listOf(TextCue(29.0, 31.5, "<i>Hello</i>\nthere"), TextCue(3600.0, 3602.0, "Up")), CueWindows.parse(vtt))
    }

    @Test
    fun asksAheadOnceAndShowsACueAcrossWindowsOnce() {
        val c = CueWindows("http://h/s/5")
        assertEquals(listOf(0, 1), c.wanted(3.0, 0))
        assertEquals(listOf(2), c.wanted(20.0, 0))
        c.loaded(0, vtt)
        assertEquals(listOf("<i>Hello</i>\nthere"), c.at(30.5))
        c.loaded(1, vtt)
        assertEquals(1, c.at(30.5).size)
        assertEquals(emptyList(), c.at(31.5))
        assertEquals("http://h/s/5/1.vtt", c.url(1))
    }

    @Test
    fun aLateServerIsAskedAgainFiveTimesThenAfterARest() {
        val c = CueWindows("b")
        var now = 0L
        repeat(CueWindows.MAX_TRIES) {
            assertEquals(true, 0 in c.wanted(0.0, now))
            c.failed(0, now)
            assertEquals(false, 0 in c.wanted(0.0, now + 100))
            now += CueWindows.RETRY_MS
        }
        assertEquals(false, 0 in c.wanted(0.0, now))
        assertEquals(true, 0 in c.wanted(0.0, now + CueWindows.REST_MS))
        c.failed(0, now + CueWindows.REST_MS)
        c.seeked()
        assertEquals(true, 0 in c.wanted(0.0, now))
    }

    @Test
    fun theAddressComesFromTheStreamsServer() {
        assertEquals("http://h:8473/api/stream/t/evsiu/s/5", CueWindows.absolute("/api/stream/t/evsiu/s/5", "http://h:8473/api/stream/t/videos/x"))
        assertEquals("https://a/b", CueWindows.absolute("https://a/b", "http://h/x"))
        assertEquals(null, CueWindows.absolute(null, "http://h/x"))
    }
}
