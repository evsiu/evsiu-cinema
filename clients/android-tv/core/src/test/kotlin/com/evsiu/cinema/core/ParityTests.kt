package com.evsiu.cinema.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class TrickplayTest {
    private val tp = TrickplaySpec("http://nas:8095/api/stream/t/Videos/a/Trickplay/320/{index}.jpg", 320, 180, 10, 10, 10.0, 250)

    @Test
    fun tileMathMatchesTheWebPlayer() {
        // shared/resume.ts trickplayTile: idx = clamp(floor(pos / interval)); sheet = idx / (cols*rows)
        assertEquals(TrickTile(0, 0, 0, 0, 0, 320, 180), tp.tile(0.0))
        assertEquals(TrickTile(0, 3, 0, 960, 0, 320, 180), tp.tile(35.0))
        assertEquals(TrickTile(0, 9, 9, 2880, 1620, 320, 180), tp.tile(999.0))
        assertEquals(TrickTile(1, 0, 0, 0, 0, 320, 180), tp.tile(1000.0))
        assertEquals(TrickTile(2, 9, 4, 2880, 720, 320, 180), tp.tile(99_999.0), "past the end clamps to the last thumbnail (idx 249)")
        assertEquals(TrickTile(0, 0, 0, 0, 0, 320, 180), tp.tile(-5.0))
        assertEquals(3, tp.sheetCount)
        assertEquals("http://nas:8095/api/stream/t/Videos/a/Trickplay/320/2.jpg", tp.sheetUrl(2))
    }

    @Test
    fun parsesAndToleratesPercentEncodedBraces() {
        val enc = """{"urlTemplate":"http://nas/x/%7Bindex%7D.jpg","width":160,"height":90,"tileCols":10,"tileRows":6,"intervalSec":1,"count":60}"""
        val t = assertNotNull(TrickplaySpec.parse(Json.parse(enc).obj()))
        assertEquals("http://nas/x/{index}.jpg", t.urlTemplate)
        assertEquals(1, t.sheetCount, "60 thumbnails on a 10x6 sheet = one sheet")
        assertEquals(TrickTile(0, 5, 1, 800, 90, 160, 90), t.tile(15.0))
    }

    @Test
    fun refusesUnusableTemplates() {
        fun p(s: String) = TrickplaySpec.parse(Json.parse(s).obj())
        val ok = """"width":160,"height":90,"tileCols":10,"tileRows":6,"intervalSec":1,"count":60"""
        assertNull(p("""{"urlTemplate":"/relative/{index}.jpg",$ok}"""))
        assertNull(p("""{"urlTemplate":"http://nas/no-placeholder.jpg",$ok}"""))
        assertNull(p("""{"urlTemplate":"http://nas/{index}.jpg","width":0,"height":90,"tileCols":10,"tileRows":6,"intervalSec":1,"count":60}"""))
        assertNull(p("""{"urlTemplate":"http://nas/{index}.jpg","width":1,"height":9,"tileCols":10,"tileRows":6,"intervalSec":0,"count":60}"""))
        assertNull(TrickplaySpec.parse(null))
    }

    @Test
    fun specCarriesTrickplayChaptersPrevAndPrefs() {
        val s = PlaySpec.parse(
            """{"url":"http://nas/a","trickplay":{"urlTemplate":"http://nas/{index}.jpg","width":160,"height":90,"tileCols":10,"tileRows":6,"intervalSec":2,"count":600},
               "chapters":[{"name":"Two","startSec":600},{"name":"One","startSec":0}],"prev":{"titleId":"t","episodeId":"e0","label":"S1E1"},
               "prefs":{"flow":true,"autoplayNext":false,"stillWatching":true,"subtitleSize":"large","subtitleStyle":"box","audioLang":"en"}}""",
        )
        assertEquals(10, s.trickplay?.sheetCount)
        assertEquals(listOf("One", "Two"), s.chapters.map { it.name }, "sorted by start")
        assertEquals("e0", s.prev?.episodeId)
        assertEquals(PlayPrefs(true, false, true, "large", "box", "en"), s.prefs)
    }

    @Test
    fun olderWebBuildsKeepTheOldBehaviour() {
        val s = PlaySpec.parse("""{"url":"http://nas/a"}""")
        assertNull(s.trickplay)
        assertNull(s.prev)
        assertEquals(PlayPrefs(), s.prefs)
        assertTrue(s.prefs.autoplayNext && !s.prefs.stillWatching && !s.prefs.flow)
    }

    @Test
    fun chapterNavigation() {
        val c = listOf(ChapterSpec("A", 0.0), ChapterSpec("B", 300.0), ChapterSpec("C", 900.0))
        assertEquals("B", Chapters.at(c, 450.0)?.name)
        assertNull(Chapters.at(emptyList(), 5.0))
        assertEquals(900.0, Chapters.nextStart(c, 450.0))
        assertNull(Chapters.nextStart(c, 905.0))
        assertEquals(300.0, Chapters.previousStart(c, 450.0), "more than 3 s in: back to this chapter's start")
        assertEquals(0.0, Chapters.previousStart(c, 301.0), "within 3 s: the one before")
        assertNull(Chapters.previousStart(c, 1.0))
    }
}

class SegmentsParityTest {
    @Test
    fun commercialMarkersGetNoSkipButton() {
        val seg = listOf(SegmentSpec("Commercial", 100.0, 160.0), SegmentSpec("Intro", 200.0, 260.0))
        assertNull(Segments.active(seg, 120.0))
        assertEquals("Intro", Segments.active(seg, 210.0)?.type)
    }
}

class UpNextTest {
    @Test
    fun creditsStartPrefersTheOutroSegmentThenALateChapter() {
        val seg = listOf(SegmentSpec("Intro", 10.0, 70.0), SegmentSpec("Outro", 2500.0, 2700.0))
        assertEquals(2500.0, UpNext.creditsStartSec(seg, emptyList(), 2700.0))
        val ch = listOf(ChapterSpec("Opening", 0.0), ChapterSpec("End Credits", 2400.0))
        assertEquals(2400.0, UpNext.creditsStartSec(emptyList(), ch, 2700.0))
        assertNull(UpNext.creditsStartSec(emptyList(), listOf(ChapterSpec("Credits (cold open)", 100.0)), 2700.0), "an early 'credits' chapter is not the end")
    }

    @Test
    fun anEarlyOutroMarkerIsNotTrustedLikeTheWebPlayer() {
        // shared/up-next-rules.ts creditsStart: a mis-detected Outro early in the episode would open the card and autoplay the next one
        assertNull(UpNext.creditsStartSec(listOf(SegmentSpec("Outro", 300.0, 360.0)), emptyList(), 2700.0))
        assertNull(UpNext.creditsStartSec(listOf(SegmentSpec("Outro", 2699.0, 2700.0)), emptyList(), 2700.0))
        assertEquals(2400.0, UpNext.creditsStartSec(listOf(SegmentSpec("Outro", 300.0, 360.0)), listOf(ChapterSpec("End Credits", 2400.0)), 2700.0))
        assertNull(UpNext.creditsStartSec(emptyList(), listOf(ChapterSpec("The Weekend", 2400.0)), 2700.0), "'end' only as a word")
        assertNull(UpNext.creditsStartSec(emptyList(), emptyList(), 0.0))
    }

    @Test
    fun nearEndWithoutCreditsIsTheLast20sOr10Percent() {
        assertFalse(UpNext.nearEnd(2670.0, 2700.0, null))
        assertTrue(UpNext.nearEnd(2681.0, 2700.0, null))
        assertFalse(UpNext.nearEnd(50.0, 60.0, null), "10 % of a 60 s file is 6 s, so 10 s left is not yet near the end")
        assertTrue(UpNext.nearEnd(55.0, 60.0, null))
        assertTrue(UpNext.nearEnd(2500.0, 2700.0, 2500.0))
        assertFalse(UpNext.nearEnd(2499.0, 2700.0, 2500.0))
        assertFalse(UpNext.nearEnd(10.0, 0.0, null))
    }

    @Test
    fun countsDownTenSecondsThenAdvances() {
        val u = UpNextController(enabled = true, stillWatching = false)
        assertEquals(UpNextStep.NONE, u.update(1000, false, true))
        assertEquals(UpNextStep.SHOW, u.update(2000, true, true))
        assertEquals(10, u.secondsLeft)
        assertEquals(UpNextStep.NONE, u.update(2400, true, true))
        assertEquals(UpNextStep.UPDATE, u.update(3100, true, true))
        assertEquals(9, u.secondsLeft)
        assertEquals(UpNextStep.ADVANCE, u.update(12_100, true, true))
        assertFalse(u.showing)
        assertEquals(UpNextStep.NONE, u.update(12_600, true, true), "advances once")
    }

    @Test
    fun aPausedPictureKeepsItsCard() {
        val u = UpNextController(true, false)
        u.update(0, true, true)
        u.update(1000, true, true)
        val before = u.secondsLeft
        assertEquals(UpNextStep.NONE, u.update(60_000, true, false))
        assertEquals(before, u.secondsLeft)
        assertTrue(u.showing)
    }

    @Test
    fun watchCreditsDismissesUntilTheCreditsAreLeftAndReentered() {
        val u = UpNextController(true, false)
        u.update(0, true, true)
        u.update(500, true, true)
        u.dismiss()
        assertEquals(UpNextStep.NONE, u.update(1000, true, true))
        assertEquals(UpNextStep.NONE, u.update(30_000, true, true))
        assertEquals(UpNextStep.NONE, u.update(31_000, false, true), "seeked back out of the credits")
        assertEquals(UpNextStep.SHOW, u.update(32_000, true, true), "and in again: the card is re-armed")
    }

    @Test
    fun seekingOutOfTheCreditsClosesTheCard() {
        val u = UpNextController(true, false)
        u.update(0, true, true)
        u.update(100, true, true)
        assertEquals(UpNextStep.HIDE, u.update(500, false, true))
        assertFalse(u.showing)
    }

    @Test
    fun autoplayOffNeverShowsTheCard() {
        val u = UpNextController(false, false)
        assertEquals(UpNextStep.NONE, u.update(0, true, true))
        assertEquals(UpNextStep.NONE, u.update(20_000, true, true))
    }

    @Test
    fun stillWatchingAsksInsteadOfAdvancing() {
        val u = UpNextController(true, true)
        u.update(0, true, true)
        u.update(100, true, true)
        assertEquals(UpNextStep.ASK_STILL_WATCHING, u.update(10_200, true, true))
    }

    @Test
    fun previousRule() {
        assertEquals(TransportRules.Previous.PREVIOUS_EPISODE, TransportRules.previous(3.0, true, false))
        assertEquals(TransportRules.Previous.RESTART, TransportRules.previous(3.0, false, false))
        assertEquals(TransportRules.Previous.RESTART, TransportRules.previous(300.0, true, false))
        assertEquals(TransportRules.Previous.PREVIOUS_CHAPTER, TransportRules.previous(300.0, true, true))
    }
}

class RecoveryTest {
    @Test
    fun networkErrorsRetryInPlaceWithBackoffThenAskForANewSession() {
        val p = RecoveryPolicy(hls = true)
        val net = Fault(FaultKind.NETWORK)
        assertEquals(RecoveryAction(RecoveryStep.RETRY, 500, "network error, retry 1/3"), p.decide(net))
        assertEquals(1000, p.decide(net).delayMs)
        assertEquals(2000, p.decide(net).delayMs)
        val a = p.decide(net)
        assertEquals(RecoveryStep.RESESSION, a.step)
        assertEquals(500, a.delayMs)
    }

    @Test
    fun expiredOrGoneStreamsGetANewSessionAtOnce() {
        assertEquals(RecoveryStep.RESESSION, RecoveryPolicy(false).decide(Fault(FaultKind.NETWORK, 401)).step)
        assertEquals(RecoveryStep.RESESSION, RecoveryPolicy(true).decide(Fault(FaultKind.MEDIA, 404)).step)
        assertEquals(RecoveryStep.RESESSION, RecoveryPolicy(true).decide(Fault(FaultKind.LONG_PAUSE)).step)
    }

    @Test
    fun decodeFaultsRetryOnceThenTheWebPlayerTakesOver() {
        val p = RecoveryPolicy(true)
        assertEquals(RecoveryStep.RETRY, p.decide(Fault(FaultKind.DECODE)).step)
        val second = p.decide(Fault(FaultKind.DECODE))
        assertEquals(RecoveryStep.WEB_FALLBACK, second.step)
        assertTrue(second.reason.contains("decode"))
    }

    @Test
    fun givesUpAfterSixNewSessionsUnlessPlaybackWasHealthy() {
        val p = RecoveryPolicy(false)
        repeat(6) { assertEquals(RecoveryStep.RESESSION, p.decide(Fault(FaultKind.GONE)).step) }
        assertEquals(RecoveryStep.GIVE_UP, p.decide(Fault(FaultKind.GONE)).step)
        p.healthy()
        assertEquals(RecoveryStep.RESESSION, p.decide(Fault(FaultKind.GONE)).step)
    }

    @Test
    fun stallsRetryOnceThenResession() {
        val p = RecoveryPolicy(true)
        assertEquals(RecoveryStep.RETRY, p.decide(Fault(FaultKind.STALL)).step)
        assertEquals(RecoveryStep.RESESSION, p.decide(Fault(FaultKind.STALL)).step)
    }

    @Test
    fun longPauseThresholds() {
        assertFalse(RecoveryPolicy(true).longPause(29 * 60_000L))
        assertTrue(RecoveryPolicy(true).longPause(30 * 60_000L))
        assertFalse(RecoveryPolicy(false).longPause(3 * 3600_000L))
        assertTrue(RecoveryPolicy(false).longPause(4 * 3600_000L))
    }

    @Test
    fun exoErrorCodesMapToFaults() {
        assertEquals(Fault(FaultKind.AUTH, 403), ExoFault.fault(2004, 403))
        assertEquals(Fault(FaultKind.GONE, 404), ExoFault.fault(2004, 404))
        assertEquals(Fault(FaultKind.NETWORK, 503), ExoFault.fault(2004, 503))
        assertEquals(Fault(FaultKind.NETWORK), ExoFault.fault(2001, null))
        assertEquals(Fault(FaultKind.NETWORK), ExoFault.fault(2002, null))
        assertEquals(Fault(FaultKind.GONE, 404), ExoFault.fault(2005, null))
        assertEquals(Fault(FaultKind.DECODE), ExoFault.fault(4001, null))
        assertEquals(Fault(FaultKind.DECODE), ExoFault.fault(4003, null))
        assertEquals(Fault(FaultKind.UNSUPPORTED), ExoFault.fault(4005, null))
        assertEquals(Fault(FaultKind.MEDIA), ExoFault.fault(3001, null))
        assertEquals(Fault(FaultKind.MEDIA), ExoFault.fault(1002, null))
        assertEquals(Fault(FaultKind.MEDIA), ExoFault.fault(1000, null))
    }

    @Test
    fun stallWatchFiresWhenThePositionStopsWhileWantingToPlay() {
        val w = StallWatch(20_000)
        assertFalse(w.update(0, true, 1000))
        assertFalse(w.update(10_000, true, 1000))
        assertTrue(w.update(20_000, true, 1000))
        assertFalse(w.update(21_000, true, 1000), "re-armed after firing")
        assertFalse(w.update(30_000, false, 1000), "paused by the viewer is not a stall")
        assertFalse(w.update(60_000, true, 2000), "moving")
    }

    @Test
    fun errorEventCarriesTheRecoverHint() {
        val j = PlayerEvents.json(PlayerEvents.ERROR, "ps", 61.25, mapOf("code" to "ERROR_CODE_IO_BAD_HTTP_STATUS", "recover" to PlayerEvents.RECOVER_RESESSION))
        assertEquals("""{"type":"error","playSessionId":"ps","positionSec":61.3,"code":"ERROR_CODE_IO_BAD_HTTP_STATUS","recover":"resession"}""", j)
    }
}

class QualityGovernorTest {
    @Test
    fun twoStallsStepDownOneLevel() {
        val g = QualityGovernor()
        assertNull(g.stall(1000, 3, 4))
        val c = assertNotNull(g.stall(10_000, 3, 4))
        assertEquals(CapChange(false, 2, 2), c)
        assertEquals(2, g.cap)
    }

    @Test
    fun stallsOutsideTheWindowDoNotAdd() {
        val g = QualityGovernor()
        assertNull(g.stall(0, 3, 4))
        assertNull(g.stall(60_000, 3, 4))
    }

    @Test
    fun neverBelowTheLowestRendition() {
        val g = QualityGovernor()
        assertNull(g.stall(0, 0, 4))
        assertNull(g.stall(1000, 0, 4))
        assertNull(g.stall(1000, 1, 1), "a single rendition has nothing to step to")
    }

    @Test
    fun triesOneLevelUpAfterACleanStretchAndLiftsTheCapAtTheTop() {
        val g = QualityGovernor()
        g.stall(0, 2, 3)
        assertEquals(1, g.stall(1000, 2, 3)?.cap)
        assertNull(g.healthy(50_000, 3))
        val up = assertNotNull(g.healthy(100_000, 3))
        assertEquals(CapChange(true, -1, 2), up, "cap 1 → level 2 is the top: no cap any more")
        assertNull(g.healthy(300_000, 3), "nothing capped, nothing to lift")
    }

    @Test
    fun aQuickStallAfterGoingUpRevertsAndBlocksForTenMinutes() {
        val g = QualityGovernor()
        g.stall(0, 3, 5)
        g.stall(1000, 3, 5) // cap 2
        val up = assertNotNull(g.healthy(100_000, 5))
        assertEquals(CapChange(true, 3, 3), up)
        val back = assertNotNull(g.stall(120_000, 3, 5), "one stall is enough right after going up")
        assertEquals(false, back.up)
        assertEquals(2, g.cap)
        assertNull(g.healthy(400_000, 5), "blocked for ten minutes")
        assertNotNull(g.healthy(120_000 + 10 * 60_000 + 1, 5))
    }
}

class AudioPickTest {
    private fun t(lang: String, ch: Int, mime: String, def: Boolean = false, ok: Boolean = true) = AudioCandidate(lang, ch, mime, def, ok)

    @Test
    fun languageThenChannelsThenCodec() {
        val tracks = listOf(
            t("jpn", 6, "audio/eac3", def = true),
            t("eng", 2, "audio/mp4a-latm"),
            t("eng", 6, "audio/ac3"),
            t("eng", 6, "audio/eac3-joc"),
            t("eng", 8, "audio/true-hd"),
        )
        assertEquals(4, AudioPick.best(tracks, "en"))
        assertEquals(0, AudioPick.best(tracks, "ja"))
        assertEquals(4, AudioPick.best(tracks, "orig"), "no language preference: the richest track wins")
        assertEquals(4, AudioPick.best(tracks, null))
    }

    @Test
    fun unplayableTracksNeverWin() {
        val tracks = listOf(t("eng", 8, "audio/true-hd", ok = false), t("eng", 6, "audio/eac3-joc"), t("eng", 2, "audio/mp4a-latm"))
        assertEquals(1, AudioPick.best(tracks, "en"))
        assertEquals(-1, AudioPick.best(listOf(t("eng", 2, "audio/aac")), "en"), "nothing to choose between")
    }

    @Test
    fun defaultFlagBreaksTies() {
        val tracks = listOf(t("eng", 6, "audio/ac3"), t("eng", 6, "audio/ac3", def = true))
        assertEquals(1, AudioPick.best(tracks, "en"))
    }

    @Test
    fun iso639ThreeLetterCodesMatchTwoLetterPreferences() {
        val tracks = listOf(t("fre", 6, "audio/ac3"), t("deu", 6, "audio/ac3"))
        assertEquals(0, AudioPick.best(tracks, "fr"))
        assertEquals(1, AudioPick.best(tracks, "de"))
    }

    @Test
    fun labels() {
        assertEquals("Dolby Digital Plus Atmos", AudioPick.codecName("audio/eac3-joc"))
        assertEquals("Dolby TrueHD", AudioPick.codecName("audio/true-hd"))
        assertEquals("DTS-HD", AudioPick.codecName("audio/vnd.dts.hd"))
        assertEquals("DTS", AudioPick.codecName("audio/vnd.dts"))
        assertEquals("5.1", AudioPick.channelLabel(6))
        assertEquals("Stereo", AudioPick.channelLabel(2))
        assertNull(AudioPick.channelLabel(0))
    }

    @Test
    fun subtitleLook() {
        assertEquals(0.85f, SubtitleLook.sizeScale("small"))
        assertEquals(1.1f, SubtitleLook.sizeScale(null))
        assertEquals(1.4f, SubtitleLook.sizeScale("large"))
        assertEquals(SubtitleLook.Edge.NONE, SubtitleLook.edge("plain"))
        assertEquals(SubtitleLook.Edge.BOX, SubtitleLook.edge("box"))
        assertEquals(SubtitleLook.Edge.SHADOW, SubtitleLook.edge(null))
        assertEquals("large", SubtitleLook.nextSize("medium"))
        assertEquals("small", SubtitleLook.nextSize("large"))
        assertEquals("medium", SubtitleLook.nextSize("small"))
    }
}

class RemuxRecoveryTest {
    @Test
    fun aDamagedSpotInADirectPlayThatAlreadyPlayedIsRemuxedNotSentToTheWebPlayer() {
        val p = RecoveryPolicy(hls = false)
        p.played = true
        assertEquals(RecoveryStep.RETRY, p.decide(Fault(FaultKind.MEDIA)).step)
        val second = p.decide(Fault(FaultKind.MEDIA))
        assertEquals(RecoveryStep.REMUX, second.step)
        assertTrue(second.reason.contains("remux"))
    }

    @Test
    fun neverPlayedOrAlreadyHlsOrUnsupportedStillFallsBackToTheWebPlayer() {
        val fresh = RecoveryPolicy(hls = false)
        fresh.decide(Fault(FaultKind.DECODE))
        assertEquals(RecoveryStep.WEB_FALLBACK, fresh.decide(Fault(FaultKind.DECODE)).step)
        val hls = RecoveryPolicy(hls = true).also { it.played = true }
        hls.decide(Fault(FaultKind.MEDIA))
        assertEquals(RecoveryStep.WEB_FALLBACK, hls.decide(Fault(FaultKind.MEDIA)).step)
        val unsupported = RecoveryPolicy(hls = false).also { it.played = true }
        unsupported.decide(Fault(FaultKind.UNSUPPORTED))
        assertEquals(RecoveryStep.WEB_FALLBACK, unsupported.decide(Fault(FaultKind.UNSUPPORTED)).step)
    }

    @Test
    fun remuxCountsAsANewSession() {
        val p = RecoveryPolicy(hls = false, RecoveryOptions(maxResessions = 1)).also { it.played = true }
        p.decide(Fault(FaultKind.MEDIA))
        assertEquals(RecoveryStep.REMUX, p.decide(Fault(FaultKind.MEDIA)).step)
        p.decide(Fault(FaultKind.MEDIA))
        assertEquals(RecoveryStep.GIVE_UP, p.decide(Fault(FaultKind.MEDIA)).step)
    }
}

class UnplayableTest {
    @Test
    fun silentOrBlackPlaysAreFaultsAndAFileWithOnePlayableTrackIsNot() {
        assertEquals(null, Unplayable.fault(listOf(true), listOf(false, true)))
        assertEquals(null, Unplayable.fault(emptyList(), emptyList())) // tracks not known yet
        assertEquals(FaultKind.NO_SOUND, Unplayable.fault(listOf(true), listOf(false, false))?.kind)
        assertEquals(FaultKind.NO_PICTURE, Unplayable.fault(listOf(false), listOf(true))?.kind)
        assertEquals(FaultKind.NO_PICTURE, Unplayable.fault(listOf(false), listOf(false))?.kind)
    }

    @Test
    fun noSoundIsConvertedByTheServerFirstThenTheWebPlayerTakesOver() {
        assertEquals(RecoveryStep.REMUX, RecoveryPolicy(hls = false).decide(Fault(FaultKind.NO_SOUND)).step)
        assertEquals(RecoveryStep.WEB_FALLBACK, RecoveryPolicy(hls = true).decide(Fault(FaultKind.NO_SOUND)).step)
        assertEquals(RecoveryStep.WEB_FALLBACK, RecoveryPolicy(hls = false).decide(Fault(FaultKind.NO_PICTURE)).step)
    }
}

class AudioOrderTest {
    private fun t(index: Int, label: String, language: String) = TrackSpec(index, label, language, null, false, null, null)

    // the session's list as the web app sends it: English first, though the file has Japanese first
    private val session = listOf(t(2, "English", "eng"), t(1, "Japanese", "jpn"), t(3, "French", "fre"))

    @Test
    fun theMenuFollowsTheSessionsOrderNotTheFiles() {
        assertEquals(listOf(1, 0, 2), AudioOrder.menu(session, listOf(1 to null, 2 to null, 3 to null)))
        // the first track can't be played here and is left out: the others keep their own names
        assertEquals(listOf(0, 1), AudioOrder.menu(session, listOf(2 to null, 3 to null)))
        // renditions named by the server
        assertEquals(listOf(1, 0), AudioOrder.menu(session, listOf(null to "French", null to "English")))
    }

    @Test
    fun aTrackItCannotPlaceLeavesTheFilesOrder() {
        assertEquals(listOf(0, 1), AudioOrder.menu(session, listOf(null to "x", null to "y")))
        assertEquals(listOf(0, 1), AudioOrder.menu(emptyList(), listOf(1 to null, null to null)))
    }
}
