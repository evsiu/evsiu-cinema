package com.evsiu.cinema.core

import java.net.URLDecoder

/**
 * Voice and deep-link entry points into the app: what an incoming Intent asks for, as a path inside the web app (never a URL
 * to another site). The activity loads `<server><path>`; the web app's `/voice` route resolves the words on the server for the
 * signed-in profile (spoken-title ranker: shared/voice-match.ts) and opens the player or Search.
 *
 * Accepted (everything else is ignored, so a stray intent cannot steer the WebView anywhere):
 *   evsiu://play?q=severance season 2 episode 3     the words as spoken
 *   evsiu://play?title=Dune&type=movie&year=2021    parts: title, type = movie|show, year, season, episode
 *   evsiu://resume , evsiu://next                   Continue Watching / its next episode
 *   evsiu://search?q=dune                           Search with the words typed in
 *   evsiu://title/<movie|show>/<id>                 a title page, evsiu://play/<id> the player (ids are the app's own: tmdb-…, jf-…)
 *   evsiu://profiles?pick=<profile id>&next=<one of the links above, as a path>   Who's watching, picking that profile and going on
 *                                                   (evsiu Home's own picker on wake, github.com/evsiu/evsiu-home)
 *   android.intent.action.SEARCH / android.media.action.MEDIA_PLAY_FROM_SEARCH with the query extra (Android TV / Google TV
 *   voice search; Fire OS does not send these to a sideloaded app, see docs/alexa.md)
 */
object VoiceLink {
    const val ACTION_SEARCH = "android.intent.action.SEARCH"
    const val ACTION_PLAY_FROM_SEARCH = "android.media.action.MEDIA_PLAY_FROM_SEARCH"
    const val ACTION_VIEW = "android.intent.action.VIEW"
    const val SCHEME = "evsiu"
    private const val MAX_WORDS = 160
    private val ID = Regex("[A-Za-z0-9_-]{1,64}")

    /** a path inside the web app (starts with "/"), or null when the intent is not ours to handle */
    fun path(action: String?, data: String?, query: String?): String? {
        when (action) {
            ACTION_SEARCH, ACTION_PLAY_FROM_SEARCH -> {
                val words = clean(query) ?: return null
                return "/voice?q=" + encode(words)
            }
            ACTION_VIEW -> return fromUri(data)
            else -> return null
        }
    }

    private fun fromUri(data: String?): String? {
        if (data == null || data.length > 600 || !data.startsWith("$SCHEME://", ignoreCase = true)) return null
        val rest = data.substring(SCHEME.length + 3)
        val qStart = rest.indexOf('?')
        val hash = rest.indexOf('#')
        val pathPart = (if (qStart >= 0) rest.substring(0, qStart) else if (hash >= 0) rest.substring(0, hash) else rest).trim('/')
        val params = HashMap<String, String>()
        if (qStart >= 0) {
            val q = rest.substring(qStart + 1).let { if (hash > qStart) it.substring(0, hash - qStart - 1) else it }
            for (pair in q.split('&')) {
                if (pair.isEmpty()) continue
                val i = pair.indexOf('=')
                val k = decode(if (i >= 0) pair.substring(0, i) else pair) ?: continue
                val v = decode(if (i >= 0) pair.substring(i + 1) else "") ?: continue
                params[k.lowercase()] = v
            }
        }
        val seg = pathPart.split('/')
        return when (seg[0].lowercase()) {
            "play" -> when {
                seg.size == 2 && ID.matches(seg[1]) -> "/play/" + seg[1]
                seg.size == 1 -> phrase(params)?.let { "/voice?q=" + encode(it) }
                else -> null
            }
            "resume" -> if (seg.size == 1) "/voice?q=" + encode("resume") else null
            "next" -> if (seg.size == 1) "/voice?q=" + encode("next episode") else null
            "search" -> if (seg.size == 1) clean(params["q"] ?: params["query"])?.let { "/search?q=" + encode(it) } else null
            "title" -> if (seg.size == 3 && (seg[1] == "movie" || seg[1] == "show") && ID.matches(seg[2])) "/title/" + seg[1] + "/" + seg[2] else null
            "profiles" -> if (seg.size == 1) profiles(params) else null
            else -> null
        }
    }

    private val NEXT = Regex("^/(play/[A-Za-z0-9_-]{1,64}|title/(movie|show)/[A-Za-z0-9_-]{1,64})?$")

    /** Who's watching; with a pick, that profile is signed in and the app goes on to `next` (only a title page, the player, or Home) */
    private fun profiles(p: Map<String, String>): String {
        val pick = p["pick"]?.takeIf { ID.matches(it) } ?: return "/profiles"
        val next = p["next"]?.takeIf { NEXT.matches(it) } ?: "/"
        return "/profiles?pick=" + encode(pick) + "&next=" + encode(next)
    }

    /** the words the server's parser understands, from the parts of a deep link */
    fun phrase(p: Map<String, String>): String? {
        p["q"]?.let { return clean(it) }
        p["query"]?.let { return clean(it) }
        val title = clean(p["title"]) ?: return null
        val sb = StringBuilder()
        when (p["type"]?.lowercase()) {
            "movie", "film" -> sb.append("the movie ")
            "show", "series", "tv" -> sb.append("the show ")
        }
        sb.append(title)
        p["year"]?.takeIf { Regex("(19|20)\\d\\d").matches(it) }?.let { sb.append(" from ").append(it) }
        p["season"]?.takeIf { Regex("\\d{1,3}").matches(it) }?.let { sb.append(" season ").append(it) }
        p["episode"]?.takeIf { Regex("\\d{1,3}").matches(it) }?.let { sb.append(" episode ").append(it) }
        return sb.toString()
    }

    /** trimmed, control characters out, at most [MAX_WORDS] characters; null when nothing is left */
    fun clean(s: String?): String? {
        if (s == null) return null
        val t = s.filter { it >= ' ' && it != '\u007f' }.trim().replace(Regex("\\s+"), " ")
        if (t.isEmpty()) return null
        return if (t.length > MAX_WORDS) t.substring(0, MAX_WORDS).trim() else t
    }

    private fun decode(s: String): String? = try {
        URLDecoder.decode(s, "UTF-8")
    } catch (_: IllegalArgumentException) {
        null
    }

    /** percent-encoding of everything outside the unreserved set (UTF-8 bytes) */
    fun encode(s: String): String {
        val sb = StringBuilder()
        for (b in s.toByteArray(Charsets.UTF_8)) {
            val c = b.toInt() and 0xff
            val unreserved = (c in 'a'.code..'z'.code) || (c in 'A'.code..'Z'.code) || (c in '0'.code..'9'.code) || c == '-'.code || c == '_'.code || c == '.'.code || c == '~'.code
            if (unreserved) sb.append(c.toChar()) else sb.append('%').append("0123456789ABCDEF"[c shr 4]).append("0123456789ABCDEF"[c and 15])
        }
        return sb.toString()
    }

    /** marks a path another app opened: Back with nothing behind it returns to that app (web/src/native/bridge.ts leaveLinkedVisit) */
    fun linked(path: String): String = path + (if (path.contains('?')) "&" else "?") + LINK_MARK

    fun isLinked(url: String?): Boolean = url != null && url.substringAfter('?', "").substringBefore('#').split('&').contains(LINK_MARK)

    private const val LINK_MARK = "link=1"

    /** `<base>/voice?q=…`, adding the `layout=tv` flag the shell always loads the web app with */
    fun withTvLayout(path: String): String = path + (if (path.contains('?')) "&" else "?") + "layout=tv"
}

/**
 * What the media session tells the system it can do (Alexa on Fire TV, media keys, the TV's now-playing card). The numbers are
 * android.media.session.PlaybackState.ACTION_* (public SDK constants). Fire OS voice uses PLAY_PAUSE (or PLAY and PAUSE),
 * SEEK_TO, SKIP_TO_NEXT and SKIP_TO_PREVIOUS; "fast forward / rewind 30 seconds" arrive as SEEK_TO with the position worked out
 * from the playback state, so the position and clock we report must be accurate.
 */
object SessionActions {
    const val STOP = 1L
    const val PAUSE = 2L
    const val PLAY = 4L
    const val REWIND = 8L
    const val SKIP_TO_PREVIOUS = 16L
    const val SKIP_TO_NEXT = 32L
    const val FAST_FORWARD = 64L
    const val SEEK_TO = 256L
    const val PLAY_PAUSE = 512L

    /** [adRunning]: an ad is up (no seeking, skipping or pausing it); [hasNext]: a next episode or a channel to zap to */
    fun mask(adRunning: Boolean, hasNext: Boolean, live: Boolean, liveWindowKnown: Boolean): Long {
        if (adRunning) return STOP
        var a = PLAY or PAUSE or PLAY_PAUSE or STOP or SKIP_TO_PREVIOUS
        // live: seeking works only inside the DVR window the relay serves
        if (!live || liveWindowKnown) a = a or SEEK_TO or FAST_FORWARD or REWIND
        if (hasNext) a = a or SKIP_TO_NEXT
        return a
    }

    /** a seek position from a voice command or the system: never negative, never at/after the end (that would end the title at once) */
    fun clampSeek(posMs: Long, durationMs: Long, live: Boolean): Long {
        val p = if (posMs < 0L) 0L else posMs
        if (live || durationMs <= 0L) return p
        val last = durationMs - 1000L
        return if (last <= 0L) 0L else if (p > last) last else p
    }
}
