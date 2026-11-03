package com.evsiu.cinema.core

/** One audio rendition/track as the player reports it (mime as ExoPlayer names it, e.g. "audio/eac3-joc"). */
data class AudioCandidate(
    val language: String?,
    val channels: Int,
    val mime: String?,
    val isDefault: Boolean = false,
    /** the device can play it (decoder present, or the sink passes it through) */
    val playable: Boolean = true,
)

/**
 * Which audio track to start on when the BFF named none (web/src/player/audioPick.ts, extended for what Media3 can
 * pass through): the profile's language first, then the most channels, then the best codec (lossless bitstream >
 * Atmos > DD+ > DTS > DD > the rest), then the file's default flag. Tracks the device cannot play never win.
 */
object AudioPick {
    fun codecRank(mime: String?): Int {
        val m = mime?.lowercase() ?: return 0
        return when {
            m.contains("true-hd") || m.contains("truehd") -> 7
            m.contains("dts.uhd") || m.contains("dts-uhd") -> 7
            m.contains("vnd.dts.hd") -> 6
            m.contains("eac3-joc") -> 5
            m.contains("eac3") -> 4
            m.contains("vnd.dts") -> 3
            m.contains("ac3") -> 2
            m.contains("aac") || m.contains("mp4a") -> 1
            else -> 0
        }
    }

    /** index of the track to use, or -1 when there is nothing to choose between */
    fun best(tracks: List<AudioCandidate>, wantLang: String?): Int {
        if (tracks.size < 2) return -1
        val want = if (wantLang == null || wantLang == "orig") null else SubtitlePick.norm(wantLang)
        var best = -1
        var bestKey = ""
        tracks.forEachIndexed { i, t ->
            if (!t.playable) return@forEachIndexed
            val langHit = if (want != null && SubtitlePick.norm(t.language) == want) 1 else 0
            val key = listOf(langHit, minOf(t.channels, 8), codecRank(t.mime), if (t.isDefault) 1 else 0).joinToString("") { it.toString().padStart(2, '0') }
            if (key > bestKey) {
                bestKey = key
                best = i
            }
        }
        return best
    }

    fun codecName(mime: String?): String? {
        val m = mime?.lowercase() ?: return null
        return when {
            m.contains("eac3-joc") -> "Dolby Digital Plus Atmos"
            m.contains("eac3") -> "Dolby Digital Plus"
            m.contains("ac3") -> "Dolby Digital"
            m.contains("true-hd") || m.contains("truehd") -> "Dolby TrueHD"
            m.contains("dts.uhd") || m.contains("dts-uhd") -> "DTS:X"
            m.contains("vnd.dts.hd") -> "DTS-HD"
            m.contains("vnd.dts") -> "DTS"
            m.contains("aac") || m.contains("mp4a") -> "AAC"
            m.contains("flac") -> "FLAC"
            m.contains("opus") -> "Opus"
            m.contains("mpeg") -> "MP3"
            else -> mime
        }
    }

    fun channelLabel(channels: Int): String? = when {
        channels <= 0 -> null
        channels == 1 -> "Mono"
        channels == 2 -> "Stereo"
        channels == 6 -> "5.1"
        channels == 8 -> "7.1"
        else -> "${channels}ch"
    }
}

/** Subtitle look from the profile's settings (size small|medium|large, style plain|shadow|box). */
object SubtitleLook {
    enum class Edge { NONE, SHADOW, BOX }

    /** multiplier on the player's default caption size; medium is the app's long-standing 1.1 */
    fun sizeScale(size: String?): Float = when (size) {
        "small" -> 0.85f
        "large" -> 1.4f
        else -> 1.1f
    }

    fun edge(style: String?): Edge = when (style) {
        "plain" -> Edge.NONE
        "box" -> Edge.BOX
        else -> Edge.SHADOW
    }

    /** next value when cycling the in-player size control: small → medium → large → small */
    fun nextSize(size: String?): String = when (size) {
        "small" -> "medium"
        "large" -> "small"
        else -> "large"
    }
}
