package com.evsiu.cinema.core

/**
 * A head start for a skip: while the bar still rests on a spot, the server already reads the film there (shared/seek-aim.ts, same
 * rules). `<stream>/evsiu/aim?sec=` answers at once.
 */
object SeekAim {
    /** how long the bar has to rest on a spot before the server is told */
    const val REST_MS = 120L

    /** spots closer than this are the same spot */
    const val STEP_MS = 15_000L

    /** the address that announces `ms`, or null when the stream isn't the server's own */
    fun url(streamUrl: String, ms: Long): String? {
        val m = Regex("^(.*/api/stream/[^/?#]+)/").find(streamUrl) ?: return null
        return if (ms < 0) null else "${m.groupValues[1]}/evsiu/aim?sec=${ms / 1000}"
    }

    /** false for a spot already told, or one the player holds (positionMs up to bufferedMs) */
    fun needed(ms: Long, lastMs: Long?, positionMs: Long, bufferedMs: Long): Boolean =
        !(ms >= positionMs && ms < bufferedMs - 1000) && (lastMs == null || kotlin.math.abs(ms - lastMs) >= STEP_MS)
}
