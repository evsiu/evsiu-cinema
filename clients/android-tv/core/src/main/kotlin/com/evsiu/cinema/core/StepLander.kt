package com.evsiu.cinema.core

/**
 * Steps on the play bar (the web player's sitting.ts StepLander). Every press used to wait 0.7 s before anything moved, also into a
 * part the player already held. Now the first press of a row lands at once when its spot is ready; the presses after it add up and
 * land as one jump when they stop, so a row of presses into parts not loaded still asks the server once.
 */
class StepLander {
    private var landedMs = NONE
    private var busy = false

    /** true = go to [targetMs] now. Either way [rest] comes [REST_MS] after the last press */
    fun press(fromMs: Long, targetMs: Long, bufferedToMs: Long): Boolean {
        val first = !busy
        busy = true
        if (!first) return false
        // a short step back was just played: the server still has it at hand
        val now = if (targetMs >= fromMs) targetMs <= bufferedToMs - MARGIN_MS else fromMs - targetMs <= JUST_PLAYED_MS
        if (now) landedMs = targetMs
        return now
    }

    /** the presses stopped (or OK, or a finger took over) at [targetMs]: true = it still has to go there */
    fun rest(targetMs: Long): Boolean {
        val go = landedMs != targetMs
        landedMs = NONE
        busy = false
        return go
    }

    companion object {
        /** after the last press; a thumb pressing again and again leaves 150-300 ms between presses */
        const val REST_MS = 350L
        private const val MARGIN_MS = 500L
        private const val JUST_PLAYED_MS = 30_000L
        private const val NONE = -1L
    }
}
