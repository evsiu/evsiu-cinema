package com.evsiu.cinema.core

/**
 * One play, summed up when the player closes: what really decoded and what reached the TV and the soundbar. Sent with
 * the `closed` event; the web app posts it to the server log ("play-report"), so a new box (the Zidoo, whose firmware
 * blocks debugging) is checked from one play: direct or not, DV or HDR10 decoder, TrueHD passed through or converted,
 * how many display-mode switches, dropped frames, stalls. Read-only: nothing here changes a decision.
 */
class PlayReport(private val openedAtMs: Long) {
    var videoDecoder: String? = null
    var audioDecoder: String? = null
    /** e.g. "video/hevc hvc1.2.4.L153 3840x1608 23.976fps PQ" */
    var video: String? = null
    /** e.g. "audio/true-hd 8ch" */
    var audio: String? = null
    /** the bitstream format that went out over HDMI, or null when decoded here */
    var passthrough: String? = null
    /** the HDMI sink listed plain Dolby Digital only (PassthroughEvidence.kt) */
    var bareSink = false
    /** the plug the box sends sound to, when it says (BoxSoundPlug.kt) */
    var soundPlug: String? = null
    /** the box's own HDMI sound settings, when it says (BoxSoundSettings.kt) */
    var boxSound: String? = null
    var dvDecoderBlocked = false
    var firstFrameMs: Long? = null
    var rebuffers = 0
    var underruns = 0
    /** sound streams of an earlier player still open when this one's opened; anything but 0 is a fault (SoundStreams.kt) */
    var soundOverlap = 0
    var droppedFrames = 0L
    /** display-mode (frame rate) switches the app asked for: one per play is right; two = the box switched too */
    var modeSwitches = 0
    /** the film's rate, and what the display offered for it (why it did or did not switch) */
    var fps: Float? = null
    var mode: String? = null
    private val errors = ArrayList<String>()
    /** what the viewer picked in the Audio and Subtitles panels and what came of it, in order (a pick that did nothing left no trace on 22 Dec 2026) */
    private val picks = ArrayList<String>()

    /** picture and sound after each start and skip */
    val skips = SkipTimes()

    fun pick(what: String) {
        if (picks.size < MAX_PICKS) picks += what
    }

    fun firstFrame(nowMs: Long) {
        if (firstFrameMs == null) firstFrameMs = (nowMs - openedAtMs).coerceAtLeast(0)
    }

    fun error(name: String) {
        if (errors.size < MAX_ERRORS) errors += name
    }

    fun toMap(nowMs: Long, positionMs: Long): Map<String, Any?> = linkedMapOf(
        "videoDecoder" to videoDecoder,
        "audioDecoder" to audioDecoder,
        "video" to video,
        "audio" to audio,
        "passthrough" to passthrough,
        "bareSink" to bareSink,
        "soundPlug" to soundPlug,
        "boxSound" to boxSound,
        "dvDecoderBlocked" to dvDecoderBlocked,
        "firstFrameMs" to firstFrameMs,
        "watchedSec" to (positionMs / 1000).coerceAtLeast(0),
        "openSec" to ((nowMs - openedAtMs) / 1000).coerceAtLeast(0),
        "rebuffers" to rebuffers,
        "underruns" to underruns,
        "soundOverlap" to soundOverlap,
        "droppedFrames" to droppedFrames,
        "modeSwitches" to modeSwitches,
        "fps" to fps,
        "mode" to mode,
        "errors" to errors.toList(),
        "picks" to picks.toList(),
        "skips" to skips.lines(),
    )

    companion object {
        const val MAX_ERRORS = 5
        const val MAX_PICKS = 20

        /** C.COLOR_TRANSFER_*: 6 = PQ (HDR10 / DV base), 7 = HLG, 3 = SDR */
        fun transferName(t: Int): String? = when (t) {
            6 -> "PQ"
            7 -> "HLG"
            3 -> "SDR"
            else -> null
        }

        fun videoLine(mime: String?, codecs: String?, width: Int, height: Int, fps: Float, transfer: Int): String =
            listOfNotNull(
                mime, codecs,
                if (width > 0 && height > 0) "${width}x$height" else null,
                if (fps > 0f) "%.3ffps".format(java.util.Locale.ROOT, fps) else null,
                transferName(transfer),
            ).joinToString(" ")

        fun audioLine(mime: String?, channels: Int): String = listOfNotNull(mime, if (channels > 0) "${channels}ch" else null).joinToString(" ")
    }
}
