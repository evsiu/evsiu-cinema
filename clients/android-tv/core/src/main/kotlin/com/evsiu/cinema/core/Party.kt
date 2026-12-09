package com.evsiu.cinema.core

/*
 * Watch party on the TV ("party:1"). The party itself (relay, encryption, who controls, waiting, chat) runs in the web
 * app (web/src/party), which keeps running in the WebView behind the native player. The native player only:
 *   - applies the party's commands (play / pause / seek) that arrive through `evsiuNative.party(json)`,
 *   - shows the party's chat lines and status over the picture,
 *   - reports what the viewer did (play, pause, seek, a reaction) and how playback is going (stall, ready, position)
 *     as `party` events.
 * Everything here is plain Kotlin so it is tested without a device.
 */

/** A command from the web app's party engine. Unknown or malformed commands parse to null and are ignored. */
sealed class PartyCommand {
    data class Play(val sec: Double?) : PartyCommand()
    data class Pause(val sec: Double?) : PartyCommand()
    data class Seek(val sec: Double) : PartyCommand()
    data class Line(val name: String, val text: String, val sys: Boolean, val mine: Boolean) : PartyCommand()
    data class Status(val text: String) : PartyCommand()
    object End : PartyCommand()

    companion object {
        /** longer text than the web chat allows is cut (the web side caps chat at 500 characters) */
        const val TEXT_MAX = 500
        const val NAME_MAX = 32

        fun parse(json: String): PartyCommand? {
            val o = try {
                Json.parse(json).obj()
            } catch (_: RuntimeException) {
                null
            } ?: return null
            val sec = o.num("sec")?.takeIf { it.isFinite() && it >= 0.0 }
            return when (o.str("cmd")) {
                "play" -> Play(sec)
                "pause" -> Pause(sec)
                "seek" -> sec?.let { Seek(it) }
                "line" -> {
                    val text = o.str("text")?.take(TEXT_MAX) ?: return null
                    Line(o.str("name")?.take(NAME_MAX) ?: "", text, o.bool("sys") ?: false, o.bool("mine") ?: false)
                }
                "status" -> Status(o.str("text")?.take(80) ?: "")
                "end" -> End
                else -> null
            }
        }
    }
}

/**
 * Tells the viewer's own actions apart from the party's: when the player changes because the party asked it to, the
 * change must not be reported back as news (that would bounce between homes). [applied] notes what the party asked
 * for; [isEcho] says whether a change seen shortly after is that same change (and uses the note up).
 */
class PartyEcho(private val windowMs: Long = 1500, private val seekToleranceSec: Double = 2.0) {
    private val notes = ArrayList<Triple<String, Double?, Long>>()

    fun applied(act: String, sec: Double?, nowMs: Long) {
        notes.removeAll { nowMs - it.third > windowMs }
        notes.add(Triple(act, sec, nowMs))
    }

    fun isEcho(act: String, sec: Double, nowMs: Long): Boolean {
        notes.removeAll { nowMs - it.third > windowMs }
        val i = notes.indexOfFirst { (a, s, _) -> a == act && (s == null || Math.abs(s - sec) <= seekToleranceSec) }
        if (i < 0) return false
        notes.removeAt(i)
        return true
    }
}

data class PartyLine(val name: String, val text: String, val sys: Boolean, val mine: Boolean, val atMs: Long)

/** The chat lines shown over the picture: the newest [keep], each for [showMs]; nothing to type on a TV remote. */
class PartyFeed(private val keep: Int = 4, private val showMs: Long = 9000) {
    private val lines = ArrayDeque<PartyLine>()

    fun add(l: PartyCommand.Line, nowMs: Long) {
        lines.addLast(PartyLine(l.name, l.text, l.sys, l.mine, nowMs))
        while (lines.size > keep) lines.removeFirst()
    }

    fun visible(nowMs: Long): List<PartyLine> = lines.filter { nowMs - it.atMs < showMs }

    fun clear() = lines.clear()
}

/** What the native player tells the party (`type: "party"` events). */
object PartyEvents {
    const val TYPE = "party"
    const val PLAY = "play"
    const val PAUSE = "pause"
    const val SEEK = "seek"
    const val STALL = "stall"
    const val READY = "ready"
    const val POS = "pos"
    const val REACT = "react"

    /** how often the player tells the party where it is (the web side extrapolates in between) */
    const val POS_EVERY_MS = 2000L

    /** the reactions offered on the remote (React in the player's bar); sent as a short chat line */
    val REACTIONS = listOf("👍", "😂", "😮", "😢", "❤️", "👏")

    fun json(playSessionId: String, act: String, positionSec: Double, playing: Boolean, emoji: String? = null): String {
        val extra = LinkedHashMap<String, Any?>()
        extra["act"] = act
        extra["playing"] = playing
        if (emoji != null) extra["emoji"] = emoji
        return PlayerEvents.json(TYPE, playSessionId, positionSec, extra)
    }
}
