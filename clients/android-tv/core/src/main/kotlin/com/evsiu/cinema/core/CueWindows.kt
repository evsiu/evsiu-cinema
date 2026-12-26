package com.evsiu.cinema.core

data class TextCue(val startSec: Double, val endSec: Double, val text: String)

/**
 * Text subtitles in windows of 30 s around the playhead (shared/subs/cuewindow.ts, web/src/player/subs.ts attachCueWindows): the
 * server reads just that stretch of the film, so a pick shows at once. The whole-track address first waits for the server to read
 * the whole film, and the player holds the picture until it arrives.
 * Pure bookkeeping: which windows to ask for, and what is on screen. Not thread-safe: the caller keeps it on one thread.
 */
class CueWindows(val base: String) {
    private val have = HashMap<Int, List<TextCue>>()
    private val busy = HashSet<Int>()
    private val tries = HashMap<Int, Int>()
    private val again = HashMap<Int, Long>()

    fun url(window: Int): String = "$base/$window.vtt"

    /** the windows to ask for now (marked as asked): the playhead's, the next, and past the middle the one after */
    fun wanted(posSec: Double, nowMs: Long): List<Int> {
        val w = windowOf(posSec)
        val list = if (posSec - w * WIN_SEC > WIN_SEC / 2) listOf(w, w + 1, w + 2) else listOf(w, w + 1)
        return list.filter { it !in have && it !in busy && (tries[it] ?: 0) < MAX_TRIES && nowMs >= (again[it] ?: 0L) }.onEach {
            busy += it
            tries[it] = (tries[it] ?: 0) + 1
        }
    }

    fun loaded(window: Int, vtt: String) {
        busy -= window
        have[window] = parse(vtt)
    }

    fun failed(window: Int, nowMs: Long) {
        busy -= window
        again[window] = nowMs + RETRY_MS
        // after a few quick tries it rests, then starts over: a translator that refused comes back
        if ((tries[window] ?: 0) >= MAX_TRIES) {
            tries -= window
            again[window] = nowMs + REST_MS
        }
    }

    /** a jump: windows that were given up on may be asked for again */
    fun seeked() {
        tries.clear()
        again.clear()
    }

    /** the lines on screen at [posSec]; a cue that starts in one window and ends in the next is in both, and shows once */
    fun at(posSec: Double): List<String> {
        val w = windowOf(posSec)
        return listOfNotNull(have[w - 1], have[w]).flatten().filter { posSec >= it.startSec && posSec < it.endSec }.sortedBy { it.startSec }.map { it.text }.distinct()
    }

    companion object {
        const val WIN_SEC = 30
        const val MAX_TRIES = 5
        const val RETRY_MS = 2500L
        const val REST_MS = 30_000L

        /** the server's answer when it could not translate a translated track (server/src/app.ts, subs_translate_failed) */
        const val UNTRANSLATED = 502

        fun windowOf(posSec: Double): Int = if (posSec <= 0) 0 else (posSec / WIN_SEC).toInt()

        private val TIME = Regex("""^(?:(\d+):)?(\d{1,2}):(\d{2})\.(\d{3})$""")

        private fun sec(t: String): Double? {
            val m = TIME.find(t.trim()) ?: return null
            val (h, mi, s, ms) = m.destructured
            return (h.ifEmpty { "0" }).toInt() * 3600.0 + mi.toInt() * 60 + s.toInt() + ms.toInt() / 1000.0
        }

        fun parse(vtt: String): List<TextCue> = vtt.replace("\r", "").split(Regex("\n{2,}")).mapNotNull { block ->
            val lines = block.split("\n")
            val i = lines.indexOfFirst { it.contains("-->") }
            if (i < 0) return@mapNotNull null
            val a = sec(lines[i].substringBefore("-->"))
            val b = sec(lines[i].substringAfter("-->").trim().substringBefore(' '))
            val text = lines.drop(i + 1).joinToString("\n").replace(Regex("""\{\\[^}]*\}"""), "").trim()
            if (a == null || b == null || text.isEmpty()) null else TextCue(a, b, text)
        }

        /** the address of a play's windows: relative to the server the stream comes from */
        fun absolute(cues: String?, streamUrl: String): String? = when {
            cues.isNullOrEmpty() -> null
            cues.startsWith("http://") || cues.startsWith("https://") -> cues
            cues.startsWith("/") -> Regex("""^https?://[^/]+""").find(streamUrl)?.let { it.value + cues }
            else -> null
        }
    }
}
