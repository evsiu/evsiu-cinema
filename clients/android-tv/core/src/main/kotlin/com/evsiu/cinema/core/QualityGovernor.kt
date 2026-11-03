package com.evsiu.cinema.core

/**
 * Adaptive quality on top of ExoPlayer's bandwidth ABR, ported from web/src/player/qualityGovernor.ts: ABR reacts to
 * download speed, but a box that stutters because it cannot decode a high rendition downloads fine and never steps
 * down. This watches what the viewer actually gets (rebuffering) and caps the allowed rendition: two stalls within 45 s
 * step it down one level; after a long clean stretch it tries one level up, and if that stalls quickly the cap goes
 * back and stays for ten minutes. Pure; time is passed in. Levels are indexes in ascending quality.
 */
data class GovernorOptions(
    val stallsToStep: Int = 2,
    val stallWindowMs: Long = 45_000,
    val upAfterMs: Long = 90_000,
    val revertWindowMs: Long = 60_000,
    val blockUpMs: Long = 10 * 60_000L,
)

/** @param cap new cap (level index); -1 = no cap. @param level the level to move to now */
data class CapChange(val up: Boolean, val cap: Int, val level: Int)

class QualityGovernor(private val opts: GovernorOptions = GovernorOptions()) {
    /** the highest rendition ABR may use; -1 = unrestricted */
    var cap: Int = -1
        private set
    private var stalls = ArrayList<Long>()
    private var changedAt = 0L
    private var lastStall = 0L
    private var upBlockedUntil = 0L
    private var lastUpAt = Long.MIN_VALUE / 2

    fun stall(now: Long, current: Int, levels: Int): CapChange? {
        lastStall = now
        stalls = ArrayList(stalls.filter { now - it < opts.stallWindowMs })
        stalls.add(now)
        if (levels < 2) return null
        val quickAfterUp = now - lastUpAt < opts.revertWindowMs
        if (!quickAfterUp && stalls.size < opts.stallsToStep) return null
        val cur = maxOf(0, current)
        val top = if (cap < 0) cur else minOf(cap, cur)
        if (top <= 0) return null
        stalls = ArrayList()
        cap = top - 1
        changedAt = now
        if (quickAfterUp) upBlockedUntil = now + opts.blockUpMs
        return CapChange(false, cap, cap)
    }

    fun healthy(now: Long, levels: Int): CapChange? {
        if (cap < 0 || levels < 2) return null
        if (now < upBlockedUntil || now - changedAt < opts.upAfterMs || now - lastStall < opts.upAfterMs) return null
        val next = cap + 1
        changedAt = now
        lastUpAt = now
        cap = if (next >= levels - 1) -1 else next
        return CapChange(true, cap, minOf(next, levels - 1))
    }
}
