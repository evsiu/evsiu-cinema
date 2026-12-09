package com.evsiu.cinema.core

/** What a remote key does in the native player. */
enum class PlayerAction {
    PLAY_PAUSE, PLAY, PAUSE, STOP, SEEK_BACK, SEEK_FORWARD, SKIP_BACK_BIG, SKIP_FORWARD_BIG,
    NEXT, PREVIOUS, CHANNEL_UP, CHANNEL_DOWN, SHOW_CONTROLS, SELECT, BACK, UP, DOWN, INFO, SUBTITLES, AUDIO, NONE,
}

/**
 * Android KeyEvent codes → player actions. The constants are copied from android.view.KeyEvent so this stays plain
 * Kotlin (and testable); they are part of the public SDK and never change.
 *
 * Fire TV remotes send DPAD_*, DPAD_CENTER, BACK, MENU, MEDIA_PLAY_PAUSE, MEDIA_REWIND, MEDIA_FAST_FORWARD; the
 * Alexa Voice Remote Pro adds MEDIA_PREVIOUS/NEXT and programmable buttons; Shield remotes send the same plus
 * MEDIA_PLAY/PAUSE; Google TV remotes send DPAD_*, BACK, MEDIA_PLAY_PAUSE and CAPTIONS on some models.
 */
object KeyCodes {
    const val DPAD_UP = 19
    const val DPAD_DOWN = 20
    const val DPAD_LEFT = 21
    const val DPAD_RIGHT = 22
    const val DPAD_CENTER = 23
    const val ENTER = 66
    const val NUMPAD_ENTER = 160
    const val BACK = 4
    const val ESCAPE = 111
    const val MENU = 82
    const val INFO = 165
    const val CAPTIONS = 175
    const val MEDIA_PLAY_PAUSE = 85
    const val MEDIA_STOP = 86
    const val MEDIA_NEXT = 87
    const val MEDIA_PREVIOUS = 88
    const val MEDIA_REWIND = 89
    const val MEDIA_FAST_FORWARD = 90
    const val MEDIA_PLAY = 126
    const val MEDIA_PAUSE = 127
    const val MEDIA_AUDIO_TRACK = 222
    const val MEDIA_SKIP_FORWARD = 272
    const val MEDIA_SKIP_BACKWARD = 273
    const val MEDIA_STEP_FORWARD = 274
    const val MEDIA_STEP_BACKWARD = 275
    const val SPACE = 62
    const val PROG_RED = 183
    const val CHANNEL_UP = 166
    const val CHANNEL_DOWN = 167
    const val PAGE_UP = 92
    const val PAGE_DOWN = 93
    const val PLUS = 81
    const val MINUS = 69
    const val NUMPAD_ADD = 157
    const val NUMPAD_SUBTRACT = 156
}

object KeyMap {
    /**
     * @param focusInButtons false while the scrubber holds focus (or the transport is hidden): Left/Right seek straight
     * away (like the Apple TV and the web player), Up/Down reveal the transport, Center plays/pauses. True while a
     * transport button is focused: the D-pad moves focus (the view system handles it, so NONE here) and Center selects.
     */
    fun action(keyCode: Int, focusInButtons: Boolean): PlayerAction = when (keyCode) {
        KeyCodes.MEDIA_PLAY_PAUSE, KeyCodes.SPACE -> PlayerAction.PLAY_PAUSE
        KeyCodes.MEDIA_PLAY -> PlayerAction.PLAY
        KeyCodes.MEDIA_PAUSE -> PlayerAction.PAUSE
        KeyCodes.MEDIA_STOP -> PlayerAction.STOP
        KeyCodes.MEDIA_REWIND, KeyCodes.MEDIA_SKIP_BACKWARD, KeyCodes.MEDIA_STEP_BACKWARD -> PlayerAction.SEEK_BACK
        KeyCodes.MEDIA_FAST_FORWARD, KeyCodes.MEDIA_SKIP_FORWARD, KeyCodes.MEDIA_STEP_FORWARD -> PlayerAction.SEEK_FORWARD
        // live: Channel up = the previous entry of the lineup (web isChannelKey: ChannelUp/PageUp/+ = -1)
        KeyCodes.CHANNEL_UP, KeyCodes.PAGE_UP, KeyCodes.PLUS, KeyCodes.NUMPAD_ADD -> PlayerAction.CHANNEL_UP
        KeyCodes.CHANNEL_DOWN, KeyCodes.PAGE_DOWN, KeyCodes.MINUS, KeyCodes.NUMPAD_SUBTRACT -> PlayerAction.CHANNEL_DOWN
        KeyCodes.MEDIA_NEXT -> PlayerAction.NEXT
        KeyCodes.MEDIA_PREVIOUS -> PlayerAction.PREVIOUS
        KeyCodes.BACK, KeyCodes.ESCAPE -> PlayerAction.BACK
        KeyCodes.INFO, KeyCodes.MENU -> PlayerAction.INFO
        KeyCodes.CAPTIONS -> PlayerAction.SUBTITLES
        KeyCodes.MEDIA_AUDIO_TRACK -> PlayerAction.AUDIO
        KeyCodes.DPAD_LEFT -> if (focusInButtons) PlayerAction.NONE else PlayerAction.SEEK_BACK
        KeyCodes.DPAD_RIGHT -> if (focusInButtons) PlayerAction.NONE else PlayerAction.SEEK_FORWARD
        KeyCodes.DPAD_UP -> if (focusInButtons) PlayerAction.NONE else PlayerAction.SHOW_CONTROLS
        KeyCodes.DPAD_DOWN -> if (focusInButtons) PlayerAction.NONE else PlayerAction.SHOW_CONTROLS
        KeyCodes.DPAD_CENTER, KeyCodes.ENTER, KeyCodes.NUMPAD_ENTER -> if (focusInButtons) PlayerAction.SELECT else PlayerAction.PLAY_PAUSE
        else -> PlayerAction.NONE
    }

    /**
     * Seek step for a held key: 10 s, then 30 s after ~1.5 s of repeats, then 60 s after ~4 s (key repeat ≈ 20/s on
     * Fire TV). Matches the web player's scrub feel without trickplay thumbnails.
     */
    fun seekStepSec(repeatCount: Int): Int = when {
        repeatCount < 30 -> 10
        repeatCount < 80 -> 30
        else -> 60
    }
}

/**
 * A control that appears by itself (Skip intro, the Up Next card) takes the remote's focus only when no key was pressed a moment
 * before. Otherwise an OK pressed for the control the viewer was on (play / pause, a button in the bar) landed on the card that
 * appeared under it in the same instant, and skipped or jumped to the next episode: what was pressed is not what happened.
 * The card still appears at once; it takes focus on the next quiet tick. Same rule as the web player (web/src/nav/okPress.ts quietForSelfFocus).
 */
object SelfFocus {
    const val QUIET_MS = 700L

    fun allowed(nowMs: Long, lastKeyMs: Long): Boolean = nowMs - lastKeyMs >= QUIET_MS
}
