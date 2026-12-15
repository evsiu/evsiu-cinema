package com.evsiu.cinema.core

import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToLong

/**
 * Live TV in the native player. Everything here is pure (no Android, no ExoPlayer) so the rules can be tested; the
 * activity only feeds it numbers from the player and carries out what it returns.
 *
 * Coordinates: ExoPlayer reports a live stream as a sliding window. `position` and `windowMs` below are in that window
 * (0 = the oldest second the relay still serves, `windowMs` = its newest), `defaultPositionMs` is where "live" is for
 * the player (the target offset behind the newest segment), all in milliseconds.
 */
/**
 * Media3 DefaultLoadControl numbers for a live channel, tuned for time to first frame. The defaults start playing once 2500 ms are
 * buffered (and 5000 ms after a stall); a live HLS chunk is parsed while it downloads, so waiting for 2.5 s of picture holds the first
 * frame back for a good part of the first chunk. 1000 ms starts about 1.5 s of picture earlier on a slow line and costs nothing on a
 * LAN. The value after a stall stays at the default (a stall on live is the line struggling: restarting on a thin buffer would stall again),
 * and so does the buffer ceiling (the quality governor, not the buffer, decides what to show). DefaultLoadControl rejects
 * a start value above the minimum buffer, which [valid] checks.
 */
object LiveBuffer {
    const val MIN_BUFFER_MS = 30_000
    const val MAX_BUFFER_MS = 50_000
    const val PLAYBACK_START_MS = 1_000
    const val AFTER_REBUFFER_MS = 5_000

    fun valid(): Boolean =
        PLAYBACK_START_MS in 1..AFTER_REBUFFER_MS && AFTER_REBUFFER_MS <= MIN_BUFFER_MS && MIN_BUFFER_MS <= MAX_BUFFER_MS
}

/**
 * The live transport bar without the sawtooth. ExoPlayer's live window moves in whole segments: each playlist refresh drops the oldest
 * segment and adds a newest one, so the window's start, end and live point jump forward a segment at a time while the picture moves on
 * smoothly. Drawn raw, the playhead slid right for a few seconds and snapped back by a segment, over and over (seen on a Fire TV,
 * 7 Dec 2026: the time bar kept looping back and forth). Here each edge is kept on the stream's own clock (positions that only grow:
 * window position + the window's offset in the stream), carried forward at wall-clock speed between refreshes, and eased toward the
 * player's stepped value; a real jump (a seek, a retune, a stall that fell behind) snaps.
 */
class LiveBarSmoother {
    private var start = Double.NaN
    private var end = Double.NaN
    private var live = Double.NaN
    private var lastAt = Long.MIN_VALUE

    data class Bar(val windowMs: Long, val positionMs: Long, val defaultPositionMs: Long)

    fun reset() {
        start = Double.NaN
        end = Double.NaN
        live = Double.NaN
        lastAt = Long.MIN_VALUE
    }

    /**
     * @param nowMs a monotonic clock (SystemClock.elapsedRealtime)
     * @param offsetMs where the window starts in the stream (Timeline.Window.positionInFirstPeriodMs)
     * @param windowMs the window's length, [positionMs] and [defaultPositionMs] inside it (raw player values)
     */
    fun update(nowMs: Long, offsetMs: Long, windowMs: Long, positionMs: Long, defaultPositionMs: Long): Bar {
        val dt = if (lastAt == Long.MIN_VALUE) 0L else (nowMs - lastAt).coerceIn(0L, 5_000L)
        lastAt = nowMs
        val k = min(1.0, dt / EASE_MS.toDouble())
        fun follow(cur: Double, raw: Double): Double {
            if (cur.isNaN() || abs(raw - cur) > SNAP_MS) return raw
            val carried = cur + dt // the window moves at wall-clock speed whether or not this viewer plays
            return carried + (raw - carried) * k
        }
        start = follow(start, offsetMs.toDouble())
        end = follow(end, (offsetMs + windowMs).toDouble())
        live = follow(live, (offsetMs + defaultPositionMs).toDouble())
        val win = max(0.0, end - start)
        val pos = (offsetMs + positionMs) - start
        return Bar(win.roundToLong(), pos.coerceIn(0.0, win).roundToLong(), (live - start).coerceIn(0.0, win).roundToLong())
    }

    companion object {
        /** a gap this big is a real move (seek, retune), never a segment step */
        const val SNAP_MS = 25_000L
        /** how quickly the drawn edges settle on the player's (a segment step spreads over several seconds) */
        const val EASE_MS = 6_000L
    }
}

object LiveShift {
    /** within this many ms of the live position counts as "live" (the web bar: `behindLive > 8`) */
    const val AT_LIVE_MS = 8_000L

    /** how far behind the newest segment live sits: a few segments of safety so one slow segment doesn't empty the buffer (web: liveSyncDurationCount 5) */
    const val TARGET_OFFSET_MS = 15_000L
    const val MIN_OFFSET_MS = 6_000L
    const val MAX_OFFSET_MS = 60_000L

    /** the last second of the window is not seekable (the web: `win.b - 1`) */
    private const val SEEK_TAIL_MS = 1_000L

    /** behind the newest segment when rejoining live after an expired pause (web liveTimeshift.ts EDGE_BACK) */
    private const val EDGE_BACK_MS = 4_000L
    private const val MARGIN_MS = 1_500L

    data class Span(val a: Long, val b: Long)

    /** ms behind live (0 when at or past it) */
    fun behindMs(defaultPositionMs: Long, positionMs: Long): Long = max(0L, defaultPositionMs - positionMs)

    fun isLive(defaultPositionMs: Long, positionMs: Long): Boolean = behindMs(defaultPositionMs, positionMs) <= AT_LIVE_MS

    /** a seek target inside what the relay still serves; null = the window is not known yet (no seeking) */
    fun clampSeek(targetMs: Long, windowMs: Long): Long? = if (windowMs <= 0L) null else targetMs.coerceIn(0L, max(0L, windowMs - SEEK_TAIL_MS))

    /**
     * Where to continue after a pause: null = right where it stopped, else the position to seek to (the live edge).
     * Port of web/src/player/liveTimeshift.ts `liveResumeTarget`: a paused spot is resumable while it lies inside the
     * served window, or the data already held for it reaches into that window (the next segment can still be fetched).
     */
    fun resumeTarget(positionMs: Long, seekable: Span?, buffered: List<Span>): Long? {
        if (seekable == null) return null
        if (positionMs >= seekable.a + MARGIN_MS) return null
        val held = buffered.firstOrNull { positionMs >= it.a - 250 && positionMs <= it.b + 250 }
        if (held != null && held.b >= seekable.a - 500) return null
        return max(seekable.a, seekable.b - EDGE_BACK_MS)
    }

    /** seconds until a paused spot can no longer be resumed in place (null = not at risk / unknown); port of `pauseTimeLeft` */
    fun pauseTimeLeftSec(positionMs: Long, seekable: Span?, buffered: List<Span>): Int? {
        if (seekable == null) return null
        val held = buffered.firstOrNull { positionMs >= it.a - 250 && positionMs <= it.b + 250 }
        val reach = max(positionMs, held?.b ?: positionMs)
        return max(0L, ((reach - seekable.a) / 1000.0).roundToLong()).toInt()
    }

    /** "Paused, 12 s behind live. Resumes from here for about 20 s more" (port of `pauseNote`) */
    fun pauseNote(behindSec: Double, leftSec: Int?): String {
        val behind = if (behindSec >= 60) "${(behindSec / 60).toInt()} min ${Math.round(behindSec % 60)} s" else "${Math.round(behindSec)} s"
        // no countdown (no time estimates in the UI): only a warning when the spot is about to leave the window
        return if (leftSec != null && leftSec <= 10) "Paused, $behind behind live. This spot is about to expire; play rejoins live" else "Paused, $behind behind live"
    }

    /** the window must hold at least this much for a Start over inside it to mean anything */
    const val MIN_START_OVER_WINDOW_MS = 30_000L

    /** Start over inside what is kept: where to seek (always the programme's real start: web liveTimeshift.ts startOverTarget) */
    data class StartOver(val targetMs: Long, val exact: Boolean = true)

    /**
     * Start from beginning without a recording: the programme's start on the stream's own clock. `windowStartWallMs` is the wall time of
     * the window's first moment (ExoPlayer's Timeline.Window.windowStartTimeMs, from EXT-X-PROGRAM-DATE-TIME; the server stamps a clock on
     * every kept piece), so a wall time T sits at `T - windowStartWallMs`. Offered only when what is kept reaches back to the programme's
     * start (15 Dec: a start that is really somewhere in the middle is not the beginning), and before the live position. Null otherwise,
     * with no clock, or when the viewer is already there.
     */
    fun startOver(programStartMs: Long, windowStartWallMs: Long?, windowMs: Long, livePositionMs: Long, positionMs: Long): StartOver? {
        if (windowStartWallMs == null || windowMs < MIN_START_OVER_WINDOW_MS) return null
        val at = programStartMs - windowStartWallMs
        if (at < -1_000L || at >= livePositionMs) return null
        val target = clampSeek(max(0L, at), windowMs) ?: return null
        if (abs(positionMs - target) < 3_000L) return null
        return StartOver(target)
    }

    /** the bar's left label: nothing at live, else "−m:ss" behind it */
    fun behindLabel(behindMs: Long): String {
        if (behindMs <= AT_LIVE_MS) return ""
        val s = behindMs / 1000
        return "−" + (if (s >= 3600) String.format(Locale.US, "%d:%02d:%02d", s / 3600, (s % 3600) / 60, s % 60) else String.format(Locale.US, "%d:%02d", s / 60, s % 60))
    }
}

/**
 * Channel up / down: the lineup is a ring in guide order, Up = the previous entry, Down = the next (the web's `useZap`,
 * `isChannelKey`). A press only moves the highlight; the channel is tuned once the presses went quiet for [quietMs] (a
 * viewer pressing Down five times starts one stream, not five).
 */
class ChannelZap(private val channels: List<LiveChannelSpec>, private val currentId: String, private val quietMs: Long = 600L) {
    private var pending: String? = null
    private var lastPressAt = 0L

    val canZap: Boolean get() = channels.size > 1

    /** the channel highlighted by the presses so far (null = none pending) */
    val highlighted: LiveChannelSpec? get() = pending?.let { id -> channels.firstOrNull { it.id == id } }

    /** @param dir -1 = Channel up, +1 = Channel down; returns the channel now highlighted, null when there is nothing to zap to */
    fun press(nowMs: Long, dir: Int): LiveChannelSpec? {
        if (!canZap || dir == 0) return null
        val from = channels.indexOfFirst { it.id == (pending ?: currentId) }
        val to = when {
            from >= 0 -> Math.floorMod(from + dir, channels.size)
            dir > 0 -> 0
            else -> channels.size - 1
        }
        val ch = channels[to]
        lastPressAt = nowMs
        // back on the channel that is playing: nothing to tune
        pending = if (ch.id == currentId) null else ch.id
        return ch
    }

    /** call every tick: the channel to tune once presses went quiet (returned once), else null */
    fun due(nowMs: Long): LiveChannelSpec? {
        val id = pending ?: return null
        if (nowMs - lastPressAt < quietMs) return null
        pending = null
        return channels.firstOrNull { it.id == id }
    }

    /** a press is waiting for its quiet period (the bar shows the highlighted channel) */
    val waiting: Boolean get() = pending != null
}

/**
 * When to ask the web app for a fresh guide while a channel is open: every [everyMs], and as soon as the programme on screen has
 * ended (at most every [minGapMs], so a guide with a gap is not hammered). The first ask comes [everyMs] after tuning (the session
 * just carried fresh data).
 */
class GuideRefresh(private val everyMs: Long = 60_000L, private val minGapMs: Long = 15_000L) {
    private var last = Long.MIN_VALUE

    fun start(nowMs: Long) {
        last = nowMs
    }

    /** @param programEndWallMs end of the programme shown as "now" (wall clock), null when none; @param wallMs the wall clock */
    fun due(nowMs: Long, wallMs: Long, programEndWallMs: Long?): Boolean {
        if (last == Long.MIN_VALUE) {
            last = nowMs
            return false
        }
        val since = nowMs - last
        if (since >= everyMs) return true
        return programEndWallMs != null && wallMs >= programEndWallMs && since >= minGapMs
    }

    fun asked(nowMs: Long) {
        last = nowMs
    }
}

/** What the web app answers through `evsiuNative.liveUpdate(json)`. */
sealed class LiveUpdate {
    data class Guide(val channelId: String, val now: LiveProgramSpec?, val next: LiveProgramSpec?) : LiveUpdate()
    data class RecordResult(val programId: String, val ok: Boolean, val recording: Boolean, val timerId: String?, val message: String?) : LiveUpdate()
    data class FavoriteResult(val channelId: String, val ok: Boolean, val favorite: Boolean, val message: String?) : LiveUpdate()

    companion object {
        fun parse(json: String): LiveUpdate? {
            val o = try {
                Json.parse(json).obj()
            } catch (_: IllegalArgumentException) {
                null
            } ?: return null
            return when (o.str("type")) {
                "guide" -> Guide(o.str("channelId") ?: return null, LiveSpec.program(o["now"].obj()), LiveSpec.program(o["next"].obj()))
                "record" -> RecordResult(o.str("programId") ?: return null, o.bool("ok") ?: false, o.bool("recording") ?: false, o.str("timerId"), o.str("message"))
                "favorite" -> FavoriteResult(o.str("channelId") ?: return null, o.bool("ok") ?: false, o.bool("favorite") ?: false, o.str("message"))
                else -> null
            }
        }
    }
}

/** Now / next for the channel bar. */
object LiveGuide {
    /** when the programme on screen has ended, the next one takes its place (the session only knows now and next at the time of tuning) */
    fun nowNext(now: LiveProgramSpec?, next: LiveProgramSpec?, nowMs: Long): Pair<LiveProgramSpec?, LiveProgramSpec?> {
        if (now != null && nowMs >= now.endMs) {
            if (next != null && nowMs >= next.startMs) return next to null
            return null to next
        }
        return now to next
    }

    fun progress(p: LiveProgramSpec?, nowMs: Long): Float {
        if (p == null || p.endMs <= p.startMs) return 0f
        return ((nowMs - p.startMs).toFloat() / (p.endMs - p.startMs)).coerceIn(0f, 1f)
    }

    /** "8:30 PM" (the web's `toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })`) */
    fun clock(epochMs: Long, tz: TimeZone = TimeZone.getDefault()): String =
        SimpleDateFormat("h:mm a", Locale.US).also { it.timeZone = tz }.format(java.util.Date(epochMs))
}

/**
 * Touch: one tap shows / hides the controls, a second tap in the same third of the screen within [doubleMs] seeks (left
 * third -10 s, right third +10 s; keep tapping to keep seeking), a second tap in the middle plays / pauses. The single tap
 * action is delayed by [doubleMs] so it can be told from the first half of a double tap: post it with the [seq] returned by
 * [tap] and run it only if [singleDue] still says so.
 */
class TapTracker(private val doubleMs: Long = 300L) {
    enum class Zone { LEFT, CENTER, RIGHT }
    enum class Action { WAIT, SEEK_BACK, SEEK_FORWARD, TOGGLE_PLAY }

    private var lastAt = Long.MIN_VALUE / 2
    private var lastZone = Zone.CENTER
    private var pendingSingle = false

    /** the tap counter; a delayed single-tap action carries the value it was posted with */
    var seq = 0
        private set

    fun zone(x: Float, width: Float): Zone = when {
        width <= 0f -> Zone.CENTER
        x < width / 3f -> Zone.LEFT
        x > width * 2f / 3f -> Zone.RIGHT
        else -> Zone.CENTER
    }

    fun tap(nowMs: Long, x: Float, width: Float): Action {
        val z = zone(x, width)
        val chained = nowMs - lastAt <= doubleMs && z == lastZone
        lastAt = nowMs
        lastZone = z
        seq++
        if (!chained) {
            pendingSingle = true
            return Action.WAIT
        }
        pendingSingle = false
        return when (z) {
            Zone.LEFT -> Action.SEEK_BACK
            Zone.RIGHT -> Action.SEEK_FORWARD
            Zone.CENTER -> Action.TOGGLE_PLAY
        }
    }

    /** true once for the delayed single tap posted with [seq] (no later tap has come) */
    fun singleDue(seq: Int): Boolean {
        if (!pendingSingle || seq != this.seq) return false
        pendingSingle = false
        return true
    }

    /** x of a touch on a horizontal bar → a position, for tap-to-seek on the scrub bar */
    companion object {
        fun barPosition(x: Float, left: Float, right: Float, durationMs: Long): Long {
            val w = right - left
            if (w <= 0f || durationMs <= 0L) return 0L
            return (durationMs * ((x - left) / w).coerceIn(0f, 1f)).toLong().coerceIn(0L, durationMs)
        }

        /** "+20 s" / "−10 s": the seek hint, accumulated while the taps keep coming */
        fun hintText(totalMs: Long): String = (if (totalMs < 0) "−" else "+") + (min(Math.abs(totalMs), 3_600_000L) / 1000) + " s"
    }
}
