package com.evsiu.cinema.core

/**
 * Audio switch without a wait (10 Dec 2026, Spider-Man: Brand New Day on the Fire TV): the server makes each other language of an
 * HLS session on demand (server/src/playback/audiohls.ts), and a first switch waited ~4 s for that. When the Audio panel opens,
 * the player asks the server to start every OTHER language at the playhead (?warm=1, answered at once), so the server has it running by the time one is
 * picked. Never the language playing now: a second request on its track would restart the server's job at the playhead and stall
 * the sound. Only for the server's own sidecar master (".../evsiu/master.m3u8"); a direct file or a plain transcode gets nothing.
 */
object AudioWarm {
    /** the sidecar's segment length (server/src/playback/audiohls.ts SEG_SEC) */
    const val SEG_SEC = 3.84
    const val MAX = 3

    fun urls(masterUrl: String, offered: List<Int>, playing: Int?, positionMs: Long): List<String> {
        if (playing == null) return emptyList()
        val q = masterUrl.indexOf('?')
        val path = if (q >= 0) masterUrl.substring(0, q) else masterUrl
        if (!path.endsWith("/evsiu/master.m3u8")) return emptyList()
        val base = path.removeSuffix("master.m3u8")
        val seg = (positionMs.coerceAtLeast(0L) / 1000.0 / SEG_SEC).toLong()
        return offered.distinct().filter { it != playing && it >= 0 }.take(MAX).map { "${base}a/$it/$seg.m4s?warm=1" }
    }
}

/**
 * How an in-place audio switch restarts (10 Dec 2026, Spider-Man BND on the Fire TV: still ~1 s of stopped picture after the
 * back-buffer fix). An HLS session carries each language as its own rendition with absolute timestamps: switching it re-enables
 * only the audio renderer, which picks the new sound up at the playhead while the picture keeps playing, so no seek. A direct
 * file (one container, the new track's samples start where the extractor has read to) and tunneled playback (picture and sound
 * share one audio session) still seek to the playhead so both restart together in step.
 */
object AudioSwitch {
    fun seekAfter(isHls: Boolean, tunneling: Boolean): Boolean = !isHls || tunneling
}
