package com.evsiu.cinema.core

/**
 * Watches the audio output of one play for trouble the listener hears as crackles or dropouts, and decides when the app
 * should step down from passing Atmos / DD+ / TrueHD / DTS through to plain Dolby Digital 5.1 for the next play.
 *
 * The signal is the audio sink's underrun (AnalyticsListener.onAudioUnderrun: the HDMI output ran dry). A single underrun
 * happens on any box after a seek or a network hiccup, so only a burst counts: [LIMIT] underruns within [WINDOW_MS], not
 * in the first [GRACE_MS] after the start / a seek, and only while a non-AC-3 format is passing through (decoded PCM and
 * Dolby Digital have nowhere lighter to go). Trouble inside the soundbar (e.g. its wireless link to the rear speakers)
 * never reaches the device, so this complements the manual Soundbar audio setting; it doesn't replace it.
 *
 * Pure: the player feeds it timestamps (SystemClock.elapsedRealtime).
 */
class AudioHealth(private val now: () -> Long) {
    private var since = now()
    private val hits = ArrayDeque<Long>()
    var tripped = false
        private set

    /** playback (re)started: a start or a seek; underruns right after it are expected */
    fun restart() {
        since = now()
        hits.clear()
    }

    /**
     * One underrun. @param heavyPassthrough the current track passes through as something heavier than AC-3.
     * @return true exactly once, when the burst crosses the limit (the caller switches to Dolby Digital for the next play)
     */
    fun underrun(heavyPassthrough: Boolean): Boolean {
        if (tripped || !heavyPassthrough) return false
        val t = now()
        if (t - since < GRACE_MS) return false
        hits.addLast(t)
        while (hits.isNotEmpty() && t - hits.first() > WINDOW_MS) hits.removeFirst()
        if (hits.size < LIMIT) return false
        tripped = true
        return true
    }

    companion object {
        const val LIMIT = 3
        const val WINDOW_MS = 60_000L
        const val GRACE_MS = 5_000L

        /** heavier than AC-3: the bitstreams Dolby Digital mode removes */
        fun heavy(p: Passthrough?): Boolean = p != null && p != Passthrough.AC3

        /** the output to use: the person's choice wins; "auto" means Best unless the fallback tripped on this HDMI setup */
        fun effective(choice: String?, autoFallback: Boolean): SoundOutput = when (choice) {
            null, "", "auto" -> if (autoFallback) SoundOutput.DOLBY_DIGITAL else SoundOutput.BEST
            else -> SoundOutput.fromPref(choice)
        }
    }
}
