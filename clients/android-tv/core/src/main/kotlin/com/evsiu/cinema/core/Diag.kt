package com.evsiu.cinema.core

/**
 * Device diagnostics, the pure part (20 Dec 2026, Edison: "can we somehow do logging ... like the app logs it and you can read it
 * somehow ... get all the adb debugging somehow"). The Zidoo's firmware has no working ADB, so both TV apps (evsiu Media and evsiu
 * Home) send what ADB would have shown about them to the server (`POST /api/diag`, server/src/diag.ts): their own log lines,
 * crash and freeze reports (Android's exit records with the ANR trace, main-thread stacks caught by a watchdog), frame times and
 * what each play really used. Only about our own apps: Android lets an app read its own log only.
 *
 * Android-side senders: app/.../Diag.kt and home/.../Diag.kt (same shape); this file builds the reports and holds the rules.
 */
object Diag {
    const val PATH = "/api/diag"
    /** the server takes up to 192 KB of body; stay well under it */
    const val MAX_BODY_CHARS = 150_000
    const val KIND_LOG = "log"
    const val KIND_CRASH = "crash"
    const val KIND_ANR = "anr"
    const val KIND_FREEZE = "freeze"
    const val KIND_EXIT = "exit"
    const val KIND_PLAY = "play"
    const val KIND_FRAMES = "frames"
    const val KIND_DEVICE = "device"
    const val KIND_NOTE = "note"

    private val DEVICE = Regex("^[A-Za-z0-9_-]{8,64}$")

    /** a usable device id (Android's per-signing-key id, same for both apps), or a fallback the caller keeps */
    fun deviceId(androidId: String?, fallback: String): String =
        androidId?.takeIf { DEVICE.matches(it) && it != "9774d56d682e549c" } ?: fallback

    /** the JSON body of one report; [body] is cut down (long strings, then log lines) to fit [MAX_BODY_CHARS] */
    fun payload(device: String, app: String, version: String, kind: String, body: Map<String, Any?>): String {
        var b: Map<String, Any?> = body
        var json = Json.stringify(linkedMapOf("device" to device, "app" to app, "version" to version, "kind" to kind, "body" to b))
        var limit = 60_000
        while (json.length > MAX_BODY_CHARS && limit > 500) {
            b = shrink(b, limit)
            json = Json.stringify(linkedMapOf("device" to device, "app" to app, "version" to version, "kind" to kind, "body" to b))
            limit /= 2
        }
        return json
    }

    @Suppress("UNCHECKED_CAST")
    private fun shrink(v: Map<String, Any?>, limit: Int): Map<String, Any?> = v.mapValues { (_, x) ->
        when (x) {
            is String -> if (x.length > limit) "…" + x.takeLast(limit) else x // the end of a log / trace matters most
            is List<*> -> if (x.size > limit / 100) x.takeLast((limit / 100).coerceAtLeast(5)) else x
            is Map<*, *> -> shrink(x as Map<String, Any?>, limit)
            else -> x
        }
    }

    /** the newest log lines that fit [maxChars] (logcat prints oldest first) */
    fun tail(lines: List<String>, maxChars: Int): List<String> {
        var n = 0
        var i = lines.size
        while (i > 0 && n + lines[i - 1].length + 1 <= maxChars) { n += lines[i - 1].length + 1; i-- }
        return lines.subList(i, lines.size)
    }

    /** ApplicationExitInfo.REASON_* as words (Android 11+) */
    fun exitReason(r: Int): String = when (r) {
        1 -> "exit-self"; 2 -> "signaled"; 3 -> "low-memory"; 4 -> "crash"; 5 -> "crash-native"; 6 -> "anr"
        7 -> "init-failure"; 8 -> "permission-change"; 9 -> "excessive-resource"; 10 -> "user-requested"; 11 -> "user-stopped"
        12 -> "dependency-died"; 13 -> "other"; 14 -> "freezer"; else -> "unknown"
    }

    /** which exit records deserve their own report (a normal close or the person stopping the app does not) */
    fun exitKind(reason: Int): String? = when (reason) {
        4, 5 -> KIND_CRASH
        6 -> KIND_ANR
        3, 7, 9, 12, 13, 14 -> KIND_EXIT
        else -> null
    }
}

/**
 * The main-thread watchdog's rules: a background thread posts a ping to the main thread every [pingMs]; when the answer is
 * more than [freezeMs] late the screen is frozen for the person (Android itself only calls it an ANR after 5 s of an unanswered
 * key). One report per freeze: the stack is taken once, when it starts; the length is sent when the main thread answers again.
 */
class FreezeWatch(private val freezeMs: Long = 2_500, val pingMs: Long = 500) {
    private var sentAt = -1L
    private var answeredAt = -1L
    private var reported = false

    sealed class Step {
        object Nothing : Step()
        /** frozen for [ms] so far: take the main thread's stack now */
        class Capture(val ms: Long) : Step()
        /** the freeze ended after [ms] */
        class Ended(val ms: Long) : Step()
    }

    /** the main thread answered the ping sent at [sent] */
    fun answered(sent: Long, now: Long) { if (sent == sentAt) answeredAt = now }

    /** called by the watchdog thread every [pingMs]; returns true when a new ping should be posted */
    fun needPing(): Boolean = sentAt < 0 || answeredAt >= sentAt

    fun pinged(now: Long) { sentAt = now }

    fun check(now: Long): Step {
        if (sentAt < 0) return Step.Nothing
        if (answeredAt >= sentAt) {
            if (reported) { reported = false; return Step.Ended(answeredAt - sentAt) }
            return Step.Nothing
        }
        val late = now - sentAt
        if (late >= freezeMs && !reported) { reported = true; return Step.Capture(late) }
        return Step.Nothing
    }
}

/**
 * Frame times of one screen (Choreographer callbacks): how smooth it really is on the box. Counts frames over 25 ms (a frame
 * missed at 60 Hz plus slack) and over 100 ms (a visible hitch), and the 95th percentile, then is sent and reset.
 */
class FrameStats(private val max: Int = 3600) {
    private val gaps = LongArray(max)
    private var n = 0
    private var last = -1L

    /** a vsync callback at [frameNanos] */
    fun frame(frameNanos: Long) {
        if (last > 0 && n < max) gaps[n++] = (frameNanos - last) / 1_000_000
        last = frameNanos
    }

    /** the screen stopped drawing (nothing changes): the next frame does not count the idle time */
    fun pause() { last = -1L }

    val count get() = n

    fun summary(): Map<String, Any?> {
        if (n == 0) return mapOf("frames" to 0)
        val s = gaps.copyOf(n).also { it.sort() }
        return linkedMapOf(
            "frames" to n,
            "p50" to s[n / 2],
            "p95" to s[(n * 95 / 100).coerceAtMost(n - 1)],
            "max" to s[n - 1],
            "over25" to s.count { it > 25 },
            "over100" to s.count { it > 100 },
        )
    }

    fun reset() { n = 0; last = -1L }
}
