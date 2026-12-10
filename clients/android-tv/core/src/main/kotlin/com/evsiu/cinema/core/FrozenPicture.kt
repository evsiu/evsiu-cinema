package com.evsiu.cinema.core

/**
 * The picture stopped while the sound plays on (10 Dec 2026, Fire TV after a pause): the clock runs on the audio, so the stall
 * watchdog (it only watches the position) never fires, and the last frame stays up. The rendered-frame count stands still while
 * the position moves: re-seek to the playhead (the decoder re-syncs at the nearest keyframe, a short wait instead of a frozen
 * picture over running sound). Three in one play count as a stall (the recovery ladder takes over). Same rule as the web player
 * (web/src/player/Player.tsx FROZEN_PICTURE_SEC).
 */
class FrozenPicture(private val thresholdMs: Long = 2_500, private val cooldownMs: Long = 10_000, private val maxReseeks: Int = 3) {
    enum class Step { NONE, RESEEK, STALL }

    private var frames = -1L
    private var sincePos = 0L
    private var lastFix = Long.MIN_VALUE / 2
    private var fixes = 0

    /**
     * @param frames rendered video frames so far, or null when unknown (tunneled playback, audio only, no decoder yet)
     * @param playing frames are expected now (playing, ready, not seeking)
     */
    fun update(nowMs: Long, frames: Long?, positionMs: Long, playing: Boolean): Step {
        if (frames == null || frames <= 0L || !playing) {
            this.frames = frames ?: -1L
            sincePos = positionMs
            return Step.NONE
        }
        if (frames != this.frames || positionMs < sincePos) {
            this.frames = frames
            sincePos = positionMs
            return Step.NONE
        }
        if (positionMs - sincePos < thresholdMs || nowMs - lastFix <= cooldownMs) return Step.NONE
        lastFix = nowMs
        sincePos = positionMs
        fixes++
        if (fixes >= maxReseeks) {
            fixes = 0
            return Step.STALL
        }
        return Step.RESEEK
    }

    /** a new item / session starts counting afresh */
    fun reset() {
        frames = -1L
        sincePos = 0L
        fixes = 0
        lastFix = Long.MIN_VALUE / 2
    }
}
