package com.evsiu.cinema.core.home

/**
 * Contract copied in github.com/evsiu/evsiu-home (core/.../home/HomeLink.kt): change both together.
 * The small contract between evsiu Media (the streaming app) and evsiu Home (the home screen, its own app): evsiu Media answers
 * through a ContentProvider `call()` at `<media package>.homelink`, and only to apps signed with its own key. The home screen
 * asks for the server and the signed-in session (for Continue watching), the measured device report (Device info), and reads or
 * flips the Dolby Vision switch the player uses.
 */
object HomeLink {
    /** release first, then the debug build */
    val MEDIA_PACKAGES = listOf("com.evsiu.cinema.tv", "com.evsiu.cinema.tv.debug")
    const val AUTHORITY_SUFFIX = ".homelink"

    const val CONFIG = "config"
    const val DEVICE_INFO = "deviceInfo"
    const val SET_DV = "setDv"

    const val KEY_SERVER = "server"
    const val KEY_SESSION = "session"
    const val KEY_DV = "dv"
    const val KEY_LINES = "lines"

    const val DV_BASE = "base"
    const val DV_VS10 = "vs10"

    fun authority(pkg: String) = pkg + AUTHORITY_SUFFIX

    /** "label\tvalue" lines (a Bundle carries a string list; labels never hold a tab) */
    fun packLines(lines: List<Pair<String, String>>): ArrayList<String> = ArrayList(lines.map { (k, v) -> k.replace('\t', ' ') + "\t" + v.replace('\t', ' ') })

    fun unpackLines(lines: List<String>?): List<Pair<String, String>> = lines.orEmpty().mapNotNull { l ->
        val i = l.indexOf('\t')
        if (i <= 0) null else l.substring(0, i) to l.substring(i + 1)
    }
}
