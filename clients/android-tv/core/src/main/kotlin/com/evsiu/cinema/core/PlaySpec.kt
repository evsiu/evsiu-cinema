package com.evsiu.cinema.core

/**
 * What the web app hands the native player (`window.evsiuNative.play(json)`), built by web/src/native/bridge.ts from
 * the BFF's PlaybackSession (shared/types.ts). URLs are already absolute (the BFF's opaque /api/stream/<token>/… links;
 * no session id or Jellyfin token is in them, so ExoPlayer needs no headers).
 */
data class TrackSpec(
    val index: Int,
    val label: String,
    val language: String,
    val codec: String?,
    val isDefault: Boolean,
    val url: String?,
    /** vtt | ass | pgs | burn-in (web semantics) */
    val format: String?,
    /** another track of the same language and kind is the one to offer: kept for index mapping, left out of the menu */
    val dup: Boolean = false,
    /** text subtitles in windows around the playhead (core/CueWindows.kt), absolute; null = only the whole track */
    val cues: String? = null,
    /** tracks of the same language and dialect share it (core/SubtitleMenu.kt); null = an older web build */
    val group: String? = null,
)

data class SegmentSpec(val type: String, val startSec: Double, val endSec: Double)

data class NextSpec(val titleId: String, val episodeId: String, val label: String)

data class ChapterSpec(val name: String, val startSec: Double)

/**
 * The web app's per-profile choices the native player must honour (all optional: an older web build sends none and the
 * defaults reproduce the behaviour before they existed).
 */
data class PlayPrefs(
    /** arrived by Next episode / autoplay (`flow=1`): carries on by itself, no up-next question for the previous one */
    val flow: Boolean = false,
    /** Settings → Autoplay next episode */
    val autoplayNext: Boolean = true,
    /** the web's autoplay streak reached "Still watching?" (Settings → stillWatchingAfter): ask instead of advancing */
    val stillWatching: Boolean = false,
    /** small | medium | large (Settings → subtitle size) */
    val subtitleSize: String? = null,
    /** plain | shadow | box (Settings → subtitle style) */
    val subtitleStyle: String? = null,
    /** the profile's audio language ("en") or "orig" = the file's own audio */
    val audioLang: String? = null,
    /** needed | always | off: when subtitles show by themselves. Sent by a web build that also saves the subtitle choices made here; null = it does not */
    val subtitleMode: String? = null,
)

data class LiveProgramSpec(val title: String, val startMs: Long, val endMs: Long, val id: String? = null, val timerId: String? = null)

data class LiveChannelSpec(val id: String, val number: String, val name: String)

/**
 * A live channel session (web: `PlaybackSession.live`, only sent when this app advertises `live:1`). `channels` is the
 * zapping lineup in guide order; empty = no channel keys (the web player's channel bar keeps working there).
 */
data class LiveSpec(
    val channelId: String,
    val number: String,
    val name: String,
    val now: LiveProgramSpec?,
    val next: LiveProgramSpec?,
    val channels: List<LiveChannelSpec>,
    /** the channel's best rendition started slowly last time: start on the lowest and step up */
    val safeStart: Boolean,
    /** the channel's logo as a same-origin image URL (the web's /api/img), null = show the name */
    val logoUrl: String? = null,
    /** a recording of the current programme exists: Start over plays it from the beginning (web route /play/<id>?restart=1) */
    val startOverId: String? = null,
    /** the web app can serve guide refreshes, Record and the recording Start over (it advertised support); false = those stay hidden */
    val ctl: Boolean = false,
    /** the channel is one of the profile's favourites (ctl): the bar's round star shows filled and toggles it */
    val favorite: Boolean = false,
    /** a game is linked or the programme is flagged sports (`isSportsLive`): the ads get broadcast-style parts (corner icon, lower-third, banner) */
    val sports: Boolean = false,
) {
    companion object {
        fun program(o: Map<String, Any?>?): LiveProgramSpec? {
            o ?: return null
            val a = o.num("startMs") ?: return null
            val b = o.num("endMs") ?: return null
            return LiveProgramSpec(o.str("title") ?: "", a.toLong(), b.toLong(), o.str("id"), o.str("timerId"))
        }

        private fun label(o: Map<String, Any?>, k: String): String = o.str(k) ?: o.num(k)?.let { if (it == Math.floor(it)) it.toLong().toString() else it.toString() } ?: ""

        fun parse(o: Map<String, Any?>?): LiveSpec? {
            o ?: return null
            val id = o.str("channelId") ?: return null
            return LiveSpec(
                channelId = id,
                number = label(o, "number"),
                name = o.str("name") ?: "",
                now = program(o["now"].obj()),
                next = program(o["next"].obj()),
                channels = o["channels"].list().mapNotNull { c ->
                    val m = c.obj() ?: return@mapNotNull null
                    val cid = m.str("id") ?: return@mapNotNull null
                    LiveChannelSpec(cid, label(m, "number"), m.str("name") ?: "")
                },
                safeStart = o.bool("safeStart") ?: false,
                logoUrl = o.str("logoUrl"),
                startOverId = o.str("startOverId"),
                ctl = o.bool("ctl") ?: false,
                favorite = o.bool("favorite") ?: false,
                sports = o.bool("sports") ?: false,
            )
        }
    }
}

data class PlaySpec(
    val version: Int,
    val url: String,
    val protocol: String,
    val itemId: String,
    val titleId: String,
    val playSessionId: String,
    val mediaSourceId: String,
    val startSec: Double,
    val durationSec: Double,
    val title: String,
    val subtitle: String?,
    val quality: String,
    val qualityLine: String?,
    val qualityWhy: List<String>,
    val audioTracks: List<TrackSpec>,
    val subtitleTracks: List<TrackSpec>,
    val audioIndex: Int?,
    val subtitleIndex: Int,
    val segments: List<SegmentSpec>,
    val next: NextSpec?,
    /** ask "Resume / Start over" before playing (the web player's resume prompt) */
    val resumePrompt: Boolean,
    /** passthrough audio expected (the BFF's audioOut.passthrough) */
    val passthroughExpected: Boolean,
    /** the episode before this one (Previous episode) */
    val prev: NextSpec? = null,
    /** trickplay thumbnails for the scrub bar (Jellyfin sprite sheets behind the BFF's stream proxy) */
    val trickplay: TrickplaySpec? = null,
    val chapters: List<ChapterSpec> = emptyList(),
    /** the film's frames per second as the server read it from the file; 0 = unknown */
    val frameRate: Double = 0.0,
    val prefs: PlayPrefs = PlayPrefs(),
    /** a live channel (timeshift window instead of a duration, channel up/down, no resume/up-next) */
    val live: LiveSpec? = null,
    /** the owner's own ads: the covers of a live channel's own breaks, or a film's pre-roll / mid-rolls; only sent to apps that advertise `ads:1` */
    val ads: AdsSpec? = null,
    /** a watch party is on ("party:1"): report the viewer's play/pause/seek, apply the party's, show its chat (core/Party.kt) */
    val party: Boolean = false,
    /** a saved copy played with no network (OfflineDownloads): its id; the player reads only the download cache and keeps the resume spot itself */
    val offlineId: String? = null,
    /** a test or measurement play: nothing it does is a place to come back to (SpotKeeper keeps none) */
    val untracked: Boolean = false,
    /** the end of this title shows a card instead of closing; null = close (an older web build, trailers) */
    val endCard: EndCardSpec? = null,
    /** what this copy lacks in the viewer's language, shown under the name of the audio / subtitle list; null = nothing, or an older web build */
    val audioNote: String? = null,
    val subtitleNote: String? = null,
) {
    val isLive: Boolean get() = live != null
    val isHls: Boolean get() = protocol == "hls" || url.contains(".m3u8")

    companion object {
        fun parse(json: String): PlaySpec {
            val o = Json.parse(json).obj() ?: throw IllegalArgumentException("play spec must be an object")
            val url = o.str("url") ?: throw IllegalArgumentException("url missing")
            if (!url.startsWith("http://") && !url.startsWith("https://")) throw IllegalArgumentException("url must be absolute")
            fun tracks(k: String) = o[k].list().mapNotNull { t ->
                val m = t.obj() ?: return@mapNotNull null
                TrackSpec(
                    index = m.num("index")?.toInt() ?: return@mapNotNull null,
                    label = m.str("label") ?: "",
                    language = m.str("language") ?: "und",
                    codec = m.str("codec"),
                    isDefault = m.bool("isDefault") ?: false,
                    url = m.str("url")?.takeIf { it.startsWith("http://") || it.startsWith("https://") },
                    format = m.str("format"),
                    dup = m.bool("dup") ?: false,
                    // (a picture track's windows are .sup files, for the web player)
                    cues = if (m.str("format") == "pgs") null else CueWindows.absolute(m.str("cues"), url),
                    group = m.str("group"),
                )
            }
            val qp = o["qualityPath"].obj()
            fun episodeRef(k: String): NextSpec? = o[k].obj()?.let { n ->
                val tid = n.str("titleId")
                val eid = n.str("episodeId")
                if (tid != null && eid != null) NextSpec(tid, eid, n.str("label") ?: "") else null
            }
            val next = episodeRef("next")
            val pp = o["prefs"].obj()
            return PlaySpec(
                version = o.num("v")?.toInt() ?: 1,
                url = url,
                protocol = o.str("protocol") ?: "direct",
                itemId = o.str("itemId") ?: "",
                titleId = o.str("titleId") ?: "",
                playSessionId = o.str("playSessionId") ?: "",
                mediaSourceId = o.str("mediaSourceId") ?: "",
                startSec = o.num("startSec") ?: 0.0,
                durationSec = o.num("durationSec") ?: 0.0,
                title = o.str("title") ?: "",
                subtitle = o.str("subtitle"),
                quality = o.str("quality") ?: "",
                qualityLine = qp?.str("line"),
                qualityWhy = qp?.get("why").list().mapNotNull { it as? String },
                audioTracks = tracks("audioTracks"),
                subtitleTracks = tracks("subtitleTracks"),
                audioIndex = o.num("audioIndex")?.toInt(),
                audioNote = o["languageNotes"].obj()?.str("audio"),
                subtitleNote = o["languageNotes"].obj()?.str("subtitles"),
                subtitleIndex = o.num("subtitleIndex")?.toInt() ?: -1,
                segments = o["segments"].list().mapNotNull { s ->
                    val m = s.obj() ?: return@mapNotNull null
                    val a = m.num("startSec") ?: return@mapNotNull null
                    val b = m.num("endSec") ?: return@mapNotNull null
                    if (b > a) SegmentSpec(m.str("type") ?: "Intro", a, b) else null
                },
                next = next,
                resumePrompt = o.bool("resumePrompt") ?: false,
                passthroughExpected = o["audioOut"].obj()?.bool("passthrough") ?: false,
                prev = episodeRef("prev"),
                trickplay = TrickplaySpec.parse(o["trickplay"].obj()),
                chapters = o["chapters"].list().mapNotNull { c ->
                    val m = c.obj() ?: return@mapNotNull null
                    val at = m.num("startSec") ?: return@mapNotNull null
                    ChapterSpec(m.str("name") ?: "", at)
                }.sortedBy { it.startSec },
                frameRate = o.num("frameRate") ?: 0.0,
                live = LiveSpec.parse(o["live"].obj()),
                ads = AdsSpec.parse(o["ads"].obj()),
                party = o.bool("party") ?: false,
                offlineId = o.str("offline")?.takeIf { OfflineCopy.SAFE_ID.matches(it) },
                untracked = o.bool("untracked") ?: false,
                endCard = o["endCard"].obj()?.let { EndCardSpec(it.bool("film") ?: false) },
                prefs = if (pp == null) PlayPrefs() else PlayPrefs(
                    flow = pp.bool("flow") ?: false,
                    autoplayNext = pp.bool("autoplayNext") ?: true,
                    stillWatching = pp.bool("stillWatching") ?: false,
                    subtitleSize = pp.str("subtitleSize"),
                    subtitleStyle = pp.str("subtitleStyle"),
                    subtitleMode = pp.str("subtitleMode"),
                    audioLang = pp.str("audioLang"),
                ),
            )
        }
    }
}

/** Events the native player sends back to the web app (`window.__evsiuNativeEvent(json)`). */
object PlayerEvents {
    const val START = "start"
    const val PROGRESS = "progress"
    const val PAUSE = "pause"
    const val STOP = "stop"
    const val ENDED = "ended"
    const val ERROR = "error"
    const val CLOSED = "closed"

    /** another audio track of the same file was picked (`audioIndex`) */
    const val AUDIO = "audio"

    /** subtitles were picked (`subtitleIndex`, -1 = off): remembered for this title */
    const val SUBTITLE = "subtitle"

    /** a subtitle setting was changed in the player (`key`, `value`): saved in the profile */
    const val SETTING = "setting"

    /** live: the viewer zapped; `channelId` says where. The activity stays open (tuning) until the web app hands over the new session, or `closePlayer()` */
    const val ZAP = "zap"

    /** live (ctl): Start over from the recording of this programme; the web app navigates to it and hands the new session over like a zap */
    const val STARTOVER = "startover"

    /** live (ctl): Record / Stop recording (`programId`, `on`, `timerId`); the answer comes back through `evsiuNative.liveUpdate` */
    const val RECORD = "record"

    /** live (ctl): star / unstar this channel (`channelId`, `on`); the answer comes back through `evsiuNative.liveUpdate` (type "favorite") */
    const val FAVORITE = "favorite"

    /** live (ctl): please send the current guide for this channel (answer: `liveUpdate` type "guide") */
    const val GUIDE = "guide"

    /** `closed` after an `error` that carries this: the web app starts a new session (or plays it itself) instead of going back */
    const val RECOVER_RESESSION = "resession"
    const val RECOVER_WEB = "web"

    /** a new session without direct play (Jellyfin remuxes to HLS), handed back to the native player */
    const val RECOVER_REMUX = "remux"

    fun json(type: String, playSessionId: String, positionSec: Double, extra: Map<String, Any?> = emptyMap()): String {
        val m = LinkedHashMap<String, Any?>()
        m["type"] = type
        m["playSessionId"] = playSessionId
        m["positionSec"] = Math.round(positionSec * 10.0) / 10.0
        m.putAll(extra)
        return Json.stringify(m)
    }
}

/** Progress-reporting cadence (same as the web player: start, every 10 s while playing, pause, stop). */
class ProgressClock(private val everyMs: Long = 10_000) {
    private var last: Long? = null
    fun due(nowMs: Long, playing: Boolean): Boolean {
        if (!playing) return false
        val l = last
        if (l == null || nowMs - l >= everyMs) {
            last = nowMs
            return true
        }
        return false
    }
    fun reset(nowMs: Long) {
        last = nowMs
    }
}

object Segments {
    /** the skippable segment the position is in (skip buttons: "Skip Intro", "Skip Recap", "Next episode" in credits) */
    fun active(segments: List<SegmentSpec>, positionSec: Double): SegmentSpec? =
        // (the web player shows no skip button for Commercial markers either)
        segments.firstOrNull { it.type != "Commercial" && positionSec >= it.startSec && positionSec < it.endSec - 1.0 }

    fun label(s: SegmentSpec, hasNext: Boolean): String = when (s.type) {
        "Intro" -> "Skip Intro"
        "Recap" -> "Skip Recap"
        "Preview" -> "Skip Preview"
        "Commercial" -> "Skip"
        "Outro" -> if (hasNext) "Next Episode" else "Skip Credits"
        else -> "Skip"
    }

    /** a position this close to the end counts as watched (the BFF / ledger treat > 90 % as played) */
    fun finished(positionSec: Double, durationSec: Double): Boolean = durationSec > 0 && positionSec >= durationSec * 0.9
}

/**
 * The audio menu of a playing file, in the order the web app sent the session's tracks (shared/track-order.ts: your language, then
 * English, then the file's order) instead of the file's own order.
 */
object AudioOrder {
    /**
     * @param shown the audio tracks to list, in the player's order: the session's index of each (core/TrackMatch.kt), or null when
     *   that is not known, and its label (a stream's tracks carry the names the server gave them)
     * @return the positions in [shown], sorted for the menu; unchanged when a track can't be matched to the session's list
     */
    fun menu(session: List<TrackSpec>, shown: List<Pair<Int?, String?>>): List<Int> {
        val place = shown.map { (index, label) ->
            if (index != null) session.indexOfFirst { it.index == index }
            else session.indexOf(session.filter { !label.isNullOrEmpty() && it.label == label }.singleOrNull())
        }
        return if (place.any { it < 0 }) shown.indices.toList() else shown.indices.sortedBy { place[it] }
    }
}

/** Subtitle choice: the web index → which ExoPlayer text track (by language + order among same-language tracks). */
object SubtitlePick {
    /**
     * Embedded tracks in a direct-played MKV keep their file order; Jellyfin's subtitle indexes follow the same order.
     * We pick the n-th embedded text track of the wanted language, where n is the wanted track's rank among the
     * session's subtitle tracks with that language and no external URL.
     */
    fun ordinalInLanguage(tracks: List<TrackSpec>, wantedIndex: Int): Pair<String, Int>? {
        val t = tracks.firstOrNull { it.index == wantedIndex } ?: return null
        val same = tracks.filter { it.language == t.language && it.url == null }
        val n = same.indexOfFirst { it.index == wantedIndex }
        return if (n < 0) null else t.language to n
    }

    /**
     * The n-th track of the wanted track's language among ALL the session's subtitle tracks in index order (Jellyfin lists the
     * container's tracks in file order, files next to the video after them). For a track that is not side-loaded (PGS / DVB
     * bitmaps, which the player reads from the container) this is the position among the player's embedded text tracks of that
     * language. Null when the index is unknown.
     */
    fun embeddedOrdinal(tracks: List<TrackSpec>, wantedIndex: Int): Pair<String, Int>? {
        val t = tracks.firstOrNull { it.index == wantedIndex } ?: return null
        val same = tracks.filter { sameLanguage(it.language, t.language) || it.language == t.language }.sortedBy { it.index }
        val n = same.indexOfFirst { it.index == wantedIndex }
        return if (n < 0) null else t.language to n
    }

    /** can the player show this track from an external file? Not one with windows: those show at once (CueWindows). (Media3 text sidecars; bitmaps are only read from the container) */
    fun sideLoaded(t: TrackSpec): Boolean = t.url != null && t.cues == null && (t.format == null || t.format == "vtt" || t.format == "ass")

    /** ISO 639-2/B ↔ 639-1 for matching ExoPlayer's normalised language tags against Jellyfin's 3-letter codes */
    fun sameLanguage(a: String?, b: String?): Boolean {
        val x = norm(a)
        val y = norm(b)
        return x != null && x == y
    }

    private val TWO = mapOf(
        "eng" to "en", "spa" to "es", "fre" to "fr", "fra" to "fr", "ger" to "de", "deu" to "de", "ita" to "it", "jpn" to "ja", "kor" to "ko",
        "chi" to "zh", "zho" to "zh", "por" to "pt", "rus" to "ru", "dut" to "nl", "nld" to "nl", "swe" to "sv", "nor" to "no", "dan" to "da",
        "fin" to "fi", "pol" to "pl", "tur" to "tr", "ara" to "ar", "heb" to "he", "hin" to "hi", "tha" to "th", "vie" to "vi", "ind" to "id",
        "gre" to "el", "ell" to "el", "cze" to "cs", "ces" to "cs", "hun" to "hu", "ukr" to "uk",
    )

    fun norm(l: String?): String? {
        val s = l?.lowercase()?.substringBefore('-')?.substringBefore('_')?.takeIf { it.isNotEmpty() && it != "und" } ?: return null
        return TWO[s] ?: s
    }
}
