package com.evsiu.cinema.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class RemoteShellTest {
    @Test
    fun onlyWellFormedCommandsRun() {
        assertTrue(RemoteShell.valid("c1", "getprop ro.build.version.sdk"))
        assertFalse(RemoteShell.valid("c 1", "id"))
        assertFalse(RemoteShell.valid("c1", "   "))
        assertFalse(RemoteShell.valid("c1", "x".repeat(2001)))
        assertFalse(RemoteShell.valid("c1", "id\u0000rm"))
    }

    @Test
    fun longOutputKeepsTheEnd() {
        val out = (1..20_000).joinToString("\n") { "line $it" }
        val c = RemoteShell.clip(out)
        assertTrue(c.length <= RemoteShell.MAX_OUT_CHARS + 60)
        assertTrue(c.endsWith("line 20000"))
        assertTrue(c.startsWith("["))
        assertEquals("short", RemoteShell.clip("short"))
    }

    @Test
    fun keysNeverLeaveTheApp() {
        assertEquals(23, RemoteShell.keyCode("OK"))
        assertEquals(4, RemoteShell.keyCode("back"))
        assertNull(RemoteShell.keyCode("home"))
        assertNull(RemoteShell.keyCode("power"))
    }

    @Test
    fun reportFitsADiagnosticsPayload() {
        val body = RemoteShell.report("c1", "ls -R /", 0, 1200, "x".repeat(200_000), false)
        val json = Diag.payload("0123456789abcdef", "com.evsiu.cinema.tv", "1", RemoteShell.KIND, body)
        assertTrue(json.length <= Diag.MAX_BODY_CHARS)
    }
}
