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

    /** pieces fetched into memory per language while the panel is open: ~15 s from the playhead, enough to start and keep going */
    const val AHEAD_SEGMENTS = 4

    /**
     * What the player fetches into memory for each other language once its warm-up has started (11 Dec 2026: the server side was
     * ready in ~30 ms, but Media3 still asked for the playlist, then the init, then each piece in turn over the stick's Wi-Fi, and
     * the picture held ~2 s). The playlist, the init and the pieces from the playhead on; the pieces carry ?ahead=1 so the server
     * only serves them from the warm job (never starts or keeps one). Media3 then reads all of it from memory (PreloadDataSource),
     * under the plain URL ([key]).
     */
    fun aheadUrls(warmUrl: String): List<String> {
        val m = Regex("^(.*/evsiu/a/)(\\d+)/(\\d+)\\.m4s(\\?.*)?$").find(warmUrl) ?: return emptyList()
        val (base, idx, seg) = m.destructured
        val first = seg.toLong()
        return listOf("$base$idx.m3u8", "$base$idx/init.mp4") + (first until first + AHEAD_SEGMENTS).map { "$base$idx/$it.m4s?ahead=1" }
    }

    /** the URL a fetched-ahead piece is kept under: what Media3 will ask for (no query) */
    fun key(url: String): String = url.substringBefore('?')
}

/**
 * When the picture may go on after an in-place audio switch. The switch re-enables only the audio renderer; Media3 then holds
 * the picture until the new sound is buffered, and by default until 6 s of it are (the after-a-stall rule), ~2 s of frozen
 * picture on Spider-Man BND (11 Dec). Right after a switch, 1 s of new sound is enough: the pieces are in memory or come from
 * a running job in ~30 ms, and the picture's own buffer is untouched. Any other stall keeps the normal rule.
 */
object AudioResume {
    const val WINDOW_MS = 8_000L
    const val MIN_BUFFERED_US = 1_000_000L

    fun startNow(nowMs: Long, switchedAtMs: Long, bufferedUs: Long): Boolean =
        switchedAtMs > 0 && nowMs >= switchedAtMs && nowMs - switchedAtMs <= WINDOW_MS && bufferedUs >= MIN_BUFFERED_US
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
