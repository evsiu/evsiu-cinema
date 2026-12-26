package com.evsiu.cinema.core

import kotlin.test.*

class SoundStreamsTest {
    private val first = Any()
    private val second = Any()

    @Test fun theNextEpisodeOpensAfterTheLastOneClosed() {
        val s = SoundStreams()
        assertEquals(0, s.opened(first))
        s.released(first)
        assertEquals(0, s.opened(second))
    }

    @Test fun aStreamLeftOpenIsCounted() {
        val s = SoundStreams()
        s.opened(first)
        assertEquals(1, s.opened(second))
    }

    @Test fun aSkipsOwnTwoStreamsAreNoOverlap() {
        val s = SoundStreams()
        s.opened(first)
        assertEquals(0, s.opened(first))
        s.released(first)
        assertEquals(1, s.opened(second)) // one of the first player's two is still there
    }

    @Test fun aReleasedPlayerHoldsNothing() {
        val s = SoundStreams()
        s.opened(first)
        s.opened(first)
        s.gone(first)
        s.released(first) // a late word from it changes nothing
        assertEquals(0, s.opened(second))
    }
}
