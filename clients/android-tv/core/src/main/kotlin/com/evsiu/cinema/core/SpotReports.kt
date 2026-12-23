package com.evsiu.cinema.core

/**
 * The TV app's own way of saving where a film was left (23 Dec 2026). The web page normally reports it, from the player's events; on
 * 22 Dec a Zidoo build whose page received no events lost the place of everything played on it. So the player also keeps the latest
 * place on the device and sends it to the same address itself, marked `backup`: the server uses it only when the page has gone quiet
 * (server/src/catalog/progress.ts backupNeeded). This file is the rules; the sender is app/.../SpotSender.kt.
 */
data class Spot(
    val server: String,
    /** the sign-in the play belongs to: a place kept until the next start is never filed under another profile */
    val session: String,
    val itemId: String,
    val mediaSourceId: String,
    val playSessionId: String,
    val positionSec: Double,
    /** progress | pause | stop */
    val event: String,
    /** this device's clock when the position was read */
    val at: Long,
    val durationSec: Double,
    val creditsAtSec: Double?,
) {
    /** the body of POST /api/playback/report (shared/api.ts ReportBody); [queued]: delivered by a later run of the app */
    fun body(sentAt: Long, queued: Boolean): String {
        val m = linkedMapOf<String, Any?>("itemId" to itemId, "mediaSourceId" to mediaSourceId, "playSessionId" to playSessionId,
            "positionSec" to positionSec, "event" to event, "at" to at, "sentAt" to sentAt, "backup" to true)
        if (durationSec > 0) m["durationSec"] = durationSec
        creditsAtSec?.let { m["creditsAtSec"] = it }
        if (queued) m["queued"] = true
        return Json.stringify(m)
    }

    fun toJson(): String = Json.stringify(linkedMapOf("server" to server, "session" to session, "itemId" to itemId, "mediaSourceId" to mediaSourceId,
        "playSessionId" to playSessionId, "positionSec" to positionSec, "event" to event, "at" to at, "durationSec" to durationSec, "creditsAtSec" to creditsAtSec))

    companion object {
        const val PATH = "/api/playback/report"

        fun parse(json: String): Spot? {
            val o = try { Json.parse(json).obj() } catch (_: RuntimeException) { null } ?: return null
            return Spot(o.str("server") ?: return null, o.str("session") ?: return null, o.str("itemId") ?: return null, o.str("mediaSourceId") ?: "",
                o.str("playSessionId") ?: return null, o.num("positionSec") ?: return null, o.str("event") ?: "stop", o.num("at")?.toLong() ?: return null,
                o.num("durationSec") ?: 0.0, o.num("creditsAtSec"))
        }

        /** a place worth keeping: a film or an episode from the server, somebody watching, and the player really going (not its first instant) */
        fun keeps(spec: PlaySpec, event: String, positionSec: Double): Boolean =
            !spec.isLive && spec.offlineId == null && !spec.untracked && spec.itemId.isNotEmpty() && spec.playSessionId.isNotEmpty() &&
                (event == PlayerEvents.PROGRESS || event == PlayerEvents.PAUSE || event == PlayerEvents.STOP) && positionSec >= 1.0
    }
}

/** when the kept place is sent: a stop and a pause a moment after the page's own report, progress every [everyMs] */
class SpotSchedule(private val everyMs: Long = 30_000, private val pageFirstMs: Long = 4_000) {
    private var play = ""
    private var last = 0L

    /** ms to wait before sending this event's place, or null = keep it on the device only */
    fun delay(playSessionId: String, event: String, now: Long): Long? {
        if (playSessionId != play) {
            play = playSessionId
            last = now
        }
        if (event == PlayerEvents.STOP || event == PlayerEvents.PAUSE) return pageFirstMs
        if (now - last < everyMs) return null
        last = now
        return 0L
    }
}
