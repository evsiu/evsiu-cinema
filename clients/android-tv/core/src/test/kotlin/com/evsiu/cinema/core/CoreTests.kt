package com.evsiu.cinema.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class JsonTest {
    @Test
    fun roundTripsNestedValues() {
        val v = linkedMapOf("a" to 1L, "b" to listOf(true, false, null), "c" to "x\"y\\z\n" + '\u2028', "d" to 1.5, "e" to linkedMapOf("f" to "g"))
        val s = Json.stringify(v)
        assertEquals("""{"a":1,"b":[true,false,null],"c":"x\"y\\z\n""" + "\\" + """u2028","d":1.5,"e":{"f":"g"}}""", s)
        assertEquals(v, Json.parse(s))
    }

    @Test
    fun parsesUnicodeEscapesAndWhitespace() {
        assertEquals(mapOf("k" to "é ok", "n" to -2L, "x" to 3.0e2), Json.parse(" { \"k\" : \"\\u00e9 ok\" , \"n\":-2, \"x\": 3.0e2 } "))
    }

    @Test
    fun rejectsGarbage() {
        for (bad in listOf("", "{", "[1,]", "{\"a\" 1}", "tru", "\"open", "{} x")) {
            var threw = false
            try {
                Json.parse(bad)
            } catch (_: IllegalArgumentException) {
                threw = true
            }
            assertTrue(threw, "should reject: $bad")
        }
    }

    @Test
    fun integralDoublesAreWrittenAsIntegers() {
        assertEquals("[24,23.976]", Json.stringify(listOf(24.0, 23.976)))
    }
}

class CapabilityMapperTest {
    @Test
    fun fireTvStick4k() {
        val c = CapabilityMapper.map(Fixtures.fireTvStick4k)
        assertEquals("generic", c.cls)
        assertEquals(MediaCaps.WIDTH_4K, c.video.maxWidth)
        assertTrue(c.video.hevc && c.video.hevcMain10 && c.video.vp9)
        assertFalse(c.video.av1)
        assertEquals(153, c.video.hevcLevel)
        assertEquals(51, c.video.h264Level)
        assertEquals(HdrCaps(hdr10 = true, hdr10plus = true, hlg = true, dv = true, dvRequiresFallback = false), c.hdr)
        assertTrue(c.audio.eac3 && c.audio.eac3Atmos && c.audio.ac3)
        assertFalse(c.audio.truehd || c.audio.dts || c.audio.dtsHd)
        assertTrue(c.passthrough)
        assertFalse(c.losslessBitstream)
        assertTrue(c.nativeHls)
        assertTrue("mkv" in c.containers)
        assertNull(c.networkCapMbps)
        assertEquals("firetv-stick", c.native?.deviceClass)
    }

    @Test
    fun shieldBitstreamsLosslessAndHasNoHdr10Plus() {
        val c = CapabilityMapper.map(Fixtures.shield)
        assertTrue(c.audio.truehd && c.audio.dts && c.audio.dtsHd && c.losslessBitstream)
        assertFalse(c.hdr.hdr10plus)
        assertTrue(c.hdr.dv)
        assertFalse(c.video.av1, "software AV1 is not counted")
        assertEquals(52, c.video.h264Level)
        assertEquals("shield", c.native?.deviceClass)
    }

    @Test
    fun zidooIsNamedAndItsDetailTravelsWithTheCaps() {
        val r = Fixtures.shield.copy(
            manufacturer = "Droidlogic", model = "Z9X 8K",
            detail = linkedMapOf("firmware" to "v1.3.80_G", "modes" to listOf("3840x2160@23.976", "3840x2160@60.000")),
        )
        val c = CapabilityMapper.map(r)
        assertEquals("zidoo", c.native?.deviceClass)
        assertEquals("generic", c.cls)
        // other Amlogic boxes that also report Droidlogic are not called Zidoo
        assertEquals("android-tv", CapabilityMapper.map(r.copy(model = "S905X4 box")).native?.deviceClass)
        assertEquals("zidoo", CapabilityMapper.map(r.copy(model = "Z2000 PRO")).native?.deviceClass)
        val json = c.toJson()
        assertTrue(json.contains("\"detail\":{\"firmware\":\"v1.3.80_G\",\"modes\":[\"3840x2160@23.976\",\"3840x2160@60.000\"]}"), json)
        // no detail measured: the block is left out (the golden reports stay byte for byte the same)
        assertFalse(CapabilityMapper.map(Fixtures.shield).toJson().contains("\"detail\""))
    }

    @Test
    fun cubeOnSdr1080pTv() {
        val c = CapabilityMapper.map(Fixtures.cubeOn1080pSdr)
        // decodes 4K and downscales rather than asking the NAS to transcode
        assertEquals(MediaCaps.WIDTH_4K, c.video.maxWidth)
        assertEquals(183, c.video.hevcLevel)
        assertTrue(c.video.av1)
        // SDR panel: no HDR ranges (the NAS tone-maps), no DV even though the decoder exists
        assertEquals(HdrCaps(false, false, false, false, false), c.hdr)
        // no passthrough: decoded AC-3/E-AC-3 still direct-plays (platform Dolby decoders), Atmos does not count
        assertTrue(c.audio.ac3 && c.audio.eac3)
        assertFalse(c.audio.eac3Atmos)
        assertFalse(c.passthrough)
        assertEquals(2, c.audio.maxChannels)
        assertEquals(94, c.networkCapMbps, "Fire TV Ethernet is 10/100")
        assertEquals("firetv-cube", c.native?.deviceClass)
    }

    @Test
    fun dvWithoutProfile5NeedsFallback() {
        val r = Fixtures.fireTvStick4k.copy(videoDecoders = Fixtures.fireTvStick4k.videoDecoders.map { if (it.mime == CapabilityMapper.MIME_DV) it.copy(profiles = setOf("p8")) else it })
        val c = CapabilityMapper.map(r)
        assertTrue(c.hdr.dv && c.hdr.dvRequiresFallback)
    }

    @Test
    fun jsonHasTheWebShape() {
        val m = Json.parse(CapabilityMapper.map(Fixtures.fireTvStick4k).toJson()).obj()!!
        assertEquals(setOf("cls", "video", "hdr", "audio", "passthrough", "losslessBitstream", "nativeHls", "containers", "native"), m.keys)
        assertEquals(setOf("h264", "hevc", "hevcMain10", "av1", "vp9", "maxWidth", "h264Level", "hevcLevel"), m["video"].obj()!!.keys)
        assertEquals(setOf("hdr10", "hdr10plus", "hlg", "dv", "dvRequiresFallback", "baseLayer"), m["hdr"].obj()!!.keys)
        assertEquals(setOf("aac", "opus", "flac", "ac3", "eac3", "eac3Atmos", "truehd", "dts", "maxChannels", "ac4", "lpcm", "dtsHd"), m["audio"].obj()!!.keys)
    }

    @Test
    fun goldensMatch() {
        for ((name, report) in listOf("firetv-stick-4k" to Fixtures.fireTvStick4k, "shield" to Fixtures.shield, "cube-1080p-sdr" to Fixtures.cubeOn1080pSdr)) {
            val golden = Goldens.read("caps/$name.json")
            assertEquals(Json.parse(golden), Json.parse(CapabilityMapper.map(report).toJson()), "golden caps/$name.json")
        }
    }
}

class KeyMapTest {
    @Test
    fun scrubberFocusSeeksOnLeftRight() {
        assertEquals(PlayerAction.SEEK_BACK, KeyMap.action(KeyCodes.DPAD_LEFT, focusInButtons = false))
        assertEquals(PlayerAction.SEEK_FORWARD, KeyMap.action(KeyCodes.DPAD_RIGHT, focusInButtons = false))
        assertEquals(PlayerAction.PLAY_PAUSE, KeyMap.action(KeyCodes.DPAD_CENTER, focusInButtons = false))
        assertEquals(PlayerAction.SHOW_CONTROLS, KeyMap.action(KeyCodes.DPAD_DOWN, focusInButtons = false))
    }

    @Test
    fun buttonFocusLeavesDpadToTheViewSystem() {
        assertEquals(PlayerAction.NONE, KeyMap.action(KeyCodes.DPAD_LEFT, focusInButtons = true))
        assertEquals(PlayerAction.SELECT, KeyMap.action(KeyCodes.DPAD_CENTER, focusInButtons = true))
    }

    @Test
    fun mediaKeys() {
        assertEquals(PlayerAction.PLAY_PAUSE, KeyMap.action(KeyCodes.MEDIA_PLAY_PAUSE, true))
        assertEquals(PlayerAction.SEEK_BACK, KeyMap.action(KeyCodes.MEDIA_REWIND, true))
        assertEquals(PlayerAction.SEEK_FORWARD, KeyMap.action(KeyCodes.MEDIA_FAST_FORWARD, false))
        assertEquals(PlayerAction.BACK, KeyMap.action(KeyCodes.BACK, false))
        assertEquals(PlayerAction.INFO, KeyMap.action(KeyCodes.MENU, false))
        assertEquals(PlayerAction.NEXT, KeyMap.action(KeyCodes.MEDIA_NEXT, false))
        assertEquals(PlayerAction.NONE, KeyMap.action(999, false))
    }

    @Test
    fun seekAccelerates() {
        assertEquals(10, KeyMap.seekStepSec(0))
        assertEquals(30, KeyMap.seekStepSec(40))
        assertEquals(60, KeyMap.seekStepSec(200))
    }
}

class FrameRateMatcherTest {
    private val cur60 = DisplayMode(1, 3840, 2160, 60f)
    private val modes = listOf(
        cur60,
        DisplayMode(2, 3840, 2160, 59.94f),
        DisplayMode(3, 3840, 2160, 50f),
        DisplayMode(4, 3840, 2160, 24f),
        DisplayMode(5, 3840, 2160, 23.976f),
        DisplayMode(6, 1920, 1080, 23.976f),
        DisplayMode(7, 3840, 2160, 30f),
    )

    @Test
    fun exactFilmRate() {
        assertEquals(5, FrameRateMatcher.pick(modes, cur60, 23.976f)?.id)
        assertEquals(4, FrameRateMatcher.pick(modes, cur60, 24f)?.id)
    }

    @Test
    fun multiplesWhenNoExactMode() {
        assertEquals(3, FrameRateMatcher.pick(modes, cur60, 25f)?.id)
        assertEquals(2, FrameRateMatcher.pick(modes, cur60, 29.97f)?.id)
    }

    @Test
    fun staysWhenAlreadyRight() {
        assertNull(FrameRateMatcher.pick(modes, cur60, 60f))
        assertNull(FrameRateMatcher.pick(modes, cur60, 30f), "60 Hz already shows 30 fps evenly: no HDMI resync for a 30 Hz mode")
    }

    @Test
    fun neverChangesResolutionOrPicksUnevenRates() {
        val onlyFhd = listOf(DisplayMode(1, 1920, 1080, 60f), DisplayMode(6, 3840, 2160, 23.976f))
        assertNull(FrameRateMatcher.pick(onlyFhd, onlyFhd[0], 23.976f))
        assertNull(FrameRateMatcher.pick(modes, cur60, 0f))
    }

    @Test
    fun ntscIsNotFilm() {
        assertFalse(FrameRateMatcher.sameRate(24f, 23.976f))
        assertFalse(FrameRateMatcher.sameRate(60f, 59.94f))
        assertEquals(23.976f, FrameRateMatcher.nominal(23.976023f))
    }
}

class ServerCheckTest {
    @Test
    fun normalizesAddresses() {
        assertEquals("http://192.168.1.20:8095", ServerCheck.normalize(" 192.168.1.20:8095/ "))
        assertEquals("https://media.evsiu.com", ServerCheck.normalize("media.evsiu.com"))
        assertEquals("http://nas:8095", ServerCheck.normalize("nas:8095"))
        assertEquals("http://nas.local:8095", ServerCheck.normalize("nas.local:8095/profiles"))
        assertEquals("https://media.evsiu.com", ServerCheck.normalize("HTTPS://Media.Evsiu.com/"))
        assertEquals("https://media.evsiu.com", ServerCheck.normalize("http://media.evsiu.com"))
        assertNull(ServerCheck.normalize("http://user@host"))
        assertNull(ServerCheck.normalize("not an address"))
        assertNull(ServerCheck.normalize("http://host:99999"))
    }

    @Test
    fun refusesTheTunnelAndMockMode() {
        val tunnel = ServerCheck.interpret("https://media.evsiu.com", 200, """{"mode":"live","serverName":"evsiu","version":"1","seerr":true,"via":"tunnel","streaming":false}""")
        assertTrue(tunnel is ServerCheck.Result.Refused && tunnel.message.contains("Cloudflare tunnel"))
        val mock = ServerCheck.interpret("http://nas:8095", 200, """{"mode":"mock","serverName":"evsiu","version":"1","seerr":false}""")
        assertTrue(mock is ServerCheck.Result.Refused && mock.message.contains("demo mode"))
        assertTrue(ServerCheck.interpret("http://nas:8095", 502, null) is ServerCheck.Result.Refused)
        assertTrue(ServerCheck.interpret("http://nas:8095", 200, "<html>") is ServerCheck.Result.Refused)
    }

    @Test
    fun acceptsTheLan() {
        val ok = ServerCheck.interpret("http://192.168.1.20:8095", 200, """{"mode":"live","serverName":"evsiu Media","version":"0.1.0","seerr":true,"via":"lan","streaming":true}""")
        assertEquals(ServerCheck.Result.Ok("http://192.168.1.20:8095", "evsiu Media", "0.1.0"), ok)
    }

    @Test
    fun origins() {
        assertTrue(ServerCheck.sameOrigin("http://192.168.1.20:8095", "http://192.168.1.20:8095/title/movie/tmdb-1?x=1#y"))
        assertFalse(ServerCheck.sameOrigin("http://192.168.1.20:8095", "http://192.168.1.21:8095/"))
        assertFalse(ServerCheck.sameOrigin("http://192.168.1.20:8095", "https://192.168.1.20:8095/"))
        assertFalse(ServerCheck.sameOrigin("http://192.168.1.20:8095", "javascript:alert(1)"))
        assertTrue(ServerCheck.isPrivateHost("192.168.1.20"))
        assertTrue(ServerCheck.isPrivateHost("100.101.1.2"))
        assertFalse(ServerCheck.isPrivateHost("8.8.8.8"))
    }
}

class PlaySpecTest {
    private val json = """
        {"v":1,"url":"http://192.168.1.20:8095/api/stream/tok/Videos/abc/stream?static=true","protocol":"direct","itemId":"abc","titleId":"tmdb-1",
         "playSessionId":"ps1","mediaSourceId":"ms1","startSec":1234.5,"durationSec":7200,"title":"Film","quality":"4K",
         "qualityPath":{"decision":"direct","line":"Direct play · 2160p HEVC Dolby Vision · E-AC-3 Atmos passthrough","why":["a","b"]},
         "audioTracks":[{"index":1,"label":"English DD+ Atmos","language":"eng","codec":"eac3","isDefault":true}],
         "subtitleTracks":[{"index":3,"label":"English","language":"eng","codec":"subrip"},{"index":4,"label":"English SDH","language":"eng","codec":"subrip"},
                           {"index":5,"label":"English (ext)","language":"eng","url":"http://192.168.1.20:8095/api/stream/tok/Videos/abc/ms1/Subtitles/5/0/Stream.vtt","format":"vtt"},
                           {"index":6,"label":"x","language":"eng","url":"javascript:1"}],
         "audioIndex":1,"subtitleIndex":4,"segments":[{"type":"Intro","startSec":60,"endSec":120},{"type":"Outro","startSec":10,"endSec":5}],
         "next":{"titleId":"s-1","episodeId":"e-2","label":"S1 · E2"},"resumePrompt":true,"audioOut":{"codec":"eac3","channels":6,"passthrough":true}}
    """.trimIndent()

    @Test
    fun parsesTheBridgePayload() {
        val s = PlaySpec.parse(json)
        assertEquals(1234.5, s.startSec)
        assertFalse(s.isHls)
        assertEquals("Direct play · 2160p HEVC Dolby Vision · E-AC-3 Atmos passthrough", s.qualityLine)
        assertEquals(4, s.subtitleTracks.size)
        assertNull(s.subtitleTracks[3].url, "non-http URLs are dropped")
        assertEquals(1, s.segments.size, "inverted segments are dropped")
        assertEquals("e-2", s.next?.episodeId)
        assertTrue(s.resumePrompt && s.passthroughExpected)
    }

    @Test
    fun refusesRelativeUrls() {
        var threw = false
        try {
            PlaySpec.parse("""{"url":"/api/stream/x"}""")
        } catch (_: IllegalArgumentException) {
            threw = true
        }
        assertTrue(threw)
    }

    @Test
    fun subtitleOrdinals() {
        val s = PlaySpec.parse(json)
        assertEquals("eng" to 1, SubtitlePick.ordinalInLanguage(s.subtitleTracks, 4))
        assertNull(SubtitlePick.ordinalInLanguage(s.subtitleTracks, 5), "external tracks are side-loaded, not picked")
        assertTrue(SubtitlePick.sameLanguage("eng", "en"))
        assertTrue(SubtitlePick.sameLanguage("en-US", "eng"))
        assertFalse(SubtitlePick.sameLanguage("und", "und"))
    }

    @Test
    fun segmentsAndEvents() {
        val s = PlaySpec.parse(json)
        assertEquals("Intro", Segments.active(s.segments, 61.0)?.type)
        assertNull(Segments.active(s.segments, 119.5))
        assertEquals("Next Episode", Segments.label(SegmentSpec("Outro", 0.0, 1.0), hasNext = true))
        assertTrue(Segments.finished(6600.0, 7200.0))
        val e = Json.parse(PlayerEvents.json(PlayerEvents.PROGRESS, "ps1", 12.345)).obj()!!
        assertEquals(12.3, e["positionSec"])
        assertEquals("progress", e["type"])
    }

    @Test
    fun progressClock() {
        val c = ProgressClock(10_000)
        assertTrue(c.due(0, true))
        assertFalse(c.due(5_000, true))
        assertFalse(c.due(20_000, false))
        assertTrue(c.due(20_000, true))
    }
}

object Goldens {
    fun read(path: String): String {
        val stream = Goldens::class.java.classLoader.getResourceAsStream(path) ?: java.io.File("src/test/resources/$path").takeIf { it.exists() }?.inputStream()
        assertNotNull(stream, "missing test resource $path")
        return stream.bufferedReader().use { it.readText() }
    }
}

class CodecLevelsTest {
    @Test
    fun hevcTiersShareALevel() {
        assertEquals(5.1, CodecLevels.hevcLevel(0x10000)) // HEVCMainTierLevel51
        assertEquals(5.1, CodecLevels.hevcLevel(0x20000)) // HEVCHighTierLevel51
        assertEquals(6.1, CodecLevels.hevcLevel(0x400000)) // HEVCMainTierLevel61
        assertEquals(6.2, CodecLevels.maxLevel(CapabilityMapper.MIME_HEVC, listOf(0x10000, 0x2000000, 0x4)))
    }

    @Test
    fun avcLevels() {
        assertEquals(5.1, CodecLevels.avcLevel(0x8000))
        assertEquals(5.2, CodecLevels.maxLevel(CapabilityMapper.MIME_AVC, listOf(0x1000, 0x10000)))
        assertNull(CodecLevels.maxLevel(CapabilityMapper.MIME_VP9, listOf(1)))
    }

    @Test
    fun profileNames() {
        assertEquals("main10", CodecLevels.profileName(CapabilityMapper.MIME_HEVC, 0x1000))
        assertEquals("p5", CodecLevels.profileName(CapabilityMapper.MIME_DV, 0x20))
        assertEquals("p8", CodecLevels.profileName(CapabilityMapper.MIME_DV, 0x100))
        assertEquals("p2", CodecLevels.profileName(CapabilityMapper.MIME_VP9, 0x4000))
        assertNull(CodecLevels.profileName(CapabilityMapper.MIME_HEVC, 0x4))
    }

    @Test
    fun levelsFeedTheMapper() {
        // a decoder listing HEVCMainTierLevel51 → Jellyfin level 153
        val r = Fixtures.fireTvStick4k.copy(videoDecoders = Fixtures.fireTvStick4k.videoDecoders.map {
            if (it.mime == CapabilityMapper.MIME_HEVC) it.copy(maxLevel = CodecLevels.maxLevel(it.mime, listOf(0x10000))) else it
        })
        assertEquals(153, CapabilityMapper.map(r).video.hevcLevel)
    }
}

class SelfFocusTest {
    @Test
    fun aCardThatAppearsRightAfterAKeyWaits() {
        assertFalse(SelfFocus.allowed(nowMs = 10_000L, lastKeyMs = 9_800L))
        assertFalse(SelfFocus.allowed(nowMs = 10_000L, lastKeyMs = 10_000L))
        assertTrue(SelfFocus.allowed(nowMs = 10_000L, lastKeyMs = 9_300L))
        assertTrue(SelfFocus.allowed(nowMs = 10_000L, lastKeyMs = Long.MIN_VALUE / 2))
    }
}

class WebViewFloorTest {
    @Test
    fun belowEightyFiveIsTooOldUnknownNeverBlocks() {
        assertTrue(WebViewFloor.tooOld("83.0.4103.120"))
        assertFalse(WebViewFloor.tooOld("85.0.4183.0"))
        assertFalse(WebViewFloor.tooOld("131.0.6778.135"))
        assertFalse(WebViewFloor.tooOld(null))
        assertFalse(WebViewFloor.tooOld("unknown"))
        assertEquals(83, WebViewFloor.majorOf(" 83.0"))
    }
}
