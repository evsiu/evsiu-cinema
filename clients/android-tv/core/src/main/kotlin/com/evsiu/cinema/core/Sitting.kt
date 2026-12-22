package com.evsiu.cinema.core

/**
 * What the person set for this sitting (the web player's sitting.ts). Every episode, reconnect and quality change opens a new player
 * screen, and each one used to start from scratch: the speed fell back to normal and the sleep timer was gone.
 *
 *  - the speed belongs to a title: every episode of the show has it, another film starts at normal speed;
 *  - the sleep timer runs on across titles until it ends; "end of episode" belongs to the episode it was set on.
 */
class Sitting {
    val sleep = SleepTimer()
    private var endItem: String? = null
    private var speedTitle: String? = null
    private var speed = 1f

    /** a player opened on this item (a new session of the same episode, the next one, another title) */
    fun open(itemId: String) {
        if (sleep.atEnd && endItem != itemId) sleep.off()
    }

    fun sleepAtEnd(itemId: String) {
        endItem = itemId
        sleep.endOfEpisode()
    }

    fun setSpeed(titleId: String, value: Float) {
        speedTitle = titleId
        speed = value
    }

    /** live is always at normal speed */
    fun speedFor(titleId: String, live: Boolean): Float = if (!live && titleId.isNotEmpty() && titleId == speedTitle) speed else 1f

    companion object {
        val SPEEDS = listOf(1f, 1.25f, 1.5f, 2f, 0.75f)

        /** the speed button: the one after `current`, round again to normal */
        fun nextSpeed(current: Float): Float = SPEEDS[(SPEEDS.indexOf(current) + 1) % SPEEDS.size]

        /** one per app process: the player screens come and go, the sitting stays */
        val current = Sitting()
    }
}
