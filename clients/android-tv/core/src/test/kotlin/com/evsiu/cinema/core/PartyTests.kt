package com.evsiu.cinema.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class PartyTests {
    @Test
    fun parsesTheWebAppsCommandsAndIgnoresEverythingElse() {
        assertEquals(PartyCommand.Play(12.5), PartyCommand.parse("""{"cmd":"play","sec":12.5}"""))
        assertEquals(PartyCommand.Pause(null), PartyCommand.parse("""{"cmd":"pause"}"""))
        assertEquals(PartyCommand.Seek(600.0), PartyCommand.parse("""{"cmd":"seek","sec":600}"""))
        assertEquals(PartyCommand.End, PartyCommand.parse("""{"cmd":"end"}"""))
        assertEquals(PartyCommand.Status("Party · 3"), PartyCommand.parse("""{"cmd":"status","text":"Party · 3"}"""))
        val l = PartyCommand.parse("""{"cmd":"line","name":"Sam","text":"hi","mine":true}""") as PartyCommand.Line
        assertEquals("Sam", l.name)
        assertTrue(l.mine)
        assertFalse(l.sys)
        // a seek needs a place; negative or missing positions, junk, unknown commands: ignored
        assertNull(PartyCommand.parse("""{"cmd":"seek"}"""))
        assertEquals(PartyCommand.Play(null), PartyCommand.parse("""{"cmd":"play","sec":-4}"""))
        assertNull(PartyCommand.parse("""{"cmd":"exec","sec":1}"""))
        assertNull(PartyCommand.parse("not json"))
        assertNull(PartyCommand.parse("[1,2]"))
        assertNull(PartyCommand.parse("""{"cmd":"line"}"""))
        // overlong text is cut
        val long = PartyCommand.parse("""{"cmd":"line","name":"${"n".repeat(80)}","text":"${"x".repeat(900)}"}""") as PartyCommand.Line
        assertEquals(PartyCommand.TEXT_MAX, long.text.length)
        assertEquals(PartyCommand.NAME_MAX, long.name.length)
    }

    @Test
    fun aChangeThePartyAskedForIsNotReportedBack() {
        val echo = PartyEcho()
        echo.applied(PartyEvents.PAUSE, null, 1000)
        assertTrue(echo.isEcho(PartyEvents.PAUSE, 42.0, 1300))
        // used up: the viewer pausing again later is news
        assertFalse(echo.isEcho(PartyEvents.PAUSE, 42.0, 1400))
        echo.applied(PartyEvents.SEEK, 600.0, 2000)
        assertFalse(echo.isEcho(PartyEvents.SEEK, 30.0, 2100), "a seek somewhere else is the viewer's own")
        assertTrue(echo.isEcho(PartyEvents.SEEK, 601.2, 2200))
        echo.applied(PartyEvents.PLAY, null, 3000)
        assertFalse(echo.isEcho(PartyEvents.PLAY, 0.0, 5000), "too late to be the echo")
        assertFalse(echo.isEcho(PartyEvents.PAUSE, 0.0, 3100), "a different change")
    }

    @Test
    fun chatOverThePictureKeepsTheNewestFewForAWhile() {
        val feed = PartyFeed(keep = 3, showMs = 9000)
        for (i in 1..5) feed.add(PartyCommand.Line("Sam", "line $i", sys = false, mine = false), i * 1000L)
        assertEquals(listOf("line 3", "line 4", "line 5"), feed.visible(5000).map { it.text })
        assertEquals(listOf("line 4", "line 5"), feed.visible(12_500).map { it.text })
        assertTrue(feed.visible(20_000).isEmpty())
    }

    @Test
    fun eventsCarryWhatTheWebSideReads() {
        val m = Json.parse(PartyEvents.json("ps1", PartyEvents.REACT, 61.26, playing = true, emoji = "👍")).obj()!!
        assertEquals("party", m.str("type"))
        assertEquals("ps1", m.str("playSessionId"))
        assertEquals(61.3, m.num("positionSec"))
        assertEquals("react", m.str("act"))
        assertEquals(true, m.bool("playing"))
        assertEquals("👍", m.str("emoji"))
    }

    @Test
    fun theSpecSaysWhenAPartyIsOn() {
        val base = """{"url":"http://nas:8095/s/1.mp4","playSessionId":"p"}"""
        assertFalse(PlaySpec.parse(base).party)
        assertTrue(PlaySpec.parse(base.dropLast(1) + ""","party":true}""").party)
    }
}
