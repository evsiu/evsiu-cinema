package com.evsiu.cinema.core

/**
 * Offline downloads on the TV app (Fire TV, Zidoo, Shield): the list of copies saved on this device and their expiry rules.
 * The same rules as the web app's shared/downloads.ts: a copy ends `expiresAt` (its save window, renewed by the web app while
 * online) or `afterPlayHours` after the first Play, whichever comes first; a revoked copy ends at once. The bytes themselves
 * live in the app's Media3 download cache (app/OfflineDownloads.kt); this is only the bookkeeping, kept as one JSON file.
 */
data class OfflineSub(val label: String, val language: String, val file: String, /** the track's number in the session it was saved from */ val index: Int? = null)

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
    /** when `positionSec` was saved (ms): the newer of two spots wins */
    val positionAt: Long = 0L,
    /** its bytes are filed under the copy and the piece (Offline.pieceKey), not under the stream's address: a fresh stream carries on */
    val keyed: Boolean = false,
    /** a copy that is the file itself: the file's own tracks, to find each one in it, and the sound it was asked for in */
    val audioTracks: List<TrackSpec> = emptyList(),
    val subtitleTracks: List<TrackSpec> = emptyList(),
    val audioIndex: Int? = null,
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
        "firstPlayedAt" to firstPlayedAt?.toDouble(), "positionSec" to positionSec, "positionAt" to positionAt.toDouble(), "keyed" to keyed,
        "subs" to subs.map { mapOf("label" to it.label, "language" to it.language, "file" to it.file, "index" to it.index?.toDouble()) },
        "audioTracks" to audioTracks.map(::trackJson), "subtitleTracks" to subtitleTracks.map(::trackJson), "audioIndex" to audioIndex?.toDouble(),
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
                    OfflineSub(o.str("label") ?: "", o.str("language") ?: "und", f, o.num("index")?.toInt())
                },
                positionAt = m.num("positionAt")?.toLong() ?: 0L,
                keyed = m.bool("keyed") ?: false,
                audioTracks = tracks(m["audioTracks"]),
                subtitleTracks = tracks(m["subtitleTracks"]),
                audioIndex = m.num("audioIndex")?.toInt(),
            )
        }

        private fun tracks(v: Any?): List<TrackSpec> = v.list().mapNotNull { t ->
            val o = t.obj() ?: return@mapNotNull null
            TrackSpec(
                index = o.num("index")?.toInt() ?: return@mapNotNull null,
                label = o.str("label") ?: "", language = o.str("language") ?: "und", codec = o.str("codec"),
                isDefault = o.bool("isDefault") ?: false, url = null, format = o.str("format"), dup = o.bool("dup") ?: false,
            )
        }

        internal fun trackJson(t: TrackSpec): Map<String, Any?> = mapOf(
            "index" to t.index.toDouble(), "label" to t.label, "language" to t.language, "codec" to t.codec, "isDefault" to t.isDefault,
            "format" to t.format, "dup" to t.dup,
        )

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
        // two spots with a time: the newer one (watched on this TV with no server since). An update without one (an older web app) as before
        positionSec = if (if (update.positionAt > 0) update.positionAt > local.positionAt else update.positionSec > 0) update.positionSec else local.positionSec,
        positionAt = maxOf(update.positionAt, local.positionAt),
    )

    /**
     * Where a keyed copy's bytes are filed. A fresh stream of the same copy has another token and other parameters but the same pieces under
     * the same paths (/api/stream/<token>/videos/<id>/hls1/main/12.mp4?...), so what is already here is found again. Playlists name their own
     * stream's token inside, so each stream keeps its own.
     */
    fun pieceKey(id: String, url: String): String {
        val path = url.substringBefore('?').substringBefore('#')
        if (path.endsWith(".m3u8", ignoreCase = true)) return "${prefix(id)}$url"
        val m = STREAM.find(path) ?: return "${prefix(id)}$url"
        return prefix(id) + path.substring(m.range.last + 1).lowercase()
    }

    fun prefix(id: String): String = "dl/$id/"

    private val STREAM = Regex("^https?://[^/]+/(?:.*/)?api/stream/[^/]+/")

    /** cached bytes that belong to no copy in the list (an unkeyed copy's are filed by address, so those only go when there is none left) */
    fun orphanKeys(keys: Collection<String>, copies: List<OfflineCopy>): List<String> {
        val own = copies.filter { it.keyed }.map { it.id }.toSet()
        val anyPlain = copies.any { !it.keyed }
        return keys.filter { k -> if (k.startsWith("dl/")) k.removePrefix("dl/").substringBefore('/') !in own else !anyPlain }
    }

    /** a download needs this much room on top of its estimate, so the TV keeps working (Fire TV sticks have about 5 GB free) */
    fun reserveBytes(totalBytes: Long): Long = maxOf(500_000_000L, totalBytes / 20)

    /** can `needBytes` be saved with `freeBytes` free on a disk of `totalBytes`? */
    fun fits(needBytes: Long, freeBytes: Long, totalBytes: Long): Boolean = needBytes <= freeBytes - reserveBytes(totalBytes)
}

/**
 * The play spec (PlaySpec JSON) the native player gets for a saved copy. Subtitle tracks need an address to count as files beside the video;
 * the player never asks for it (it reads the saved files, PlayerActivity.offlineMediaItem).
 */
fun OfflineCopy.playSpecJson(): String {
    val saved = subs.mapIndexed { i, s -> TrackSpec(s.index ?: i, s.label, s.language, null, false, null, "vtt") }
    val text = subtitleTracks.ifEmpty { saved }
    return Json.stringify(
        mapOf(
            "v" to 1.0, "url" to url, "protocol" to (if (url.contains(".m3u8")) "hls" else "direct"), "titleId" to titleId,
            "playSessionId" to "offline-$id", "startSec" to startSec(), "durationSec" to durationSec, "title" to title, "subtitle" to subtitle,
            "quality" to "", "audioTracks" to audioTracks.map(OfflineCopy::trackJson),
            "subtitleTracks" to text.map { OfflineCopy.trackJson(it) + ("url" to "http://saved.invalid/${it.index}.vtt") },
            "audioIndex" to audioIndex?.toDouble(), "subtitleIndex" to -1.0, "offline" to id,
        ),
    )
}
