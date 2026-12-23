package com.evsiu.cinema.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class VoiceLinkTest {
    private fun view(uri: String) = VoiceLink.path(VoiceLink.ACTION_VIEW, uri, null)

    @Test
    fun spokenWordsFromASearchIntent() {
        assertEquals("/voice?q=severance%20season%202", VoiceLink.path(VoiceLink.ACTION_SEARCH, null, "severance season 2"))
        assertEquals("/voice?q=dune", VoiceLink.path(VoiceLink.ACTION_PLAY_FROM_SEARCH, null, "  dune \n"))
        assertNull(VoiceLink.path(VoiceLink.ACTION_SEARCH, null, ""))
        assertNull(VoiceLink.path(VoiceLink.ACTION_SEARCH, null, null))
        assertNull(VoiceLink.path("android.intent.action.MAIN", null, "dune"))
        assertNull(VoiceLink.path(null, null, "dune"))
    }

    @Test
    fun playLinkWithWordsOrParts() {
        assertEquals("/voice?q=severance%20season%202%20episode%203", view("evsiu://play?q=severance%20season%202%20episode%203"))
        assertEquals("/voice?q=severance%20season%202", view("evsiu://play?q=severance+season+2"))
        assertEquals("/voice?q=the%20movie%20Dune%20from%202021", view("evsiu://play?title=Dune&type=movie&year=2021"))
        assertEquals("/voice?q=the%20show%20Andor%20season%201%20episode%206", view("evsiu://play?title=Andor&type=show&season=1&episode=6"))
        assertEquals("/voice?q=Am%C3%A9lie", view("evsiu://play?title=Am%C3%A9lie"))
        assertEquals("/voice?q=Dune", view("evsiu://play?title=Dune&year=abc&season=x&type=banana"))
        assertNull(view("evsiu://play"))
        assertNull(view("evsiu://play?type=movie"))
    }

    @Test
    fun resumeNextSearchTitlePlayById() {
        assertEquals("/voice?q=resume", view("evsiu://resume"))
        assertEquals("/voice?q=next%20episode", view("evsiu://next/"))
        assertEquals("/search?q=dune%20part%20two", view("evsiu://search?q=dune%20part%20two"))
        assertEquals("/title/movie/tmdb-438631", view("evsiu://title/movie/tmdb-438631"))
        assertEquals("/play/tmdb-tv-900101", view("evsiu://play/tmdb-tv-900101"))
        assertNull(view("evsiu://title/person/tmdb-1"))
        assertNull(view("evsiu://play/../../etc"))
        assertNull(view("evsiu://play/a/b"))
        assertNull(view("evsiu://title/movie/id with space"))
    }

    @Test
    fun otherSchemesAndOddInputAreIgnored() {
        assertNull(view("https://evil.example/voice?q=x"))
        assertNull(view("javascript:alert(1)"))
        assertNull(view("evsiu://unknown?q=x"))
        assertNull(view(""))
        assertNull(VoiceLink.path(VoiceLink.ACTION_VIEW, null, null))
        assertNull(view("evsiu://play?q=%ZZ"))
        assertNull(view("evsiu://play?q=" + "a".repeat(700)))
    }

    @Test
    fun wordsAreCleanedAndCapped() {
        assertEquals("a b", VoiceLink.clean("a\u0000\u0007  b\t"))
        assertNull(VoiceLink.clean("\u0000 \n"))
        assertEquals(160, VoiceLink.clean("x".repeat(500))!!.length)
        assertEquals("%22%3C%26%3E%27", VoiceLink.encode("\"<&>'"))
        assertEquals("a-b_c.d~e", VoiceLink.encode("a-b_c.d~e"))
    }

    @Test
    fun theShellKeepsItsTvLayoutFlag() {
        assertEquals("/voice?q=dune&layout=tv", VoiceLink.withTvLayout("/voice?q=dune"))
        assertEquals("/?layout=tv", VoiceLink.withTvLayout("/"))
    }

    @Test
    fun aLinkFromAnotherAppIsMarkedSoBackReturnsThere() {
        val url = "http://nas:8095" + VoiceLink.withTvLayout(VoiceLink.linked("/play/tmdb-tv-1"))
        assertEquals("http://nas:8095/play/tmdb-tv-1?link=1&layout=tv", url)
        assertTrue(VoiceLink.isLinked(url))
        assertEquals("/profiles?pick=a&next=%2F&link=1", VoiceLink.linked("/profiles?pick=a&next=%2F"))
        assertFalse(VoiceLink.isLinked("http://nas:8095/search?q=link%3D1&layout=tv"))
        assertFalse(VoiceLink.isLinked("http://nas:8095/?layout=tv"))
        assertFalse(VoiceLink.isLinked(null))
        // the page opened again after a rescue is still the same visit
        assertEquals("/title/movie/tmdb-1?link=1", PageRescue.path("http://nas:8095", "http://nas:8095/title/movie/tmdb-1?link=1&layout=tv"))
    }
}

class SessionActionsTest {
    private fun has(mask: Long, a: Long) = mask and a == a

    @Test
    fun valuesAreTheAndroidPlaybackStateConstants() {
        assertEquals(1L, SessionActions.STOP)
        assertEquals(2L, SessionActions.PAUSE)
        assertEquals(4L, SessionActions.PLAY)
        assertEquals(8L, SessionActions.REWIND)
        assertEquals(16L, SessionActions.SKIP_TO_PREVIOUS)
        assertEquals(32L, SessionActions.SKIP_TO_NEXT)
        assertEquals(64L, SessionActions.FAST_FORWARD)
        assertEquals(256L, SessionActions.SEEK_TO)
        assertEquals(512L, SessionActions.PLAY_PAUSE)
    }

    @Test
    fun vodAdvertisesWhatFireOsVoiceNeeds() {
        val m = SessionActions.mask(adRunning = false, hasNext = true, live = false, liveWindowKnown = false)
        for (a in listOf(SessionActions.PLAY, SessionActions.PAUSE, SessionActions.PLAY_PAUSE, SessionActions.SEEK_TO, SessionActions.SKIP_TO_NEXT, SessionActions.SKIP_TO_PREVIOUS)) assertTrue(has(m, a), "action $a")
    }

    @Test
    fun noNextEpisodeNoSkipToNext() {
        val m = SessionActions.mask(adRunning = false, hasNext = false, live = false, liveWindowKnown = false)
        assertTrue(!has(m, SessionActions.SKIP_TO_NEXT))
        assertTrue(has(m, SessionActions.SKIP_TO_PREVIOUS))
    }

    @Test
    fun anAdCanOnlyBeStopped() {
        assertEquals(SessionActions.STOP, SessionActions.mask(adRunning = true, hasNext = true, live = false, liveWindowKnown = true))
    }

    @Test
    fun liveSeeksOnlyOnceTheWindowIsKnown() {
        val before = SessionActions.mask(adRunning = false, hasNext = true, live = true, liveWindowKnown = false)
        assertTrue(!has(before, SessionActions.SEEK_TO) && !has(before, SessionActions.FAST_FORWARD) && !has(before, SessionActions.REWIND))
        assertTrue(has(before, SessionActions.PAUSE) && has(before, SessionActions.SKIP_TO_NEXT))
        val after = SessionActions.mask(adRunning = false, hasNext = true, live = true, liveWindowKnown = true)
        assertTrue(has(after, SessionActions.SEEK_TO))
    }

    @Test
    fun voiceSeeksStayInsideTheFile() {
        assertEquals(0L, SessionActions.clampSeek(-5_000, 3_600_000, false))
        assertEquals(120_000L, SessionActions.clampSeek(120_000, 3_600_000, false))
        assertEquals(3_599_000L, SessionActions.clampSeek(3_700_000, 3_600_000, false), "one second before the end")
        assertEquals(0L, SessionActions.clampSeek(5_000, 800, false), "shorter than a second")
        assertEquals(99_999_999L, SessionActions.clampSeek(99_999_999, 0, false), "unknown duration: unchanged")
        assertEquals(500_000L, SessionActions.clampSeek(500_000, 100_000, true), "live: the window clamps it")
    }

    @Test
    fun profilesPickAndGoOn() {
        assertEquals("/profiles", VoiceLink.path(VoiceLink.ACTION_VIEW, "evsiu://profiles", null))
        assertEquals("/profiles?pick=u-1&next=%2Fplay%2Ftmdb-movie-1", VoiceLink.path(VoiceLink.ACTION_VIEW, "evsiu://profiles?pick=u-1&next=/play/tmdb-movie-1", null))
        assertEquals("/profiles?pick=u-1&next=%2F", VoiceLink.path(VoiceLink.ACTION_VIEW, "evsiu://profiles?pick=u-1", null))
        // only the app's own screens: never another site or a settings page
        assertEquals("/profiles?pick=u-1&next=%2F", VoiceLink.path(VoiceLink.ACTION_VIEW, "evsiu://profiles?pick=u-1&next=//evil.example", null))
        assertEquals("/profiles?pick=u-1&next=%2F", VoiceLink.path(VoiceLink.ACTION_VIEW, "evsiu://profiles?pick=u-1&next=/settings", null))
        assertEquals("/profiles", VoiceLink.path(VoiceLink.ACTION_VIEW, "evsiu://profiles?pick=../x", null))
    }
}
