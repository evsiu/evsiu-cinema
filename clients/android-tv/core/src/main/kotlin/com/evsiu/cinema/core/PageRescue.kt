package com.evsiu.cinema.core

import java.net.URI

/** The TV app's look at its own page after a load or a return from the player: is it alive, and where to open it again when it is not. */
object PageRescue {
    const val FINE = "fine"
    const val UNKNOWN = "unknown"
    const val EMPTY = "empty page"
    const val SILENT = "no answer"

    /**
     * What the page's answer means: "1" it has drawn, "0" it is empty, null it never answered. Anything else is a check that could not
     * run in a page that is alive. That was read as "empty" once, and the Zidoo reloaded a working page after every film (22 Dec 2026).
     */
    fun verdict(answer: String?): String = when (answer) {
        null -> SILENT
        "1" -> FINE
        "0" -> EMPTY
        else -> UNKNOWN
    }

    /** the path to open again: the page that was open; null (Home) for a play page, which would start the film again, or another site */
    fun path(base: String, url: String?): String? {
        if (url == null || !ServerCheck.sameOrigin(base, url)) return null
        val u = try { URI(url) } catch (_: java.net.URISyntaxException) { return null }
        val path = u.rawPath?.takeIf { it.startsWith("/") } ?: return null
        if (path == "/play" || path.startsWith("/play/")) return null
        val query = u.rawQuery.orEmpty().split('&').filter { it.isNotEmpty() && it != "layout=tv" }.joinToString("&")
        return if (query.isEmpty()) path else "$path?$query"
    }
}
