package com.evsiu.cinema.core

import java.io.ByteArrayInputStream
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertTrue

class AppUpdateTest {
    private val base = "http://192.168.1.20:8473"
    private val sha = "a".repeat(64)
    private fun body(vararg extra: String) =
        """{"versionCode":57,"versionName":"0.1.0-main.57","sha256":"$sha","size":12345678,"url":"/get/evsiu-cinema-androidtv.apk","minSdk":25,"package":"com.evsiu.cinema.tv"${extra.joinToString("") { ",$it" }}}"""

    @Test
    fun parsesTheServersAnswerAndResolvesTheUrl() {
        val p = assertIs<AppUpdate.Parsed.Ok>(AppUpdate.parse(base, body()))
        assertEquals(UpdateInfo(57, "0.1.0-main.57", sha, 12_345_678, "$base/get/evsiu-cinema-androidtv.apk", 25, "com.evsiu.cinema.tv"), p.info)
    }

    @Test
    fun toleratesMissingOptionalFieldsAndUppercaseHash() {
        val p = assertIs<AppUpdate.Parsed.Ok>(AppUpdate.parse(base, """{"versionCode":9,"sha256":"${"AB".repeat(32)}","size":10,"url":"/get/x.apk","minSdk":null}"""))
        assertEquals("9", p.info.versionName)
        assertEquals("ab".repeat(32), p.info.sha256)
        assertEquals(null, p.info.minSdk)
        assertEquals(null, p.info.packageName)
    }

    @Test
    fun rejectsMalformedAnswers() {
        for (bad in listOf(
            "", "<html>", "[]", "{}",
            """{"versionCode":0,"sha256":"$sha","size":1,"url":"/g"}""",
            """{"versionCode":5,"sha256":"zz","size":1,"url":"/g"}""",
            """{"versionCode":5,"sha256":"$sha","size":0,"url":"/g"}""",
            """{"versionCode":5,"sha256":"$sha","size":1}""",
            """{"versionCode":5,"sha256":"$sha","size":1,"url":"http://evil.example/x.apk"}""",
            """{"versionCode":5,"sha256":"$sha","size":1,"url":"//evil.example/x.apk"}""",
        )) assertIs<AppUpdate.Parsed.Bad>(AppUpdate.parse(base, bad), "should reject: $bad")
    }

    @Test
    fun urlMustStayOnTheConfiguredServer() {
        assertEquals("$base/get/a.apk", AppUpdate.resolveUrl(base, "$base/get/a.apk"))
        assertEquals(null, AppUpdate.resolveUrl(base, "http://192.168.1.21:8473/get/a.apk"))
        assertEquals(null, AppUpdate.resolveUrl(base, "file:///sdcard/a.apk"))
        assertEquals("https://media.evsiu.com/get/a.apk", AppUpdate.resolveUrl("https://media.evsiu.com", "/get/a.apk"))
    }

    @Test
    fun versionCompareAndOffer() {
        assertTrue(AppUpdate.isNewer(58, 57))
        assertFalse(AppUpdate.isNewer(57, 57))
        assertFalse(AppUpdate.isNewer(56, 57))
        val info = (AppUpdate.parse(base, body()) as AppUpdate.Parsed.Ok).info
        assertTrue(AppUpdate.isOfferable(info, 56, "com.evsiu.cinema.tv", 28))
        assertFalse(AppUpdate.isOfferable(info, 57, "com.evsiu.cinema.tv", 28), "same version")
        assertFalse(AppUpdate.isOfferable(info, 56, "com.evsiu.cinema.tv.debug", 28), "debug build is a different package")
        assertFalse(AppUpdate.isOfferable(info.copy(minSdk = 30), 56, "com.evsiu.cinema.tv", 25), "needs a newer Android")
        assertTrue(AppUpdate.isOfferable(info.copy(minSdk = null, packageName = null), 1, "com.evsiu.cinema.tv", 25))
    }

    @Test
    fun throttleIsSixHoursUnlessAskedOrClockWentBack() {
        val h = 3_600_000L
        val t = 1_000_000_000_000L
        assertTrue(AppUpdate.shouldCheck(t, 0, false), "never checked")
        assertFalse(AppUpdate.shouldCheck(t, t - 5 * h, false))
        assertTrue(AppUpdate.shouldCheck(t, t - 6 * h, false))
        assertTrue(AppUpdate.shouldCheck(t, t - 1000, true), "user asked")
        assertTrue(AppUpdate.shouldCheck(t - h, t, false), "clock went backwards")
    }

    @Test
    fun hashesAndVerifiesTheDownload() {
        val data = "hello".toByteArray()
        val h = AppUpdate.sha256Hex(ByteArrayInputStream(data))
        assertEquals("2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824", h)
        assertIs<AppUpdate.Verify.Ok>(AppUpdate.verify(5, h.uppercase(), 5, h))
        assertIs<AppUpdate.Verify.Bad>(AppUpdate.verify(5, h, 4, h))
        assertIs<AppUpdate.Verify.Bad>(AppUpdate.verify(5, "0".repeat(64), 5, h))
        assertEquals("", AppUpdate.hex(ByteArray(0)))
        assertEquals("00ff10", AppUpdate.hex(byteArrayOf(0, -1, 16)))
    }

    @Test
    fun progressText() {
        assertEquals("12.3 MB", AppUpdate.megabytes(12_900_000))
        assertEquals("0.0 MB", AppUpdate.megabytes(0))
        assertEquals(-1, AppUpdate.percent(5, 0))
        assertEquals(50, AppUpdate.percent(5, 10))
        assertEquals(100, AppUpdate.percent(11, 10))
    }

    @Test
    fun engineSwitch() {
        val gecko = assertIs<AppUpdate.Parsed.Ok>(AppUpdate.parse(base, body("\"engine\":\"gecko\""))).info
        assertEquals("gecko", gecko.engine)
        assertEquals(null, assertIs<AppUpdate.Parsed.Ok>(AppUpdate.parse(base, body("\"engine\":\"other\""))).info.engine)
        // same version, other engine: offered (the one-time move to the build with its own engine)
        assertTrue(AppUpdate.isOfferable(gecko, 57, "com.evsiu.cinema.tv", 30, installedEngine = "standard"))
        // never an older build of the other engine, and the same engine needs a newer version
        assertFalse(AppUpdate.isOfferable(gecko, 58, "com.evsiu.cinema.tv", 30, installedEngine = "standard"))
        assertFalse(AppUpdate.isOfferable(gecko, 57, "com.evsiu.cinema.tv", 30, installedEngine = "gecko"))
        // a gecko box is never moved back to the standard build, however new it is
        val std = assertIs<AppUpdate.Parsed.Ok>(AppUpdate.parse(base, body("\"engine\":\"standard\""))).info
        assertFalse(AppUpdate.isOfferable(std, 1, "com.evsiu.cinema.tv", 30, installedEngine = "gecko"))
        assertTrue(AppUpdate.isOfferable(std, 1, "com.evsiu.cinema.tv", 30, installedEngine = "standard"))
        // the box decides: web view 83 wants gecko, a modern one stays standard, a gecko install stays gecko
        assertEquals("gecko", AppUpdate.wantedEngine("standard", "83.0.4103.120"))
        assertEquals("standard", AppUpdate.wantedEngine("standard", "142.0.7444.0"))
        assertEquals("standard", AppUpdate.wantedEngine("standard", null))
        assertEquals("gecko", AppUpdate.wantedEngine("gecko", "142.0.7444.0"))
    }

    @Test
    fun oneVersionNumberForPeople() {
        assertEquals("0.18.8", AppUpdate.shownVersion("0.18.8"))
        assertEquals("0.18.8", AppUpdate.shownVersion("0.18.8-381"), "a build between releases")
        assertEquals("0.18.8", AppUpdate.shownVersion("0.18.8-debug"))
        assertEquals("", AppUpdate.shownVersion("0.1.0-main.374"), "the old build names say nothing")
        assertEquals("", AppUpdate.shownVersion("57"))
        assertEquals("0.18.9", AppUpdate.offeredVersion("0.18.9", "0.18.8"))
        assertEquals("0.18.9", AppUpdate.offeredVersion("0.18.9", "0.1.0-main.374"))
        assertEquals("", AppUpdate.offeredVersion("0.18.8-381", "0.18.8"), "same number: no number in the offer")
    }
}
