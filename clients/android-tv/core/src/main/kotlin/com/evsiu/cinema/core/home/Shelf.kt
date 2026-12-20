package com.evsiu.cinema.core.home

import com.evsiu.cinema.core.Json

/**
 * The home screen's big picture band (the full-bleed artwork behind the app row) for evsiu Media: what to show, read from the
 * app's own Home page (GET /api/home, the signed-in profile's). Continue watching first (films and shows only, the row the web app
 * shows), then the Home hero. Only titles with real backdrop art; at most [MAX] items. Relative art URLs are made absolute against
 * the server; art from anywhere else is dropped (the launcher only ever loads pictures from its own server).
 */
data class ShelfItem(
    val id: String,
    val kind: String,
    val title: String,
    val year: Int?,
    val runtimeMin: Int?,
    val backdrop: String,
    val logo: String?,
    val badges: List<String>,
    val progress: Double?,
    /** "Continue watching" / "Featured" */
    val caption: String,
    /** "S2 · E3 · The Grey Line" for an episode */
    val episodeLine: String?,
)

object Shelf {
    const val MAX = 8
    private val ROW_IDS = listOf("continue", "upnext")
    private val ID = Regex("[A-Za-z0-9_-]{1,64}")

    fun parse(json: String, server: String): List<ShelfItem> {
        val root = try { Json.parse(json) } catch (_: Exception) { return emptyList() } as? Map<*, *> ?: return emptyList()
        val out = ArrayList<ShelfItem>()
        val seen = HashSet<String>()
        val rows = root["rows"] as? List<*> ?: emptyList<Any?>()
        val cont = rows.mapNotNull { it as? Map<*, *> }.firstOrNull { (it["id"] as? String) in ROW_IDS }
        for (it in (cont?.get("items") as? List<*>).orEmpty()) {
            val item = it as? Map<*, *> ?: continue
            val t = item["title"] as? Map<*, *> ?: continue
            add(out, seen, t, item["episode"] as? Map<*, *>, "Continue watching", server)
        }
        for (t in (root["hero"] as? List<*>).orEmpty()) add(out, seen, t as? Map<*, *> ?: continue, null, "Featured", server)
        return out.take(MAX)
    }

    private fun add(out: MutableList<ShelfItem>, seen: MutableSet<String>, t: Map<*, *>, ep: Map<*, *>?, caption: String, server: String) {
        if (out.size >= MAX) return
        val id = t["id"] as? String ?: return
        if (!ID.matches(id) || !seen.add(id)) return
        val kind = t["kind"] as? String ?: return
        if (kind != "movie" && kind != "show") return // films and shows only (Edison, 12 Dec): no sports / live here
        val backdrop = art(t["backdrop"], server) ?: return
        val user = t["user"] as? Map<*, *>
        val progress = (user?.get("progress") as? Number)?.toDouble()?.takeIf { it > 0.0 && it < 1.0 }
        out += ShelfItem(
            id = id,
            kind = kind,
            title = (t["title"] as? String)?.trim().orEmpty().ifEmpty { return },
            year = (t["year"] as? Number)?.toInt()?.takeIf { it > 1800 },
            runtimeMin = (t["runtimeMin"] as? Number)?.toInt()?.takeIf { it > 0 },
            backdrop = backdrop,
            logo = art(t["logo"], server),
            badges = Badges.order((t["badges"] as? List<*>).orEmpty().filterIsInstance<String>()),
            progress = if (caption == "Continue watching") progress else null,
            caption = caption,
            episodeLine = ep?.let { episodeLine(it) },
        )
    }

    private fun episodeLine(ep: Map<*, *>): String? {
        val s = (ep["season"] as? Number)?.toInt() ?: return null
        val e = (ep["number"] as? Number)?.toInt() ?: (ep["episode"] as? Number)?.toInt() ?: return null
        val name = (ep["title"] as? String ?: ep["name"] as? String)?.trim()?.takeIf { it.isNotEmpty() }
        return "S$s · E$e" + (name?.let { " · $it" } ?: "")
    }

    /** an ImageRef of kind "url" on our own server, made absolute; anything else (drawn placeholders, other hosts) = null */
    fun art(ref: Any?, server: String): String? {
        val m = ref as? Map<*, *> ?: return null
        if (m["kind"] != "url") return null
        val url = (m["url"] as? String)?.trim() ?: return null
        val base = server.trimEnd('/')
        return when {
            url.startsWith("/") && !url.startsWith("//") -> base + url
            url.startsWith("$base/") -> url
            else -> null
        }
    }

    /** the remaining-time line of a part-watched film: "1 h 12 min left" (no estimates of anything else) */
    fun left(runtimeMin: Int?, progress: Double?): String? {
        if (runtimeMin == null || progress == null) return null
        val min = Math.round(runtimeMin * (1.0 - progress)).toInt()
        if (min < 1) return null
        val h = min / 60
        val m = min % 60
        return when {
            h == 0 -> "$m min left"
            m == 0 -> "$h h left"
            else -> "$h h $m min left"
        }
    }
}

/** quality labels in the order the title page shows them: picture first, then sound, then access */
object Badges {
    private val ORDER = listOf("4K", "Dolby Vision", "HDR10+", "HDR10", "HDR", "HLG", "Atmos", "DTS:X", "DTS-HD MA", "TrueHD", "5.1", "CC", "SDH", "AD")
    fun order(list: List<String>): List<String> {
        val clean = list.map { it.trim() }.filter { it.isNotEmpty() && it.length <= 16 }.distinct()
        return clean.sortedBy { b -> ORDER.indexOf(b).let { if (it < 0) ORDER.size else it } }.take(5)
    }
}
