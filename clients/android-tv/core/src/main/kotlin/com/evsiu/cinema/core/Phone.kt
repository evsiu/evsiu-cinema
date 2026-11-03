package com.evsiu.cinema.core

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.roundToInt

/** Vertical drags on a touch screen: left half = brightness, right half = volume (the usual phone player gesture). */
object SwipeAdjust {
    enum class Axis { NONE, VERTICAL, HORIZONTAL }
    enum class Side { LEFT, RIGHT }

    /** which way a drag goes once it passed the touch slop; vertical wins only when clearly vertical */
    fun axis(dx: Float, dy: Float, slop: Float): Axis = when {
        max(abs(dx), abs(dy)) <= slop -> Axis.NONE
        abs(dy) > abs(dx) * 1.5f -> Axis.VERTICAL
        else -> Axis.HORIZONTAL
    }

    fun side(x: Float, width: Float): Side = if (width > 0f && x >= width / 2f) Side.RIGHT else Side.LEFT

    /** a drag of the full view height moves the level by [FULL_RANGE] (dragging up raises it); result in 0..1 */
    fun level(start: Float, dyPx: Float, heightPx: Float): Float {
        if (heightPx <= 0f) return start.coerceIn(0f, 1f)
        return (start + (-dyPx / heightPx) * FULL_RANGE).coerceIn(0f, 1f)
    }

    const val FULL_RANGE = 1.2f

    /** brightness never goes fully black (a black screen looks broken); 0.02 is the lowest the window is asked for */
    fun brightness(level: Float): Float = level.coerceIn(0.02f, 1f)

    /** a stream-volume step for a 0..1 level (0..max) */
    fun volumeStep(level: Float, maxStep: Int): Int = (level.coerceIn(0f, 1f) * max(0, maxStep)).roundToInt().coerceIn(0, max(0, maxStep))

    fun percent(level: Float): Int = (level.coerceIn(0f, 1f) * 100f).roundToInt()
}

/** Picture-in-picture window shape. Android accepts aspect ratios between 1:2.39 and 2.39:1. */
object Pip {
    private const val MAX = 2.39
    private const val MIN = 1.0 / 2.39

    /** the aspect (numerator, denominator) for a video of [width]x[height] with pixel aspect [pixelRatio]; 16:9 when unknown */
    fun aspect(width: Int, height: Int, pixelRatio: Float = 1f): Pair<Int, Int> {
        if (width <= 0 || height <= 0) return 16 to 9
        val ratio = (width * (if (pixelRatio > 0f) pixelRatio else 1f)).toDouble() / height
        val r = ratio.coerceIn(MIN, MAX)
        // keep it exact enough for the framework, which takes two ints
        return (r * 1000).roundToInt() to 1000
    }

    /** enter PiP when the viewer leaves by Home: only while something is playing and no question is open */
    fun shouldEnter(supported: Boolean, touchDevice: Boolean, playing: Boolean, tuning: Boolean, closing: Boolean): Boolean =
        supported && touchDevice && playing && !tuning && !closing
}

/** Sleep timer (web: Player.tsx `Sleep`): off, N minutes, or the end of the episode / movie. */
class SleepTimer {
    enum class Kind { OFF, TIMER, END }

    var kind = Kind.OFF
        private set
    var minutes = 0
        private set
    private var endsAt = 0L

    val armed: Boolean get() = kind != Kind.OFF
    val atEnd: Boolean get() = kind == Kind.END

    fun off() {
        kind = Kind.OFF
        minutes = 0
    }

    fun startTimer(nowMs: Long, mins: Int) {
        kind = Kind.TIMER
        minutes = mins
        endsAt = nowMs + mins * 60_000L
    }

    fun endOfEpisode() {
        kind = Kind.END
        minutes = 0
    }

    /** true once when a timer ran out (then it is off again) */
    fun due(nowMs: Long): Boolean {
        if (kind != Kind.TIMER || nowMs < endsAt) return false
        off()
        return true
    }

    fun remainingSec(nowMs: Long): Int = if (kind == Kind.TIMER) max(0L, (endsAt - nowMs + 999) / 1000).toInt() else 0

    /** the pill: "Sleep in 12:30" / "Sleep at end of episode" */
    fun pill(nowMs: Long, movie: Boolean): String = when (kind) {
        Kind.OFF -> ""
        Kind.END -> if (movie) "Sleep at end of movie" else "Sleep at end of episode"
        Kind.TIMER -> {
            val s = remainingSec(nowMs)
            "Sleep in " + (s / 60) + ":" + (s % 60).toString().padStart(2, '0')
        }
    }

    companion object {
        val MINUTES = listOf(15, 30, 60)
    }
}

/** Audio effects (web: audioFx.ts "Enhance Dialogue" / "Reduce Loud Sounds") as android.media.audiofx.DynamicsProcessing settings. */
object AudioFx {
    data class EqBand(val cutoffHz: Float, val gainDb: Float)
    data class Limiter(val attackMs: Float, val releaseMs: Float, val ratio: Float, val thresholdDb: Float, val postGainDb: Float)
    data class Plan(val preEq: List<EqBand>, val limiter: Limiter?)

    data class Availability(val ok: Boolean, val reason: String? = null)

    /** DynamicsProcessing exists from Android 9 (API 28) and needs decoded PCM: a bitstreamed track reaches the soundbar untouched */
    fun availability(sdk: Int, passthrough: Boolean): Availability = when {
        sdk < 28 -> Availability(false, "Sound adjustments need Android 9 or newer.")
        passthrough -> Availability(false, "This track goes to your soundbar untouched (passthrough), so the app can't adjust dialogue or loudness. Your soundbar's own dialogue/night modes still work.")
        else -> Availability(true)
    }

    /**
     * Dialogue: the web high-passes at 90 Hz and lifts 2.8 kHz by 7 dB; DynamicsProcessing's EQ bands are shelves up to a cutoff, so
     * that becomes: below 90 Hz down 12 dB, 90 Hz-1.8 kHz flat, 1.8-4 kHz +6 dB, above flat. Night: the web compressor (-30 dB,
     * 10:1, 4 ms / 250 ms) with 1.6x make-up gain (about +4 dB) as the limiter stage. Null = nothing to do.
     */
    fun plan(dialogue: Boolean, night: Boolean, boostDb: Float = 0f): Plan? {
        val boost = boostDb.coerceIn(0f, 9f)
        if (!dialogue && !night && boost <= 0f) return null
        val eq = if (dialogue) listOf(EqBand(90f, -12f), EqBand(1800f, 0f), EqBand(4000f, 6f), EqBand(20000f, 0f)) else emptyList()
        // night: the web compressor (-30 dB, 10:1) with +4 dB make-up. A boost alone (web: gain 1.7 behind a -10 dB / 3:1 limiter)
        // is a gentle limiter so the extra level never clips on a loud ad; with night mode the boost only adds to the make-up gain.
        val lim = if (night) Limiter(4f, 250f, 10f, -30f, 4f + boost) else if (boost > 0f) Limiter(4f, 250f, 3f, -10f, boost) else null
        return Plan(eq, lim)
    }

    /** web Player.tsx: live channels on a TV get gain 1.7 (about +4.6 dB); films and phones are left alone */
    const val LIVE_TV_BOOST_DB = 4.6f

    fun liveBoostDb(live: Boolean, tv: Boolean): Float = if (live && tv) LIVE_TV_BOOST_DB else 0f
}

/** Names for the tracks of the text-track panel, including the CEA-608/708 captions inside a live channel. */
object CaptionLabel {
    fun isCea(mime: String?, codecs: String?): Boolean {
        val m = (mime ?: "").lowercase()
        val c = (codecs ?: "").lowercase()
        return m.contains("cea-608") || m.contains("cea-708") || c.contains("cea-608") || c.contains("cea-708")
    }

    /**
     * @param channel `Format.accessibilityChannel` (CEA: 1-4 for 608 CC1-CC4, the service number for 708), or -1
     * @param ordinal the track's position among the text tracks (0-based), the fallback name
     */
    fun of(label: String?, language: String?, mime: String?, codecs: String?, channel: Int, ordinal: Int): String {
        val lang = language?.takeIf { it.isNotBlank() && it != "und" }?.uppercase()
        if (!label.isNullOrBlank()) return listOfNotNull(label, if (lang != null && !label.contains(lang, true)) lang else null).joinToString(" · ")
        if (isCea(mime, codecs)) {
            val n = if (channel > 0) channel else ordinal + 1
            val name = if ((mime ?: "").contains("708", true) || (codecs ?: "").contains("708", true)) "Captions (708 service $n)" else "Captions CC$n"
            return listOfNotNull(name, lang).joinToString(" · ")
        }
        return listOfNotNull(lang ?: "Subtitles ${ordinal + 1}").joinToString(" · ")
    }
}
