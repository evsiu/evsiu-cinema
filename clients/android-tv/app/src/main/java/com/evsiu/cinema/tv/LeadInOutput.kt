package com.evsiu.cinema.tv

import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.audio.AudioOutput
import androidx.media3.exoplayer.audio.AudioOutputProvider
import androidx.media3.exoplayer.audio.ForwardingAudioOutput
import androidx.media3.exoplayer.audio.ForwardingAudioOutputProvider
import androidx.media3.extractor.Ac3Util
import com.evsiu.cinema.core.LeadIn
import com.evsiu.cinema.core.LeadInFeed
import com.evsiu.cinema.core.Passthrough
import java.nio.ByteBuffer

/**
 * Opens each new Dolby stream with silence and lets the clock wait for it (core/LeadIn.kt). Media3 opens a new stream at every
 * start and skip, so this is asked every time; at 0 ms, and for every other kind of sound, the stream is Media3's own.
 */
@UnstableApi
class LeadInProvider(inner: AudioOutputProvider, private val leadMs: () -> Int, private val onLead: (Int) -> Unit) : ForwardingAudioOutputProvider(inner) {
    override fun getAudioOutput(config: AudioOutputProvider.OutputConfig): AudioOutput {
        val out = super.getAudioOutput(config)
        val ms = leadMs()
        val format = when (config.encoding) {
            C.ENCODING_AC3 -> Passthrough.AC3
            C.ENCODING_E_AC3 -> Passthrough.EAC3
            C.ENCODING_E_AC3_JOC -> Passthrough.EAC3_JOC
            else -> null
        }
        onLead(0)
        if (ms <= 0 || format == null || config.isTunneling || config.isOffload) return out
        return LeadInOutput(out, format, config.sampleRate, ms, onLead)
    }
}

@UnstableApi
private class LeadInOutput(
    private val inner: AudioOutput,
    format: Passthrough,
    sampleRate: Int,
    leadMs: Int,
    private val onLead: (Int) -> Unit,
) : ForwardingAudioOutput(inner) {
    private val feed = LeadInFeed(format, sampleRate, leadMs)
    private var silence: ByteBuffer? = null

    override fun write(buffer: ByteBuffer, encodedAccessUnitCount: Int, presentationTimeUs: Long): Boolean {
        if (feed.undecided) {
            silence = feed.first(Ac3Util.parseAc3SyncframeAudioSampleCount(buffer))?.let { ByteBuffer.allocateDirect(it.size).put(it).apply { flip() } }
            onLead((feed.silentFrames * LeadIn.FRAME_US / 1000).toInt())
        }
        val s = silence
        if (s != null && !feed.pump { inner.write(s, 1, presentationTimeUs).also { whole -> if (whole) s.rewind() } }) return false
        return inner.write(buffer, encodedAccessUnitCount, presentationTimeUs)
    }

    override fun getPositionUs(): Long = feed.filmUs(inner.positionUs)

    override fun flush() {
        feed.reset()
        silence = null
        super.flush()
    }
}
