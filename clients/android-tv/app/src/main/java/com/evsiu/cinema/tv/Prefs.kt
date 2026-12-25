package com.evsiu.cinema.tv

import android.content.Context
import android.content.SharedPreferences
import com.evsiu.cinema.core.LeadIn
import com.evsiu.cinema.core.AudioHealth
import com.evsiu.cinema.core.Passthrough
import com.evsiu.cinema.core.PassthroughResolver
import com.evsiu.cinema.core.SoundOutput

/** Small persistent settings (server address, player options). */
class Prefs(context: Context) {
    private val sp: SharedPreferences = context.applicationContext.getSharedPreferences("evsiu", Context.MODE_PRIVATE)

    var server: String?
        get() = sp.getString(KEY_SERVER, null)
        set(v) = sp.edit().apply { if (v == null) remove(KEY_SERVER) else putString(KEY_SERVER, v) }.apply()

    /** Tunneled playback: the video goes from the decoder straight to the display path, A/V sync in hardware.
     *  Best on the Shield; off by default because some Fire OS 7 firmware drops subtitles with it. */
    var tunneling: Boolean
        get() = sp.getBoolean(KEY_TUNNELING, false)
        set(v) = sp.edit().putBoolean(KEY_TUNNELING, v).apply()

    /** Match the display's refresh rate to the film (23.976 → 23.976 Hz). */
    var frameRateMatching: Boolean
        get() = sp.getBoolean(KEY_AFR, true)
        set(v) = sp.edit().putBoolean(KEY_AFR, v).apply()

    /** Soundbar audio (player info panel): "auto" (Best, stepping down to Dolby Digital 5.1 by itself if the sound keeps
     *  stuttering), "best", "dd" (Dolby Digital 5.1 only) or "pcm" (decoded here). core/AudioHealth.effective */
    var soundOutput: String
        get() = sp.getString(KEY_SOUND, "auto") ?: "auto"
        set(v) = sp.edit().putString(KEY_SOUND, v).apply()

    /** the automatic step-down to Dolby Digital 5.1 tripped (repeated audio underruns while Atmos / DD+ passed through);
     *  stays until the person picks an output in the info panel */
    var audioFallback: Boolean
        get() = sp.getBoolean(KEY_AUDIO_FALLBACK, false)
        set(v) = sp.edit().putBoolean(KEY_AUDIO_FALLBACK, v).apply()

    /** bitstream formats whose AudioTrack failed to open on this box (core/PassthroughEvidence.kt): never claimed again;
     *  cleared when the person picks a Soundbar audio output in the info panel */
    var refusedPassthrough: Set<Passthrough>
        get() = PassthroughResolver.parseRefused(sp.getString(KEY_PT_REFUSED, null))
        set(v) = sp.edit().putString(KEY_PT_REFUSED, PassthroughResolver.formatRefused(v)).apply()

    /** this box has had a soundbar / TV that took more than Dolby Digital (PlayerActivity.tellBareSink) */
    var richSinkSeen: Boolean
        get() = sp.getBoolean(KEY_RICH_SINK, false)
        set(v) = sp.edit().putBoolean(KEY_RICH_SINK, v).apply()

    /** the Zidoo's debugging check (core/AdbProbe.kt); Settings > About > Debugging check switches it */
    var debugProbe: Boolean
        get() = sp.getBoolean(KEY_DEBUG_PROBE, true)
        set(v) = sp.edit().putBoolean(KEY_DEBUG_PROBE, v).apply()

    /** the web app's signed-in session, for the home screen's Continue watching (NativeBridge.setSession); null = signed out */
    var homeSession: String?
        get() = sp.getString(KEY_HOME_SESSION, null)
        set(v) = sp.edit().apply { if (v == null) remove(KEY_HOME_SESSION) else putString(KEY_HOME_SESSION, v) }.apply()


    /** Dolby Vision on a TV without it (Zidoo + S95C): "base" = the HEVC decoder shows the HDR10 / HDR10+ base layer (default);
     *  "vs10" = the box's own Dolby decoder runs and its VS10 engine turns the picture into HDR10. For the side-by-side test
     *  (evsiu Home's Control Center > Dolby Vision, through HomeLinkProvider). */
    var dvDecoder: String
        get() = sp.getString(KEY_DV_DECODER, DV_BASE) ?: DV_BASE
        set(v) = sp.edit().putString(KEY_DV_DECODER, if (v == DV_VS10) DV_VS10 else DV_BASE).apply()

    /** lip sync (player info panel > Audio sync), ms: positive = the sound reaches the room late (a soundbar decoding Atmos), so the
     *  picture waits that long; negative = the picture is late. Applied live through the player's clock (PlayerActivity.SyncedSink). */
    var audioSyncMs: Int
        get() = sp.getInt(KEY_AUDIO_SYNC, 0)
        set(v) = sp.edit().putInt(KEY_AUDIO_SYNC, v.coerceIn(-500, 500)).apply()

    /** After a skip or pause (player info panel), ms: silence sent ahead of Dolby sound so the soundbar is awake when the picture starts; 0 = off (core/LeadIn.kt) */
    var leadInMs: Int
        get() = sp.getInt(KEY_LEAD_IN, LeadIn.DEFAULT_MS)
        set(v) = sp.edit().putInt(KEY_LEAD_IN, v.coerceIn(0, 2000)).apply()

    val effectiveSoundOutput: SoundOutput
        get() = AudioHealth.effective(soundOutput, audioFallback)

    /** Subtitle size chosen in the player (small | medium | large); null = follow the profile's setting from the web app. */
    var subtitleSize: String?
        get() = sp.getString(KEY_SUB_SIZE, null)
        set(v) = sp.edit().apply { if (v == null) remove(KEY_SUB_SIZE) else putString(KEY_SUB_SIZE, v) }.apply()

    /** when the app last asked the server for a newer build (epoch ms; 0 = never) — the ~6 h throttle of the self-updater */
    var lastUpdateCheck: Long
        get() = sp.getLong(KEY_UPDATE_CHECK, 0L)
        set(v) = sp.edit().putLong(KEY_UPDATE_CHECK, v).apply()

    /** live channels: closed captions were switched on (they come back on at the next channel) */
    var liveCaptions: Boolean
        get() = sp.getBoolean(KEY_LIVE_CC, false)
        set(v) = sp.edit().putBoolean(KEY_LIVE_CC, v).apply()

    /** sound adjustments (web: Enhance Dialogue / Reduce Loud Sounds) */
    var fxDialogue: Boolean
        get() = sp.getBoolean(KEY_FX_DIALOGUE, false)
        set(v) = sp.edit().putBoolean(KEY_FX_DIALOGUE, v).apply()

    var fxNight: Boolean
        get() = sp.getBoolean(KEY_FX_NIGHT, false)
        set(v) = sp.edit().putBoolean(KEY_FX_NIGHT, v).apply()

    /** where a channel's own ad window was found last time (core/AdBox.kt `AdGeo` as JSON), so the next break starts in the right place */
    fun adGeo(channel: String): String? = sp.getString(KEY_AD_GEO + channel, null)

    fun setAdGeo(channel: String, json: String) {
        sp.edit().putString(KEY_AD_GEO + channel, json).apply()
    }

    companion object {
        const val DV_BASE = "base"
        const val DV_VS10 = "vs10"
        private const val KEY_DV_DECODER = "dv_decoder"
        private const val KEY_AUDIO_SYNC = "audio_sync_ms"
        private const val KEY_LEAD_IN = "lead_in_ms"
        const val KEY_AD_GEO = "adgeo:"
        const val KEY_LIVE_CC = "live_cc"
        const val KEY_FX_DIALOGUE = "fx_dialogue"
        const val KEY_FX_NIGHT = "fx_night"
        const val KEY_UPDATE_CHECK = "update_check"

        const val KEY_SUB_SIZE = "subtitle_size"
        const val KEY_SERVER = "server"
        const val KEY_TUNNELING = "tunneling"
        const val KEY_AFR = "afr"
        const val KEY_SOUND = "sound_output"
        const val KEY_AUDIO_FALLBACK = "audio_fallback"
        const val KEY_PT_REFUSED = "pt_refused"
        const val KEY_RICH_SINK = "rich_sink"
        const val KEY_DEBUG_PROBE = "debug_probe"
        const val KEY_HOME_SESSION = "home_session"
    }
}
