package com.evsiu.cinema.core

import java.util.Base64

/**
 * Silence ahead of the film's own Dolby sound (Edison, 23 Dec 2026: after a skip "the audio doesn't start with the video").
 * Every skip opens a new sound stream to the soundbar, and a soundbar stays quiet until it has recognised it; the picture is
 * already running by then. With a lead-in the new stream opens with this much Dolby silence and the player's clock waits for
 * it, so the soundbar wakes up on silence and picture and sound begin together. The film's own sound is passed on untouched,
 * byte for byte. How long a soundbar needs cannot be asked over HDMI: the viewer sets it by ear (player info panel).
 */
object LeadIn {
    const val SAMPLE_RATE = 48_000
    /** samples in one frame of either kind below: 32 ms */
    const val FRAME_SAMPLES = 1536
    const val FRAME_US = FRAME_SAMPLES * 1_000_000L / SAMPLE_RATE

    /** what the panel offers, ms; 0 = off */
    val STEPS = intArrayOf(0, 250, 500, 750, 1000, 1250, 1500, 2000)

    /** until the viewer picks another: a guess (nothing tells the box when the soundbar is ready), fine-tuned by ear */
    const val DEFAULT_MS = 1000

    fun next(ms: Int): Int = STEPS.firstOrNull { it > ms } ?: 0

    /** the silent frame that fits this bitstream, or null: no lead-in (lossless formats, and anything not made of 32 ms frames at 48 kHz) */
    fun frameFor(format: Passthrough?, sampleRate: Int, samplesPerFrame: Int): ByteArray? =
        if (sampleRate != SAMPLE_RATE || samplesPerFrame != FRAME_SAMPLES) null
        else when (format) {
            Passthrough.AC3 -> AC3_SILENCE
            Passthrough.EAC3, Passthrough.EAC3_JOC -> EAC3_SILENCE
            else -> null
        }

    /** whole frames that cover [ms] */
    fun frames(ms: Int): Int = if (ms <= 0) 0 else ((ms * 1000L + FRAME_US - 1) / FRAME_US).toInt()

    /** where the film's sound is, given where the whole stream is: it stands at its start until the silence has played out */
    fun filmUs(streamUs: Long, silentFrames: Int): Long = (streamUs - silentFrames * FRAME_US).coerceAtLeast(0L)

    /** one frame of 5.1 digital silence each, made with: ffmpeg -f lavfi -i anullsrc=r=48000:cl=5.1 -c:a ac3 (or eac3) -b:a 256k */
    val AC3_SILENCE: ByteArray by lazy { Base64.getDecoder().decode(AC3_B64) }
    val EAC3_SILENCE: ByteArray by lazy { Base64.getDecoder().decode(EAC3_B64) }

    private const val AC3_B64 =
        "C3ecjxhA6/hAPv7KhAQQgIIQEEICCEBAqrx8+fPnz58+/51fPnz58+fPnz58+fPnz58+fPnz58+fPnz58+fPnz4/51fPnz58+fPnz58+fPnz58+fPnz58+fPnz58+fPnz4/51fPnz58+" +
        "fPnz58+fPnz58+fPnz58+fPnz58+fPnz4/51fPnz58+fPnz58+fPnz58+fPnz58+fPnz58+fPnz4/51fPnz58+fPnz58+fPnz58+fPnz58+fPnz58+fPnz4/51y/vxIkSJEiRIAAAADv" +
        "mta1r58222222222222223z5rWtAAAB3zWta+fNtttttttttttttt8+a1rQAAAd81rWvnzbbbbbbbbbbbbbbfPmta0AAAHfNa1rXz5ttttttttttttttvnzWtaAAADvmta18+bbbbbbb" +
        "bbbbbbbb581rWgAAA7JIPgAAAAAAAd81rWtfPm22222222222222+fNa1oAAAO+a1rXz5ttttttttttttttvnzWtaAAADvmta18+bbbbbbbbbbbbbbb581rWgAAA75rWta+fNttttttt" +
        "ttttttt8+a1rQAAAd81rWvnzbbbbbbbbbbbbbbfPmta0AAAHZJB8AAAAAAADvmta1r58222222222222223z5rWtAAAB3zWta+fNtttttttttttttt8+a1rQAAAd81rWvnzbbbbbbbbb" +
        "bbbbbfPmta0AAAHfNa1rXz5ttttttttttttttvnzWtaAAADvmta18+bbbbbbbbbbbbbbb581rWgAAA7JIPgAAAAAAAd81rWtfPm22222222222222+fNa1oAAAO+a1rXz5tttttttttt" +
        "ttttvnzWtaAAADvmta18+bbbbbbbbbbbbbbb581rWgAAA75rWta+fNtttttttttttttt8+a1rQAAAd81rWvnzbbbbbbbbbbbbbbfPmta0AAAHZJB8AAAAAAADvmta1r5822222222222" +
        "2223z5rWtAAAB3zWta+fNtttttttttttttt8+a1rQAAAd81rWvnzbbbbbbbbbbbbbbfPmta0AAAHfNa1rXz5ttttttttttttttvnzWtaAAADvmta18+bbbbbbbbbbbbbbb581rWgAAA7" +
        "JIPgAAAAAAAd81rWtfPm22222222222222+fNa1oAAAO+a1rXz5ttttttttttttttvnzWtaAAADvmta18+bbbbbbbbbbbbbbb581rWgAAA75rWta+fNtttttttttttttt8+a1rQAAAd8" +
        "1rWvnzbbbbbbbbbbbbbbfPmta0AAAHZJAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACCJQ=="
    private const val EAC3_B64 =
        "C3cB/z+HwAAgAAAAAgAAAAP4H2UEBAEBAEBAEBAEBBj58+fPnz59/zq+fPnz58+fPnz58+fPnz58+fPnz58+fPnz58+fPnx/zq+fPnz58+fPnz58+fPnz58+fPnz58+fPnz58+fPnx/z" +
        "q+fPnz58+fPnz58+fPnz58+fPnz58+fPnz58+fPnx/zq+fPnz58+fPnz58+fPnz58+fPnz58+fPnz58+fPnx/zq+fPnz58+fPnz58+fPnz58+fPnz58+fPnz58+fPnx/zqAAAAB3zWta" +
        "+fNttttttttttttttttttrWta0AAAHfNa1r582222222222222222222ta1rQAAAd81rXz5ttttttttttttttttttta1rWgAAA75rWtfPm2222222222222222221rWtaAAADvmta18+" +
        "bbbbbbbbbbbbbbbbbbbWta1oAAAOyAAAAAO+a1rXz5ttttttttttttttttttta1rWgAAA75rWtfPm2222222222222222221rWtaAAADvmta+fNttttttttttttttttttrWta0AAAHfN" +
        "a1r582222222222222222222ta1rQAAAd81rWvnzbbbbbbbbbbbbbbbbbba1rWtAAAB2QAAAAB3zWta+fNttttttttttttttttttrWta0AAAHfNa1r582222222222222222222ta1rQ" +
        "AAAd81rXz5ttttttttttttttttttta1rWgAAA75rWtfPm2222222222222222221rWtaAAADvmta18+bbbbbbbbbbbbbbbbbbbWta1oAAAOyAAAAAO+a1rXz5ttttttttttttttttttt" +
        "a1rWgAAA75rWtfPm2222222222222222221rWtaAAADvmta+fNttttttttttttttttttrWta0AAAHfNa1r582222222222222222222ta1rQAAAd81rWvnzbbbbbbbbbbbbbbbbbba1r" +
        "WtAAAB2QAAAAB3zWta+fNttttttttttttttttttrWta0AAAHfNa1r582222222222222222222ta1rQAAAd81rXz5ttttttttttttttttttta1rWgAAA75rWtfPm2222222222222222" +
        "221rWtaAAADvmta18+bbbbbbbbbbbbbbbbbbbWta1oAAAOyAAAAAO+a1rXz5ttttttttttttttttttta1rWgAAA75rWtfPm2222222222222222221rWtaAAADvmta+fNttttttttttt" +
        "tttttttrWta0AAAHfNa1r582222222222222222222ta1rQAAAd81rWvnzbbbbbbbbbbbbbbbbbba1rWtAAAB2QAAAAAAAAAAAAAAABAWQ=="
}

/**
 * One new sound stream: its silence goes in first, then the film's own sound. The stream takes only what it has room for, so
 * a refused write is tried again with the same frame, and the film's sound never overtakes the silence.
 */
class LeadInFeed(private val format: Passthrough, private val sampleRate: Int, private val leadMs: Int) {
    private var decided = false
    var silentFrames = 0
        private set
    private var left = 0

    /** the film's first frame says whether the silence fits it; returns the silent frame to feed, or null (nothing to add) */
    fun first(samplesPerFrame: Int): ByteArray? {
        decided = true
        val f = LeadIn.frameFor(format, sampleRate, samplesPerFrame) ?: return null
        silentFrames = LeadIn.frames(leadMs)
        left = silentFrames
        return f
    }

    val undecided: Boolean get() = !decided

    /** feed what is left of the silence; [writeOne] = the stream took the whole frame. True = the film's sound may follow */
    fun pump(writeOne: () -> Boolean): Boolean {
        while (left > 0) {
            if (!writeOne()) return false
            left--
        }
        return true
    }

    fun filmUs(streamUs: Long): Long = LeadIn.filmUs(streamUs, silentFrames)

    fun reset() {
        decided = false
        silentFrames = 0
        left = 0
    }
}
