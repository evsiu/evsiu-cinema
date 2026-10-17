package com.evsiu.cinema.tv

import android.content.Intent
import android.webkit.JavascriptInterface
import com.evsiu.cinema.core.PlaySpec

/**
 * `window.evsiuNative` — the JavaScript bridge the web app (web/src/native/bridge.ts) talks to.
 *
 *   capabilities(): string      MediaCaps JSON (shared/quality/caps.ts shape, cls "generic", + `native` block)
 *   play(specJson): boolean     hand a BFF PlaybackSession to the native Media3 player; false = web plays it itself
 *   version(): string           "<appVersion> (<versionCode>)"
 *   changeServer(): void        forget the server and show the first-run screen
 *   exitApp(): void             leave the app (Back on the profile screen / home root)
 *
 * Events flow back as `window.__evsiuNativeEvent(json)` (see PlayerHub / MainActivity). Only pages from the chosen
 * server are ever loaded into the WebView (MainActivity refuses other origins), so only that app sees this object.
 * Methods run on a WebView binder thread; anything touching UI is posted to the activity.
 */
class NativeBridge(private val activity: MainActivity) {
    @Volatile
    private var capsJson: String? = null

    @JavascriptInterface
    fun capabilities(): String {
        capsJson?.let { return it }
        val json = DeviceProbe.caps(activity, Prefs(activity)).toJson()
        capsJson = json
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
    fun changeServer() {
        activity.runOnUiThread { activity.changeServer() }
    }

    @JavascriptInterface
    fun exitApp() {
        activity.runOnUiThread { activity.finish() }
    }
}
