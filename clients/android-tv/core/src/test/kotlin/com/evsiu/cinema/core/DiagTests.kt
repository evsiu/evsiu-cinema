package com.evsiu.cinema.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class DiagTest {
    @Test
    fun payloadFitsTheServerLimit() {
        val log = List(20_000) { "12-20 10:00:00.000  1234  1234 I evsiu: line $it of a long log" }
        val json = Diag.payload("0123456789abcdef", "com.evsiu.home", "0.18.8", Diag.KIND_FREEZE,
            mapOf("ms" to 4200, "stack" to "x".repeat(300_000), "log" to log))
        assertTrue(json.length <= Diag.MAX_BODY_CHARS, "${json.length}")
        val m = Json.parse(json) as Map<*, *>
        assertEquals("freeze", m["kind"])
        val body = m["body"] as Map<*, *>
        assertEquals(4200.0, (body["ms"] as Number).toDouble())
        // the newest log lines are kept
        assertTrue((body["log"] as List<*>).last().toString().endsWith("line 19999 of a long log"))
    }

    @Test
    fun smallPayloadUntouched() {
        val json = Diag.payload("0123456789abcdef", "com.evsiu.cinema.tv", "1", Diag.KIND_NOTE, mapOf("a" to "b"))
        assertEquals("""{"device":"0123456789abcdef","app":"com.evsiu.cinema.tv","version":"1","kind":"note","body":{"a":"b"}}""", json)
    }

    @Test
    fun deviceIdFallsBackOnTheBrokenEmulatorId() {
        assertEquals("fallback1234", Diag.deviceId("9774d56d682e549c", "fallback1234"))
        assertEquals("fallback1234", Diag.deviceId(null, "fallback1234"))
        assertEquals("a1b2c3d4e5f60718", Diag.deviceId("a1b2c3d4e5f60718", "fallback1234"))
    }

    @Test
    fun tailKeepsNewest() {
        assertEquals(listOf("c", "d"), Diag.tail(listOf("a", "b", "c", "d"), 4))
        assertEquals(emptyList(), Diag.tail(listOf("long line"), 3))
    }

    @Test
    fun exitKinds() {
        assertEquals(Diag.KIND_ANR, Diag.exitKind(6))
        assertEquals(Diag.KIND_CRASH, Diag.exitKind(4))
        assertEquals(null, Diag.exitKind(10)) // the person stopped it
        assertEquals("anr", Diag.exitReason(6))
    }

    @Test
    fun oneFreezeOneReport() {
        val w = FreezeWatch(freezeMs = 2_500)
        assertTrue(w.needPing()); w.pinged(0)
        w.answered(0, 10)
        assertTrue(w.check(500) is FreezeWatch.Step.Nothing)
        assertTrue(w.needPing()); w.pinged(1_000)
        assertTrue(w.check(2_000) is FreezeWatch.Step.Nothing)
        assertTrue(!w.needPing()) // still waiting: no pile of pings
        val c = w.check(3_600)
        assertTrue(c is FreezeWatch.Step.Capture && c.ms == 2_600L)
        assertTrue(w.check(5_000) is FreezeWatch.Step.Nothing) // once
        w.answered(1_000, 7_000)
        val e = w.check(7_100)
        assertTrue(e is FreezeWatch.Step.Ended && e.ms == 6_000L)
        assertTrue(w.check(7_200) is FreezeWatch.Step.Nothing)
    }

    @Test
    fun frameStats() {
        val f = FrameStats()
        var t = 1_000_000_000L
        f.frame(t)
        repeat(98) { t += 16_666_667; f.frame(t) }
        t += 120_000_000; f.frame(t)
        val s = f.summary()
        assertEquals(99, s["frames"])
        assertEquals(1, s["over100"])
        assertEquals(16L, s["p50"])
        f.pause(); f.frame(t + 5_000_000_000L) // idle time does not count
        assertEquals(99, f.count)
    }
}
