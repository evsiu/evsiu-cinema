package com.evsiu.cinema.core

import com.evsiu.cinema.core.home.AppEntry
import com.evsiu.cinema.core.home.Badges
import com.evsiu.cinema.core.home.DevShortcut
import com.evsiu.cinema.core.home.DevShortcuts
import com.evsiu.cinema.core.home.Dock
import com.evsiu.cinema.core.home.Shelf
import com.evsiu.cinema.core.home.StackBlur
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class HomeScreenTest {
    private val server = "http://192.168.1.20:8095"
    private fun img(u: String) = """{"kind":"url","url":"$u"}"""
    private fun title(id: String, kind: String = "movie", backdrop: String = img("/api/img?src=b$id"), extra: String = "") =
        """{"id":"$id","kind":"$kind","title":"T $id","year":2021,"runtimeMin":155,"genres":[],"overview":"","poster":${img("/p")},"backdrop":$backdrop,"availability":"available"$extra}"""

    @Test
    fun continueWatchingFirstThenHero() {
        val json = """{"hero":[${title("h1")},${title("c1")}],"rows":[{"id":"top10","title":"x","layout":"poster","items":[{"title":${title("z")}}]},
            {"id":"continue","title":"Continue Watching","layout":"landscape","items":[{"title":${title("c1", extra = ",\"user\":{\"progress\":0.4},\"badges\":[\"Atmos\",\"4K\",\"Dolby Vision\"],\"logo\":${img("/api/img?src=l")}")}},
            {"title":${title("s1", "show")},"episode":{"id":"e","showId":"s1","season":2,"number":3,"title":"The Grey Line","overview":"","runtimeMin":50,"still":${img("/s")},"availability":"available"}}]}]}"""
        val s = Shelf.parse(json, server)
        assertEquals(listOf("c1", "s1", "h1"), s.map { it.id })
        assertEquals("Continue watching", s[0].caption)
        assertEquals(0.4, s[0].progress)
        assertEquals(listOf("4K", "Dolby Vision", "Atmos"), s[0].badges)
        assertEquals("$server/api/img?src=bc1", s[0].backdrop)
        assertEquals("$server/api/img?src=l", s[0].logo)
        assertEquals("S2 · E3 · The Grey Line", s[1].episodeLine)
        assertEquals("Featured", s[2].caption)
        assertNull(s[2].progress)
    }

    @Test
    fun dropsOtherHostsSportsAndArtlessItems() {
        val json = """{"hero":[${title("a", backdrop = img("https://evil.example/x.jpg"))},${title("b", kind = "sport")},${title("c", backdrop = """{"kind":"proc","seed":"x","label":"x","variant":"backdrop"}""")},${title("d", backdrop = img("//evil.example/y"))},${title("ok")}],"rows":[]}"""
        assertEquals(listOf("ok"), Shelf.parse(json, server).map { it.id })
        assertEquals(emptyList(), Shelf.parse("not json", server))
        assertEquals(emptyList(), Shelf.parse("[]", server))
    }

    @Test
    fun atMostEight() {
        val json = """{"hero":[${(1..12).joinToString(",") { title("t$it") }}],"rows":[]}"""
        assertEquals(Shelf.MAX, Shelf.parse(json, server).size)
    }

    @Test
    fun timeLeft() {
        assertEquals("1 h 33 min left", Shelf.left(155, 0.4))
        assertEquals("45 min left", Shelf.left(90, 0.5))
        assertEquals("2 h left", Shelf.left(240, 0.5))
        assertNull(Shelf.left(100, 0.999))
        assertNull(Shelf.left(null, 0.5))
    }

    @Test
    fun badgeOrderAndCap() {
        assertEquals(listOf("4K", "Dolby Vision", "HDR10+", "Atmos", "CC"), Badges.order(listOf("CC", "Atmos", "HDR10+", "4K", "Dolby Vision", "AD", "4K")))
    }

    @Test
    fun dockDefaultsThenSavedOrder() {
        val apps = listOf(
            AppEntry("com.android.tv.settings", "Settings"), AppEntry("com.zidoo.music", "Zidoo Music"), AppEntry("com.example.b", "Browser"),
            AppEntry("com.google.android.youtube.tv", "YouTube"), AppEntry("com.evsiu.cinema.tv", "evsiu Media"), AppEntry("com.qobuz.music", "Qobuz"),
            AppEntry("com.google.android.tvlauncher", "Home"), AppEntry("com.example.a", "Alpha"),
        )
        val d = Dock.arrange(apps, emptyList()).map { it.pkg }
        assertEquals(listOf("com.evsiu.cinema.tv", "com.google.android.youtube.tv", "com.qobuz.music", "com.zidoo.music", "com.android.tv.settings", "com.example.a", "com.example.b"), d)
        // saved order wins; unknown saved packages drop; new apps follow alphabetically
        val saved = listOf("com.qobuz.music", "gone.app", "com.evsiu.cinema.tv")
        assertEquals(listOf("com.qobuz.music", "com.evsiu.cinema.tv", "com.example.a", "com.example.b"), Dock.arrange(apps, saved).map { it.pkg }.take(4))
        val moved = Dock.move(Dock.arrange(apps, emptyList()), 4, 0)
        assertEquals("com.android.tv.settings", moved[0])
    }

    @Test
    fun blurKeepsAverageAndSmooths() {
        val w = 32
        val h = 18
        val px = IntArray(w * h) { i -> if ((i % w) < w / 2) 0xFF000000.toInt() else 0xFFFFFFFF.toInt() }
        val b = StackBlur.blur(px, w, h, 3)
        val mid = (b[9 * w + w / 2] shr 16) and 255
        assertTrue(mid in 60..200, "edge is softened: $mid")
        assertEquals(0, (b[9 * w] shr 16) and 255)
        assertEquals(255, (b[9 * w + w - 1] shr 16) and 255)
        assertEquals(255, b[0] ushr 24)
        assertTrue(StackBlur.luma(px, w, 0, 0, w / 2 - 1, h - 1) < 0.01)
        assertTrue(StackBlur.luma(px, w, w / 2, 0, w - 1, h - 1) > 0.99)
    }

    @Test
    fun devShortcutsOnePerLabel() {
        val got = DevShortcuts.usable { it.cls != null || it.action == "android.settings.HOME_SETTINGS" }
        assertEquals(got.map { it.label }.distinct(), got.map { it.label })
        assertTrue(got.any { it.label == "Default home app" })
        assertEquals("com.android.tv.settings.system.development.DevelopmentActivity", got.first { it.label == "Developer options (TV)" }.cls)
        val none: (DevShortcut) -> Boolean = { false }
        assertEquals(emptyList(), DevShortcuts.usable(none))
    }
}

class DeviceInfoTest {
    @Test
    fun plainWords() {
        val r = DeviceReport(
            manufacturer = "Droidlogic", model = "Z9X 8K", sdkInt = 30, fireTv = false, appVersion = "0.1.0-main.264",
            displayMaxWidth = 3840, displayMaxHeight = 2160, hdrTypes = setOf(HdrType.HDR10_PLUS, HdrType.HDR10, HdrType.HLG),
            videoDecoders = emptyList(), passthrough = setOf(Passthrough.TRUEHD, Passthrough.DTS_HD, Passthrough.EAC3_JOC), maxChannels = 8,
            audioDecoders = emptySet(), ethernet = true, frameRateMatching = "display-mode",
            detail = mapOf("currentMode" to "3840x2160@59.940", "abis" to listOf("armeabi-v7a", "armeabi"), "adbLocal" to "silent"),
        )
        val m = com.evsiu.cinema.core.home.DeviceInfo.lines(r).toMap()
        assertEquals("Droidlogic Z9X 8K · Android API 30", m["Box"])
        assertEquals("now 3840x2160@59.940 · best 3840×2160 · HDR10, HDR10+, HLG", m["Picture"])
        assertEquals("DTS-HD MA / DTS:X, Dolby Atmos (DD+), Dolby TrueHD / Atmos · up to 8 channels", m["Sound to the soundbar"])
        assertEquals("matched to each film", m["Frame rate"])
        assertEquals("Ethernet", m["Network"])
        assertEquals("silent", m["Debugging (port 5555)"])
        assertTrue(m.getValue("App").contains("engines [armeabi-v7a, armeabi]"))
    }
}

class HomeLinkTest {
    @Test
    fun linesRoundTrip() {
        val lines = listOf("Box" to "Droidlogic Z9X 8K · 1.3.80_G", "Sound\tto bar" to "TrueHD\t, DTS-HD MA")
        val back = com.evsiu.cinema.core.home.HomeLink.unpackLines(com.evsiu.cinema.core.home.HomeLink.packLines(lines))
        assertEquals(listOf("Box" to "Droidlogic Z9X 8K · 1.3.80_G", "Sound to bar" to "TrueHD , DTS-HD MA"), back)
        assertEquals(emptyList<Pair<String, String>>(), com.evsiu.cinema.core.home.HomeLink.unpackLines(listOf("no tab", "\tleading")))
        assertEquals("com.evsiu.cinema.tv.homelink", com.evsiu.cinema.core.home.HomeLink.authority("com.evsiu.cinema.tv"))
    }
}
