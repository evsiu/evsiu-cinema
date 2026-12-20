package com.evsiu.cinema.core.home

/**
 * Which apps sit on the glass app row (the first five), and the order of everything below it. The person's own order wins once
 * they have moved anything; until then a sensible first row for this setup: evsiu Media, YouTube, Qobuz / Zidoo Music, Settings.
 * Packages are plain strings so this stays testable without Android.
 */
data class AppEntry(val pkg: String, val label: String)

object Dock {
    const val SIZE = 5

    /** first-row preference before the person arranges anything (first match of each group wins) */
    val DEFAULT_FIRST: List<List<String>> = listOf(
        listOf("com.evsiu.cinema.tv", "com.evsiu.cinema.tv.debug"),
        listOf("com.google.android.youtube.tv", "com.google.android.youtube.tvunplugged", "com.google.android.youtube"),
        listOf("com.qobuz.music", "com.qobuz.androidtv", "com.zidoo.music"),
        listOf("com.zidoo.music", "com.zidoo.zidoomusic"),
        listOf("com.android.tv.settings", "com.android.settings"),
    )

    /** packages never shown (the launcher itself is evsiu Media's own Home screen, so it isn't listed twice) */
    private val HIDDEN = setOf("com.android.vending.leanback.ime", "com.google.android.tvlauncher", "com.google.android.apps.tv.launcherx")

    /**
     * The whole grid, row by row (the first [SIZE] entries are the glass row). [saved] is the person's own order (package names);
     * apps they haven't placed yet follow in label order; uninstalled ones drop out.
     */
    fun arrange(installed: List<AppEntry>, saved: List<String>): List<AppEntry> {
        val byPkg = LinkedHashMap<String, AppEntry>()
        for (a in installed) if (a.pkg !in HIDDEN && a.label.isNotBlank()) byPkg.putIfAbsent(a.pkg, a)
        val out = ArrayList<AppEntry>()
        val placed = HashSet<String>()
        if (saved.isNotEmpty()) {
            for (p in saved) byPkg[p]?.let { if (placed.add(p)) out += it }
        } else {
            for (group in DEFAULT_FIRST) {
                val hit = group.firstOrNull { it in byPkg && it !in placed } ?: continue
                placed += hit
                out += byPkg.getValue(hit)
            }
        }
        out += byPkg.values.filter { it.pkg !in placed }.sortedBy { it.label.lowercase() }
        return out
    }

    /** move the app at [from] to [to] (edit mode); returns the new package order to save */
    fun move(order: List<AppEntry>, from: Int, to: Int): List<String> {
        if (from !in order.indices) return order.map { it.pkg }
        val list = order.toMutableList()
        val a = list.removeAt(from)
        list.add(to.coerceIn(0, list.size), a)
        return list.map { it.pkg }
    }
}
