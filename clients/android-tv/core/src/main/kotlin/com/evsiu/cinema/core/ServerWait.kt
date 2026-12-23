package com.evsiu.cinema.core

/**
 * "Can't reach your evsiu Media server": the app asks the server by itself and opens the page as soon as it answers, instead of waiting
 * for "Try again". Every server update restarts the server for some seconds, and an app opened just then stayed on that screen
 * (Edison's Zidoo, 23 Dec 2026).
 */
class ServerWait {
    /** pages in a row that failed although the server had answered (something between the two): each one makes the next look later */
    private var failedLoads = 0
    private var looks = 0
    private var reopened = false

    /** the page could not be loaded: the first look at the server comes after this long */
    fun failed(): Long {
        failedLoads = if (reopened) failedLoads + 1 else 0
        reopened = false
        looks = 0
        return FIRST_MS + minOf(failedLoads * STEP_MS, MAX_MS)
    }

    /** the server did not answer: look again after this long (a restart is over soon; a server that is off is asked calmly) */
    fun next(): Long = if (++looks < QUICK_LOOKS) QUICK_MS else SLOW_MS

    /** the server answered: the page is opened again */
    fun reopened() {
        reopened = true
    }

    /** the viewer pressed "Try again", or the page has drawn: start over */
    fun reset() {
        failedLoads = 0
        looks = 0
        reopened = false
    }

    companion object {
        const val FIRST_MS = 1_500L
        const val QUICK_MS = 2_000L
        const val SLOW_MS = 10_000L
        /** two minutes of quick looks */
        const val QUICK_LOOKS = 60
        const val STEP_MS = 5_000L
        const val MAX_MS = 60_000L

        /** did the server itself answer? A proxy in front of a stopped server says 502 to 504: not yet. */
        fun up(httpStatus: Int): Boolean = httpStatus in 200..499
    }
}
