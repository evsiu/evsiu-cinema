package com.evsiu.cinema.core

/**
 * The sound streams each player has open. HDMI carries one Dolby stream at a time, so the next episode's must not open while the
 * last one's is still there. A player may hold two of its own for a moment (a skip opens the new one while the old one closes).
 * Main thread only.
 */
class SoundStreams {
    private val open = HashMap<Any, Int>()

    /** [owner] opened a stream; returns how many streams of other players are still open */
    fun opened(owner: Any): Int {
        open[owner] = (open[owner] ?: 0) + 1
        return open.entries.sumOf { (o, n) -> if (o === owner) 0 else n }
    }

    fun released(owner: Any) {
        val left = (open[owner] ?: return) - 1
        if (left > 0) open[owner] = left else open.remove(owner)
    }

    /** [owner]'s player was released, whatever it still had open */
    fun gone(owner: Any) {
        open.remove(owner)
    }
}
