package com.evsiu.cinema.tv

import android.media.audiofx.DynamicsProcessing
import androidx.annotation.RequiresApi
import com.evsiu.cinema.core.AudioFx

/**
 * The web player's "Enhance Dialogue" / "Reduce Loud Sounds" (web/src/player/audioFx.ts) on the player's audio session, with
 * [DynamicsProcessing] (Android 9+): a pre-EQ for dialogue and the limiter stage as the night-mode compressor. The settings
 * themselves live in core/Phone.kt `AudioFx` (tested). Only works on decoded audio: a bitstreamed track never reaches the effect.
 * Any failure (a firmware without the effect, a session that is gone) leaves the audio untouched.
 */
@RequiresApi(28)
class FxEngine {
    private var dp: DynamicsProcessing? = null
    private var session = 0

    /** @return true when the plan is in place (or there is nothing to do) */
    fun configure(audioSessionId: Int, plan: AudioFx.Plan?): Boolean {
        if (plan == null || audioSessionId == 0) {
            release()
            return plan == null
        }
        release()
        return try {
            val eq = plan.preEq.size
            val cfg = DynamicsProcessing.Config.Builder(
                DynamicsProcessing.VARIANT_FAVOR_FREQUENCY_RESOLUTION, CHANNELS, eq > 0, eq, false, 0, false, 0, plan.limiter != null,
            ).build()
            val d = DynamicsProcessing(0, audioSessionId, cfg)
            plan.preEq.forEachIndexed { i, b -> d.setPreEqBandAllChannelsTo(i, DynamicsProcessing.EqBand(true, b.cutoffHz, b.gainDb)) }
            plan.limiter?.let { l ->
                d.setLimiterAllChannelsTo(DynamicsProcessing.Limiter(true, true, 0, l.attackMs, l.releaseMs, l.ratio, l.thresholdDb, l.postGainDb))
            }
            d.setEnabled(true)
            dp = d
            session = audioSessionId
            true
        } catch (_: Throwable) {
            release()
            false
        }
    }

    fun release() {
        try {
            dp?.release()
        } catch (_: Throwable) {
        }
        dp = null
        session = 0
    }

    private companion object {
        const val CHANNELS = 2
    }
}
