package com.evsiu.cinema.core

/**
 * How long after each start, skip or resume the picture stood there and the sound stream began to run, for the play report. It is what
 * the box can see: a soundbar that stays quiet while the stream already runs shows up as nothing here, only in the room.
 */
class SkipTimes {
    private class Skip(val atMs: Long, val toMs: Long, val resume: Boolean) {
        var picture = -1L
        var sound = -1L
        var leadMs = 0
    }

    private val done = ArrayList<Skip>()

    /** [resume]: play after a pause; the picture is there already, so only the sound is timed */
    fun begin(nowMs: Long, toMs: Long, resume: Boolean = false) {
        if (done.size >= MAX) done.removeAt(0)
        done += Skip(nowMs, toMs, resume)
    }

    fun picture(nowMs: Long) {
        done.lastOrNull()?.let { if (it.picture < 0) it.picture = (nowMs - it.atMs).coerceAtLeast(0) }
    }

    /** [streamStartMs]: when the stream started to run; with [leadMs] of silence at its head the film's sound follows that much later */
    fun sound(streamStartMs: Long, leadMs: Int) {
        done.lastOrNull()?.let { if (it.sound < 0) { it.sound = (streamStartMs - it.atMs).coerceAtLeast(0); it.leadMs = leadMs } }
    }

    /** "to 1234 s: picture 310, sound 520 + 750", "resume at 1234 s: sound 40 + 750" (ms; -1 = never came) */
    fun lines(): List<String> = done.map { (if (it.resume) "resume at ${it.toMs / 1000} s: " else "to ${it.toMs / 1000} s: picture ${it.picture}, ") + "sound ${it.sound}" + if (it.leadMs > 0) " + ${it.leadMs}" else "" }

    companion object {
        const val MAX = 20
    }
}
