package com.evsiu.cinema.core

import kotlin.math.ceil
import kotlin.math.min

/**
 * Next-episode autoplay, the same rules as the web player (Player.tsx `nearEnd` + the 10 s countdown card):
 *  - the card appears when the credits start (an Outro segment in the last 40 % of the runtime, else a chapter called
 *    credits / outro / end in the last fifth), or with no credits marker in the last min(20 s, 10 %) of the file
 *    (shared/up-next-rules.ts creditsStart / inCredits: an Outro marker early in an episode is a mis-detection and used to
 *    open the card, and then autoplay the next episode, minutes into this one on the TV player only);
 *  - it counts down 10 s and then advances; "Watch credits" dismisses it until the playhead leaves the credits and comes back;
 *  - Settings → Autoplay next episode off = no card at all (the Outro skip button still works);
 *  - after `stillWatchingAfter` autoplayed episodes in a row it asks "Still watching?" instead of advancing.
 */
object UpNext {
    const val COUNTDOWN_SEC = 10
    /** a whole word "end" ("End Credits", "The End"), never the tail of another word ("Weekend", "Legend") */
    private val CREDITS_NAME = Regex("credit|outro|\\bend\\b", RegexOption.IGNORE_CASE)

    fun creditsStartSec(segments: List<SegmentSpec>, chapters: List<ChapterSpec>, durationSec: Double): Double? {
        if (durationSec <= 0.0) return null
        val outro = segments.firstOrNull { it.type == "Outro" }?.startSec
        if (outro != null && outro >= durationSec * 0.6 && outro < durationSec - 3) return outro
        return chapters.firstOrNull { CREDITS_NAME.containsMatchIn(it.name) && it.startSec > durationSec * 0.8 && it.startSec < durationSec - 3 }?.startSec
    }

    fun nearEnd(positionSec: Double, durationSec: Double, creditsAtSec: Double?): Boolean {
        if (durationSec <= 0.0) return false
        return if (creditsAtSec != null) positionSec >= creditsAtSec else durationSec - positionSec < min(20.0, durationSec * 0.1)
    }
}

/** What the up-next card should do after a [UpNextController.update]. */
enum class UpNextStep { NONE, SHOW, UPDATE, HIDE, ADVANCE, ASK_STILL_WATCHING }

class UpNextController(private val enabled: Boolean, private val stillWatching: Boolean, private val countdownSec: Int = UpNext.COUNTDOWN_SEC) {
    private var counting = false
    private var dismissed = false
    private var remainingMs = countdownSec * 1000L
    private var lastNow = 0L

    /** whole seconds left on the card (valid while it is showing) */
    var secondsLeft: Int = countdownSec
        private set

    val showing: Boolean get() = counting

    /** "Watch credits": hide the card and stay on this episode until the credits are left and re-entered */
    fun dismiss() {
        counting = false
        dismissed = true
    }

    /** call every tick; the countdown only runs while the picture is playing (a paused picture keeps its card) */
    fun update(nowMs: Long, nearEnd: Boolean, playing: Boolean): UpNextStep {
        val dt = if (lastNow == 0L) 0L else nowMs - lastNow
        lastNow = nowMs
        if (!nearEnd) {
            dismissed = false
            if (counting) {
                counting = false
                return UpNextStep.HIDE
            }
            return UpNextStep.NONE
        }
        if (!enabled || dismissed) return UpNextStep.NONE
        if (!counting) {
            counting = true
            remainingMs = countdownSec * 1000L
            secondsLeft = countdownSec
            return UpNextStep.SHOW
        }
        if (playing) remainingMs -= dt
        if (remainingMs <= 0L) {
            counting = false
            dismissed = true
            return if (stillWatching) UpNextStep.ASK_STILL_WATCHING else UpNextStep.ADVANCE
        }
        val s = ceil(remainingMs / 1000.0).toInt()
        if (s != secondsLeft) {
            secondsLeft = s
            return UpNextStep.UPDATE
        }
        return UpNextStep.NONE
    }
}

/** Previous / restart rules for the Previous key and button. */
object TransportRules {
    enum class Previous { RESTART, PREVIOUS_EPISODE, PREVIOUS_CHAPTER }

    /**
     * Past 5 s into the file Previous goes to the previous chapter if there is one (else restarts); within the first
     * 5 s it goes to the previous episode when there is one, else restarts.
     */
    fun previous(positionSec: Double, hasPrevEpisode: Boolean, hasChapters: Boolean): Previous = when {
        positionSec > 5.0 && hasChapters -> Previous.PREVIOUS_CHAPTER
        positionSec > 5.0 -> Previous.RESTART
        hasPrevEpisode -> Previous.PREVIOUS_EPISODE
        else -> Previous.RESTART
    }
}
