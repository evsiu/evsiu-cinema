package com.evsiu.cinema.tv

import android.content.Context
import android.os.SystemClock
import com.evsiu.cinema.core.PlaySpec
import com.evsiu.cinema.core.PlayerEvents
import com.evsiu.cinema.core.Spot
import com.evsiu.cinema.core.SpotSchedule
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Keeps the latest place of the playing film on the device and sends it to the server without the web page (core/SpotReports.kt has the
 * reason and the rules). One small file per play; it goes when the server has the stop, else at the app's next start.
 */
object SpotSender {
    private val io = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "evsiu-spot").also { it.isDaemon = true } }
    private val schedule = SpotSchedule()
    /** the play in front: its file is still being written, so a flush leaves it alone */
    @Volatile private var current = ""

    /** the server takes no report older than a week either */
    private const val KEEP_MS = 7 * 86_400_000L

    private fun dir(c: Context) = File(c.filesDir, "spots").apply { mkdirs() }
    private fun file(c: Context, playSessionId: String) = File(dir(c), playSessionId.filter { it.isLetterOrDigit() }.take(64) + ".json")

    /** a player event (main thread) */
    fun note(c: Context, spec: PlaySpec, event: String, positionSec: Double, creditsAtSec: Double?) {
        if (!Spot.keeps(spec, event, positionSec)) return
        val prefs = Prefs(c)
        val server = prefs.server ?: return
        val session = prefs.homeSession ?: return
        val spot = Spot(server, session, spec.itemId, spec.mediaSourceId, spec.playSessionId, positionSec, event, System.currentTimeMillis(), spec.durationSec, creditsAtSec)
        current = if (event == PlayerEvents.STOP) "" else spec.playSessionId
        val wait = schedule.delay(spec.playSessionId, event, SystemClock.elapsedRealtime())
        io.execute { write(c, spot) }
        if (wait != null) io.schedule({ if (send(spot, false) && event == PlayerEvents.STOP) file(c, spec.playSessionId).delete() }, wait, TimeUnit.MILLISECONDS)
    }

    /** at the app's start: places an earlier run could not deliver (switched off at the wall, no network) */
    fun flush(c: Context) {
        io.execute {
            for (f in dir(c).listFiles() ?: return@execute) {
                val spot = try { Spot.parse(f.readText()) } catch (_: java.io.IOException) { null }
                if (spot != null && spot.playSessionId == current) continue
                if (spot == null || System.currentTimeMillis() - spot.at > KEEP_MS || send(spot, true)) f.delete()
            }
        }
    }

    private fun write(c: Context, spot: Spot) {
        try {
            // whole or not at all: the box may lose power at any moment
            val f = file(c, spot.playSessionId)
            val tmp = File(f.path + ".tmp")
            tmp.writeText(spot.toJson())
            if (!tmp.renameTo(f)) tmp.delete()
        } catch (e: java.io.IOException) {
            android.util.Log.w("EvsiuSpot", "not kept", e)
        }
    }

    /** true = delivered, or never deliverable (the sign-in ended, a malformed report); anything else (a proxy's page, a busy server) is tried again */
    private fun send(spot: Spot, queued: Boolean): Boolean = try {
        val h = URL(spot.server.trimEnd('/') + Spot.PATH).openConnection() as HttpURLConnection
        try {
            h.connectTimeout = 5000
            h.readTimeout = 10000
            h.requestMethod = "POST"
            h.doOutput = true
            h.setRequestProperty("Content-Type", "application/json")
            h.setRequestProperty("x-evsiu-session", spot.session)
            h.outputStream.use { it.write(spot.body(System.currentTimeMillis(), queued).toByteArray()) }
            h.responseCode.let { it in 200..299 || it == 400 || it == 401 }
        } finally {
            h.disconnect()
        }
    } catch (e: java.io.IOException) {
        android.util.Log.w("EvsiuSpot", "not sent: $e")
        false
    }
}
