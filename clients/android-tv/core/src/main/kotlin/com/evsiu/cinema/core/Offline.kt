package com.evsiu.cinema.core

/**
 * Offline downloads on the TV app (Fire TV, Zidoo, Shield): the list of copies saved on this device and their expiry rules.
 * The same rules as the web app's shared/downloads.ts: a copy ends `expiresAt` (its save window, renewed by the web app while
 * online) or `afterPlayHours` after the first Play, whichever comes first; a revoked copy ends at once. The bytes themselves
 * live in the app's Media3 download cache (app/OfflineDownloads.kt); this is only the bookkeeping, kept as one JSON file.
 */
data class OfflineSub(val label: String, val language: String, val file: String)

data class OfflineCopy(
    val id: String,
    val titleId: String,
    val episodeId: String?,
    val title: String,
    val subtitle: String?,
    /** the HLS / file address the copy was cut from: the key of its bytes in the download cache */
    val url: String,
    val durationSec: Double,
    val expiresAt: Long,
    val afterPlayHours: Int,
    val firstPlayedAt: Long? = null,
    val positionSec: Double = 0.0,
    val subs: List<OfflineSub> = emptyList(),
) {
    fun expired(now: Long): Boolean = now >= expiresAt

    /** the first Play starts the short clock (later plays change nothing); never lengthens the copy */
    fun played(now: Long): OfflineCopy =
        if (firstPlayedAt != null) this else copy(firstPlayedAt = now, expiresAt = minOf(expiresAt, now + afterPlayHours * HOUR))

    /** where Play starts: the saved spot, unless it is in the first 30 s or the last 90 s (then from the top) */
    fun startSec(): Double = if (positionSec > 30 && (durationSec <= 0 || positionSec < durationSec - 90)) positionSec else 0.0

    /** "Watch within 13 days" before the first play, "Leaves in 2 days" after */
    fun remainingLine(now: Long): String {
        val left = expiresAt - now
        val span = when {
            left <= 0 -> return "Expired"
            left >= 2 * DAY -> "${left / DAY} days"
            left >= DAY -> "1 day"
            left >= 2 * HOUR -> "${left / HOUR} hours"
            left >= HOUR -> "1 hour"
            else -> "${maxOf(1, (left + 59_999) / 60_000)} min"
        }
        return if (firstPlayedAt != null) "Leaves in $span" else "Watch within $span"
    }

    fun toJson(): Map<String, Any?> = mapOf(
        "id" to id, "titleId" to titleId, "episodeId" to episodeId, "title" to title, "subtitle" to subtitle, "url" to url,
        "durationSec" to durationSec, "expiresAt" to expiresAt.toDouble(), "afterPlayHours" to afterPlayHours.toDouble(),
        "firstPlayedAt" to firstPlayedAt?.toDouble(), "positionSec" to positionSec,
        "subs" to subs.map { mapOf("label" to it.label, "language" to it.language, "file" to it.file) },
    )

    companion object {
        const val HOUR = 3_600_000L
        const val DAY = 24 * HOUR

        /** one copy from the web app's dlStart / dlUpdate JSON or the saved file; null if it lacks what playback needs */
        fun fromJson(m: Map<String, Any?>?): OfflineCopy? {
            if (m == null) return null
            val id = m.str("id")?.takeIf { SAFE_ID.matches(it) } ?: return null
            val url = m.str("url")?.takeIf { it.startsWith("http://") || it.startsWith("https://") } ?: return null
            val expiresAt = m.num("expiresAt")?.toLong() ?: return null
            return OfflineCopy(
                id = id,
                titleId = m.str("titleId") ?: "",
                episodeId = m.str("episodeId"),
                title = m.str("title") ?: "",
                subtitle = m.str("subtitle"),
                url = url,
                durationSec = m.num("durationSec") ?: 0.0,
                expiresAt = expiresAt,
                afterPlayHours = (m.num("afterPlayHours") ?: 48.0).toInt().coerceIn(1, 24 * 14),
                firstPlayedAt = m.num("firstPlayedAt")?.toLong(),
                positionSec = m.num("positionSec") ?: 0.0,
                subs = m["subs"].list().mapNotNull { s ->
                    val o = s.obj() ?: return@mapNotNull null
                    val f = o.str("file")?.takeIf { SAFE_FILE.matches(it) } ?: return@mapNotNull null
                    OfflineSub(o.str("label") ?: "", o.str("language") ?: "und", f)
                },
            )
        }

        /** ids become folder / file names: letters, digits, - and _ only */
        val SAFE_ID = Regex("^[A-Za-z0-9_-]{1,80}$")
        val SAFE_FILE = Regex("^[A-Za-z0-9_-]{1,40}\\.vtt$")
    }
}

object Offline {
    fun parseList(text: String?): List<OfflineCopy> = try {
        Json.parse(text ?: "[]").list().mapNotNull { OfflineCopy.fromJson(it.obj()) }
    } catch (_: IllegalArgumentException) {
        emptyList()
    }

    fun stringify(list: List<OfflineCopy>): String = Json.stringify(list.map { it.toJson() })

    /** split into the copies that stay and the ones whose time is up (their bytes are deleted) */
    fun sweep(list: List<OfflineCopy>, now: Long): Pair<List<OfflineCopy>, List<OfflineCopy>> = list.partition { !it.expired(now) }

    /** the web app's view of a copy changed (renewed online, played on another screen): take its end time, keep the earlier first play */
    fun merge(local: OfflineCopy, update: OfflineCopy): OfflineCopy = local.copy(
        expiresAt = if (local.firstPlayedAt != null && update.firstPlayedAt == null) minOf(local.expiresAt, update.expiresAt) else update.expiresAt,
        firstPlayedAt = listOfNotNull(local.firstPlayedAt, update.firstPlayedAt).minOrNull(),
        afterPlayHours = update.afterPlayHours,
        positionSec = if (update.positionSec > 0) update.positionSec else local.positionSec,
    )

    /** a download needs this much room on top of its estimate, so the TV keeps working (Fire TV sticks have about 5 GB free) */
    fun reserveBytes(totalBytes: Long): Long = maxOf(500_000_000L, totalBytes / 20)

    /** can `needBytes` be saved with `freeBytes` free on a disk of `totalBytes`? */
    fun fits(needBytes: Long, freeBytes: Long, totalBytes: Long): Boolean = needBytes <= freeBytes - reserveBytes(totalBytes)
}

/** the play spec (PlaySpec JSON) the native player gets for a saved copy */
fun OfflineCopy.playSpecJson(): String = Json.stringify(
    mapOf(
        "v" to 1.0, "url" to url, "protocol" to (if (url.contains(".m3u8")) "hls" else "direct"), "titleId" to titleId,
        "playSessionId" to "offline-$id", "startSec" to startSec(), "durationSec" to durationSec, "title" to title, "subtitle" to subtitle,
        "quality" to "", "audioTracks" to emptyList<Any?>(), "subtitleTracks" to emptyList<Any?>(), "subtitleIndex" to -1.0, "offline" to id,
    ),
)
