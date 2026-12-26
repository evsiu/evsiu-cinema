package com.evsiu.cinema.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

/** The same cases as the web player's list (tests/unit/usability-round.test.ts) */
class SubtitleMenuTest {
    private fun t(i: Int, group: String?, label: String, format: String? = null) = TrackSpec(i, label, "eng", null, false, null, format, group = group)

    @Test
    fun saysTheLanguageNotTheFileFormat() {
        assertEquals("English", SubtitleMenu.name(t(1, null, "English · Blu-ray (PGS)")))
        assertEquals("Spanish", SubtitleMenu.name(t(1, null, "Spanish (ASS)")))
        assertEquals("English (SDH)", SubtitleMenu.name(t(1, null, "English (SDH)")))
        assertEquals("Classic Greek", SubtitleMenu.name(t(1, null, "Classic Greek")))
        assertEquals("PGS", SubtitleMenu.name(t(1, null, "PGS")))
        assertEquals("eng", SubtitleMenu.name(t(1, null, "")))
    }

    @Test
    fun knowsATranslatedTrackAndSaysWhatTheCopyLacks() {
        assertEquals("English", SubtitleMenu.madeInto(t(900000, null, "English · Translated")))
        assertNull(SubtitleMenu.madeInto(t(3, null, "French")))
        val s = PlaySpec.parse("""{"url":"http://h/v","languageNotes":{"audio":"This copy has no English audio."}}""")
        assertEquals("This copy has no English audio.", s.audioNote)
        assertNull(s.subtitleNote)
        assertNull(PlaySpec.parse("""{"url":"http://h/v"}""").audioNote)
    }

    @Test
    fun oneRowALanguageFirst() {
        val l = SubtitleMenu.split(listOf(t(1, "eng|", "English (Forced)"), t(2, "eng|", "English · Blu-ray (PGS)", "burn-in"), t(3, "eng|", "English", "vtt"), t(4, "spa|", "Spanish (SDH)")))
        assertEquals(listOf(3, 4), l.main.map { it.index })
        assertEquals(listOf(1, 2), l.others.map { it.index })
    }

    @Test
    fun anOlderWebBuildKeepsTheFlatList() {
        val l = SubtitleMenu.split(listOf(t(1, null, "English (Forced)"), t(2, null, "English")))
        assertEquals(listOf(1, 2), l.main.map { it.index })
        assertEquals(emptyList(), l.others)
    }

    @Test
    fun readsWhatTheEndCardOffers() {
        assertEquals(MoreSpec("movie", "tmdb-movie-1", "Dune"), MoreSpec.parse("""{"type":"more","kind":"movie","id":"tmdb-movie-1","title":"Dune"}"""))
        assertNull(MoreSpec.parse("""{"type":"guide","channelId":"c"}"""))
        assertNull(MoreSpec.parse("not json"))
    }
}
