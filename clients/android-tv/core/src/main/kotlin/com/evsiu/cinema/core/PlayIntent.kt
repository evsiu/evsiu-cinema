package com.evsiu.cinema.core

/**
 * Play / Pause follows what the viewer asked for, not whether frames move this instant (web/src/player/Player.tsx: the icon stays
 * on Pause while the element waits for data). Media3's isPlaying is false during every rebuffer, so an icon and a toggle built on it
 * flipped Pause -> Play -> Pause after a resume and needed a second press to pause while buffering.
 * States are Media3's Player.STATE_* values (core has no Media3 dependency).
 */
object PlayIntent {
    const val STATE_IDLE = 1
    const val STATE_BUFFERING = 2
    const val STATE_READY = 3
    const val STATE_ENDED = 4

    /** the button shows Pause (= "it is playing or about to") */
    fun showsPause(playWhenReady: Boolean, playbackState: Int): Boolean =
        playWhenReady && playbackState != STATE_ENDED && playbackState != STATE_IDLE

    /** a press of Play/Pause pauses (else it plays) */
    fun toggleWantsPause(playWhenReady: Boolean, playbackState: Int): Boolean = showsPause(playWhenReady, playbackState)
}
