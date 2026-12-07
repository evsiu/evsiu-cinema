package com.evsiu.cinema.tv

import android.content.Intent
import android.webkit.JavascriptInterface
import com.evsiu.cinema.core.PlaySpec
import com.evsiu.cinema.core.SoundOutput

/**
 * `window.evsiuNative` — the JavaScript bridge the web app (web/src/native/bridge.ts) talks to.
 *
 *   capabilities(): string      MediaCaps JSON (shared/quality/caps.ts shape, cls "generic", + `native` block)
 *   play(specJson): boolean     hand a BFF PlaybackSession to the native Media3 player; false = web plays it itself
 *   version(): string           "<appVersion> (<versionCode>)"
 *   features(): string          comma-separated flags this build supports ("live:1,touch:1,chapters:1"); the web app hands live
 *                               channels over only when "live:1" is present, so an older app keeps playing them in the web player
 *   liveUpdate(json): void      guide refresh / record result for the open live channel (answer to the `guide` / `record` events)
 *   closePlayer(): void         close the native player without events (web took over after a channel zap)
 *   changeServer(): void        forget the server and show the first-run screen
 *   exitApp(): void             leave the app (Back on the profile screen / home root)
 *
 * Events flow back as `window.__evsiuNativeEvent(json)` (see PlayerHub / MainActivity). Only pages from the chosen
 * server are ever loaded into the WebView (MainActivity refuses other origins), so only that app sees this object.
 * Methods run on a WebView binder thread; anything touching UI is posted to the activity.
 */
class NativeBridge(private val activity: MainActivity) {
    companion object {
        /**
         * live: native live HLS (timeshift, Go live, channel up/down); touch: tap/double-tap/scrub gestures; chapters: chapter list panel;
         * livectl: Start over / Record / guide refresh / channel logo (the web app answers through liveUpdate(); it sends `live.ctl` only when
         * this flag is present); cc, pip, sleep, gestures (brightness/volume swipes), fx: native-only, listed for completeness.
         * ads: the owner's own ads on a live channel (cover the channel's own breaks, back to back until they end; no pre-roll, no clock break; the web app sends `ads` in the
         * spec and keeps ad channels in the web player when this flag is absent).
         */
        const val FEATURES = "live:1,touch:1,chapters:1,livectl:1,cc:1,pip:1,sleep:1,gestures:1,fx:1,ads:1,adsvod:1"
    }

    /** the measured caps and the Soundbar audio output they were measured for (the player can change it, or step down by itself) */
    @Volatile
    private var capsJson: Pair<SoundOutput, String>? = null

    @JavascriptInterface
    fun capabilities(): String {
        val prefs = Prefs(activity)
        val out = prefs.effectiveSoundOutput
        capsJson?.let { (o, json) -> if (o == out) return json }
        val json = DeviceProbe.caps(activity, prefs).toJson()
        capsJson = out to json
        return json
    }

    /** HDMI hot-plug / AVR change: the next capabilities() call measures again */
    fun invalidate() {
        capsJson = null
    }

    @JavascriptInterface
    fun play(specJson: String): Boolean {
        val spec = try {
            PlaySpec.parse(specJson)
        } catch (_: IllegalArgumentException) {
            return false
        }
        // the stream must come from the chosen server (the BFF's own /api/stream proxy)
        val base = Prefs(activity).server ?: return false
        if (!com.evsiu.cinema.core.ServerCheck.sameOrigin(base, spec.url)) return false
        activity.runOnUiThread {
            PlayerHub.playing = true
            activity.startActivity(Intent(activity, PlayerActivity::class.java).putExtra(PlayerActivity.EXTRA_SPEC, specJson))
        }
        return true
    }

    @JavascriptInterface
    fun version(): String = "${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})"

    @JavascriptInterface
    fun features(): String = FEATURES

    @JavascriptInterface
    fun closePlayer() {
        activity.runOnUiThread { PlayerHub.closeQuietly?.invoke() }
    }

    /** the web app's answer to a live request (guide refresh, record result): JSON, see core/Live.kt `LiveUpdate` */
    @JavascriptInterface
    fun liveUpdate(json: String) {
        activity.runOnUiThread { PlayerHub.liveUpdate?.invoke(json) }
    }

    @JavascriptInterface
    fun changeServer() {
        activity.runOnUiThread { activity.changeServer() }
    }

    @JavascriptInterface
    fun exitApp() {
        activity.runOnUiThread { activity.finish() }
    }
}
