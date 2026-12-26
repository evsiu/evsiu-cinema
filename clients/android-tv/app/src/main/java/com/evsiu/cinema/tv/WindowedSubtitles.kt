package com.evsiu.cinema.tv

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.text.Html
import androidx.annotation.OptIn
import androidx.media3.common.text.Cue
import androidx.media3.common.util.UnstableApi
import com.evsiu.cinema.core.CueWindows
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/** Shows a text subtitle track window by window (core/CueWindows.kt), drawn by the player's own subtitle view. Main thread only. */
@OptIn(UnstableApi::class)
class WindowedSubtitles(
    base: String,
    private val position: () -> Double,
    /** the server could not translate these lines; said once, and they are asked for again */
    private val untranslated: () -> Unit = {},
    private val show: (List<Cue>) -> Unit,
) {
    private val windows = CueWindows(base)
    private val ui = Handler(Looper.getMainLooper())
    private val net = Executors.newFixedThreadPool(2)
    private var stopped = false
    private var shown: List<String> = emptyList()
    private var last = -1.0
    private var said = false

    private val run = object : Runnable {
        override fun run() {
            if (stopped) return
            step()
            ui.postDelayed(this, 100)
        }
    }

    fun start() = run.run()

    private fun step() {
        val pos = position()
        if (last >= 0 && kotlin.math.abs(pos - last) > 5) windows.seeked()
        last = pos
        for (w in windows.wanted(pos, SystemClock.elapsedRealtime())) net.execute {
            val (code, text) = read(windows.url(w))
            ui.post {
                if (text != null) windows.loaded(w, text) else windows.failed(w, SystemClock.elapsedRealtime())
                if (code == CueWindows.UNTRANSLATED && !said && !stopped) {
                    said = true
                    untranslated()
                }
            }
        }
        val now = windows.at(pos)
        if (now == shown) return
        shown = now
        show(cues())
    }

    /** the player cleared the subtitle view (a seek, a track change): draw what is on screen again */
    fun redraw() {
        if (!stopped && shown.isNotEmpty()) show(cues())
    }

    private fun cues(): List<Cue> {
        if (shown.isEmpty()) return emptyList()
        val html = shown.joinToString("<br>") { it.replace("\n", "<br>") }
        return listOf(Cue.Builder().setText(Html.fromHtml(html, Html.FROM_HTML_MODE_LEGACY)).build())
    }

    fun stop() {
        if (stopped) return
        stopped = true
        ui.removeCallbacksAndMessages(null)
        net.shutdownNow()
        show(emptyList())
    }

    /** the answer's code and, when it is good, its text */
    private fun read(url: String): Pair<Int, String?> = try {
        val c = URL(url).openConnection() as HttpURLConnection
        c.connectTimeout = 5000
        c.readTimeout = 40_000
        try {
            val code = c.responseCode
            code to if (code == 200) c.inputStream.use { it.readBytes().toString(Charsets.UTF_8) } else null
        } finally {
            c.disconnect()
        }
    } catch (_: Exception) {
        0 to null
    }
}
