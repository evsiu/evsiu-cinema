package com.evsiu.cinema.core

/**
 * How the player's subtitle list is laid out: one plain row per language, the other versions of it (SDH, Forced, Blu-ray pictures) behind
 * "Other versions". The same rules as the web player's list (shared/subtitle-list.ts).
 */
object SubtitleMenu {
    private val FORMAT = Regex(
        "\\s*[·,|–-]?\\s*\\(?\\b(?:blu-?ray|dvd)?\\s*\\(?(?:hdmv\\s+)?(?:pgs(?:sub)?|ass|ssa|srt|subrip|vob-?sub|webvtt|vtt)\\b\\)*",
        RegexOption.IGNORE_CASE,
    )
    private val PARTIAL = Regex("\\b(forced|signs?|songs?|commentary|sdh|cc)\\b", RegexOption.IGNORE_CASE)

    data class Lists(val main: List<TrackSpec>, val others: List<TrackSpec>)

    /** a track's name without the file format: it says nothing to a viewer */
    fun name(t: TrackSpec): String = t.label.replace(FORMAT, "").trim().ifEmpty { t.label.ifEmpty { t.language } }

    private const val MADE = " · Translated"

    /** the language a translated track (shared/subs/translated.ts) was made into; null for the copy's own tracks */
    fun madeInto(t: TrackSpec): String? = if (t.label.endsWith(MADE)) t.label.removeSuffix(MADE) else null

    /** `rows`: what this stream can show. A web build that sends no `group` gets the one flat list, as before */
    fun split(rows: List<TrackSpec>): Lists {
        fun rank(t: TrackSpec) = (if (PARTIAL.containsMatchIn(t.label)) 2 else 0) + (if (t.format == "burn-in") 1 else 0)
        val best = HashMap<String, TrackSpec>()
        for (t in rows) {
            val key = t.group ?: continue
            val b = best[key]
            if (b == null || rank(t) < rank(b)) best[key] = t
        }
        val (main, others) = rows.partition { it.group == null || best[it.group] === it }
        return Lists(main, others)
    }
}

/** What the end of a film, or of a show's last episode, offers (the web player's end card) */
data class EndCardSpec(val film: Boolean)

/** "More like this" for the end card; the web app looks it up while the title plays */
data class MoreSpec(val kind: String, val id: String, val title: String) {
    companion object {
        /** null: another kind of update (core/Live.kt LiveUpdate) or one this app does not know */
        fun parse(json: String): MoreSpec? {
            val o = try {
                Json.parse(json).obj()
            } catch (_: IllegalArgumentException) {
                null
            } ?: return null
            if (o.str("type") != "more") return null
            return MoreSpec(o.str("kind") ?: return null, o.str("id") ?: return null, o.str("title") ?: return null)
        }
    }
}
