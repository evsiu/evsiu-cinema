package com.evsiu.cinema.core

/**
 * Test mode's command line and remote keys (21 Dec 2026, Edison: "we want full control of this zidoo"). The Zidoo's firmware has
 * no ADB, so while the viewer has test mode on (Settings > Help, at most an hour, shared/testmode.ts) an admin can run a command
 * on the box as this app (Android's app sandbox: what `adb shell` as our own app would see, no more) and press the remote's keys
 * inside this app. The output comes back as a diagnostics report of kind "shell" (server/src/diag.ts). The pure rules live here.
 */
object RemoteShell {
    const val KIND = "shell"
    const val TIMEOUT_MS = 20_000L
    /** output kept per command: the end matters most (a long listing, a log) */
    const val MAX_OUT_CHARS = 64_000
    private val ID = Regex("^[A-Za-z0-9._-]{1,80}$")

    /** a command the server already checked (shared/testmode.ts): checked again here, the box trusts nothing it is sent */
    fun valid(id: String, cmd: String): Boolean = ID.matches(id) && cmd.isNotBlank() && cmd.length <= 2000 && cmd.none { it == '\u0000' }

    /** the newest output that fits, with a note of how much was cut */
    fun clip(out: String): String =
        if (out.length <= MAX_OUT_CHARS) out else "[" + (out.length - MAX_OUT_CHARS) + " earlier characters cut]\n" + out.takeLast(MAX_OUT_CHARS)

    /** the remote's keys by name -> android.view.KeyEvent codes. No Home or Power: those leave the app (and the Zidoo's power is a full shutdown) */
    val KEYS: Map<String, Int> = linkedMapOf(
        "up" to 19, "down" to 20, "left" to 21, "right" to 22, "ok" to 23, "back" to 4, "menu" to 82,
        "playpause" to 85, "play" to 126, "pause" to 127, "stop" to 86, "next" to 87, "previous" to 88,
        "rewind" to 89, "forward" to 90, "info" to 165,
    )

    fun keyCode(name: String): Int? = KEYS[name.lowercase()]

    /** the report body for one finished command */
    fun report(id: String, cmd: String, exit: Int?, ms: Long, out: String, timedOut: Boolean): Map<String, Any?> =
        linkedMapOf("id" to id, "cmd" to cmd, "exit" to exit, "ms" to ms, "timedOut" to timedOut, "out" to clip(out))
}
