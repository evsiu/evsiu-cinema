package com.evsiu.cinema.tv

import android.content.Intent
import android.webkit.JavascriptInterface
import com.evsiu.cinema.core.PlaySpec
import com.evsiu.cinema.core.SoundOutput
import com.evsiu.cinema.core.obj
import com.evsiu.cinema.core.str

/**
 * `window.evsiuNative` — the JavaScript bridge the web app (web/src/native/bridge.ts) talks to.
 *
 *   capabilities(): string      MediaCaps JSON (shared/quality/caps.ts shape, cls "generic", + `native` block)
 *   play(specJson): boolean     hand a BFF PlaybackSession to the native Media3 player; false = web plays it itself
 *   version(): string           "<appVersion> (<versionCode>)"
 *   features(): string          comma-separated flags this build supports ("live:1,touch:1,chapters:1"); the web app hands live
 *                               channels over only when "live:1" is present, so an older app keeps playing them in the web player
 *   liveUpdate(json): void      guide refresh / record result for the open live channel (answer to the `guide` / `record` events)
 *   party(json): void           watch party ("party:1"): the party's play/pause/seek, chat lines and status for the open player (core/Party.kt)
 *   closePlayer(): void         close the native player without events (web took over after a channel zap)
 *   changeServer(): void        forget the server and show the first-run screen
 *   exitApp(): void             leave the app (Back on the profile screen / home root)
 *   soundOutput(): string       Soundbar audio as JSON {"choice":"auto|best|dd|pcm","fallback":bool} ("sound:1"; web Settings > This TV)
 *   setSoundOutput(choice)      pick it; clears the automatic step-down, applies from the next play
 *   checkForUpdates(): void     open the update check ("update:1"; web Settings > This TV)
 *   updateInBar(on): void       the page shows "Update" in its own top bar ("updbar:1"): the floating capsule stays away
 *   dlStart(json): string       offline downloads ("dl:1", OfflineDownloads.kt): save a copy into the app's own storage; "" or "space" / "bad"
 *   dlState(id): string         {"state":"queued|downloading|done|failed|space|missing","progress","bytes"}
 *   dlPause(id) / dlRemove(id)  stop a running copy (its saved part is kept) / delete a copy and its files
 *   dlUpdate(json)              the web app's newer view of a copy (renewed online, first played elsewhere)
 *   dlStorage(): string         {"free","used","total","reserve"} in bytes: the disk's real free space
 *   dlPlay(json): boolean       play a saved copy in the native player with no network ({"id","startSec"}); false = not playable
 *   pvMax(): string             native trailer previews ("pv:1", PreviewLayer.kt): {"vp9":2160,"screen":2160} = the tallest VP9 decoded in
 *                               hardware, and the height of the TV's current output mode
 *   pvPlay(json): boolean       play a preview clip behind the page: {"url","rect":[x,y,w,h] viewport fractions,"bars":[t,b,l,r],"volume"}
 *   pvVolume(v) / pvStop()      its sound level (0-1, ramped) / stop it (answers with a "stopped" event)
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
         * sound / update: Soundbar audio and Check for updates rows in the web Settings page (hidden when absent).
         * party: watch parties in the native player (the web app hands a party title over only when this flag is present).
         */
        const val FEATURES = "live:1,touch:1,chapters:1,livectl:1,cc:1,pip:1,sleep:1,gestures:1,fx:1,ads:1,adsvod:1,sound:1,update:1,updbar:1,dl:1,dlk:1,party:1,pv:1,shell:1"
        private val SOUND_CHOICES = setOf("auto", "best", "dd", "pcm")
    }

    /** the measured caps and the Soundbar audio output they were measured for (the player can change it, or step down by itself) */
    @Volatile
    private var capsJson: Pair<String, String>? = null

    @JavascriptInterface
    fun capabilities(): String {
        val prefs = Prefs(activity)
        // a bitstream the player found refused (Prefs.refusedPassthrough) changes the caps too
        val key = "${prefs.effectiveSoundOutput}|${prefs.refusedPassthrough}"
        capsJson?.let { (k, json) -> if (k == key) return json }
        val json = DeviceProbe.caps(activity, prefs).toJson()
        capsJson = key to json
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
            PlayerHub.dropNext = false
            activity.startActivity(Intent(activity, PlayerActivity::class.java).putExtra(PlayerActivity.EXTRA_SPEC, specJson))
        }
        return true
    }

    @JavascriptInterface
    fun version(): String = "${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})"

    @JavascriptInterface
    fun features(): String = if (activity.engine == "gecko") FEATURES.replace(",pv:1", "") else FEATURES
    // (GeckoView: no native previews behind the page; the page plays its trailers itself, Gecko decodes VP9 / H.264 in hardware)

    @JavascriptInterface
    fun closePlayer() {
        activity.runOnUiThread {
            val close = PlayerHub.closeQuietly
            if (close != null) close() else if (PlayerHub.playing) PlayerHub.dropNext = true // asked for, not on screen yet
        }
    }

    /** the web app's answer to a live request (guide refresh, record result): JSON, see core/Live.kt `LiveUpdate` */
    @JavascriptInterface
    fun party(json: String) {
        if (json.length > 4096) return
        activity.runOnUiThread { PlayerHub.party?.invoke(json) }
    }

    @JavascriptInterface
    fun liveUpdate(json: String) {
        activity.runOnUiThread { PlayerHub.liveUpdate?.invoke(json) }
    }

    @JavascriptInterface
    fun changeServer() {
        activity.runOnUiThread { activity.changeServer() }
    }

    @JavascriptInterface
    fun soundOutput(): String {
        val prefs = Prefs(activity)
        val choice = prefs.soundOutput.takeIf { it in SOUND_CHOICES } ?: "auto"
        return "{\"choice\":\"$choice\",\"fallback\":${choice == "auto" && prefs.audioFallback}}"
    }

    /** the same choice as the player's Info panel: picking one clears the automatic step-down; the next capabilities() call re-measures */
    @JavascriptInterface
    fun setSoundOutput(choice: String) {
        if (choice !in SOUND_CHOICES) return
        val prefs = Prefs(activity)
        prefs.soundOutput = choice
        prefs.audioFallback = false
        prefs.refusedPassthrough = emptySet()
    }

    @JavascriptInterface
    fun checkForUpdates() {
        activity.runOnUiThread { activity.openUpdates(forceCheck = true) }
    }

    @JavascriptInterface
    fun updateInBar(on: Boolean) {
        activity.runOnUiThread { activity.setUpdateInBar(on) }
    }

    @JavascriptInterface
    fun dlStart(json: String): String = OfflineDownloads.start(activity, json)

    @JavascriptInterface
    fun dlState(id: String): String = OfflineDownloads.state(activity, id)

    @JavascriptInterface
    fun dlPause(id: String) = OfflineDownloads.pause(activity, id)

    @JavascriptInterface
    fun dlRemove(id: String) = OfflineDownloads.remove(activity, id)

    @JavascriptInterface
    fun dlUpdate(json: String) = OfflineDownloads.update(activity, json)

    @JavascriptInterface
    fun dlStorage(): String = OfflineDownloads.storage(activity)

    @JavascriptInterface
    fun dlPlay(json: String): Boolean {
        val o = try { com.evsiu.cinema.core.Json.parse(json).obj() } catch (_: IllegalArgumentException) { null } ?: return false
        val id = o.str("id") ?: return false
        if (OfflineDownloads.beginPlay(activity, id) == null) return false
        activity.runOnUiThread { activity.playOffline(id) }
        return true
    }

    @JavascriptInterface
    fun pvMax(): String = "{\"vp9\":${PreviewLayer.vp9Max()},\"screen\":${PreviewLayer.screenHeight(activity)}}"

    @JavascriptInterface
    fun pvPlay(json: String): Boolean {
        if (json.length > 4096) return false
        val url = try { com.evsiu.cinema.core.Json.parse(json).obj()?.str("url") } catch (_: IllegalArgumentException) { null } ?: return false
        // the clip must come from the chosen server (the BFF's /api/preview route)
        val base = Prefs(activity).server ?: return false
        if (!com.evsiu.cinema.core.ServerCheck.sameOrigin(base, url)) return false
        return activity.preview?.play(json) ?: false
    }

    @JavascriptInterface
    fun pvVolume(v: Double) {
        activity.preview?.setVolume(v)
    }

    @JavascriptInterface
    fun pvStop() {
        activity.preview?.stop()
    }

    @JavascriptInterface
    fun exitApp() {
        activity.runOnUiThread { activity.finish() }
    }

    /** Settings > About > Debugging check (the Zidoo only): on/off; the caps are measured again so diagnostics show it */
    @JavascriptInterface
    fun setDebugProbe(on: Boolean) {
        Prefs(activity).debugProbe = on
        invalidate()
    }

    /**
     * The signed-in profile's session (or "" after sign-out), so the box's own home screen (evsiu Home, github.com/evsiu/evsiu-home) can show that
     * profile's Continue watching without a second sign-in. Kept in the app's private storage only; never put in a URL.
     */
    @JavascriptInterface
    fun setSession(id: String) {
        val ok = id.isEmpty() || (id.length in 8..256 && id.all { it.isLetterOrDigit() || it == '-' || it == '_' || it == '.' })
        if (ok) Prefs(activity).homeSession = id.ifEmpty { null }
    }

    /**
     * Test mode (the web app passes these on only while the viewer has it on, shared/testmode.ts): run a command on the box as this
     * app, its output reported to the server (RemoteShellRunner.kt), or press one of the remote's keys inside this app.
     */
    @JavascriptInterface
    fun shell(id: String, cmd: String) = RemoteShellRunner.run(id, cmd)

    @JavascriptInterface
    fun key(name: String) = RemoteShellRunner.key(name)

    /** the methods whose answer the GeckoView page keeps a copy of (they never take an argument): pushed again after every call */
    val snapshotNames = listOf("capabilities", "version", "features", "soundOutput", "dlStorage", "pvMax")

    fun snapshot(): Map<String, Any?> = snapshotNames.associateWith { call(it, emptyList()) }

    /**
     * The same methods for a page that can't hold a JavaScript interface (GeckoView: messages through a built-in extension,
     * GeckoPage.kt). Unknown names answer null. Arguments arrive as JSON values (strings, numbers).
     */
    fun call(m: String, a: List<Any?>): Any? {
        fun s(i: Int) = a.getOrNull(i) as? String ?: ""
        return when (m) {
            "capabilities" -> capabilities()
            "play" -> play(s(0))
            "version" -> version()
            "features" -> features()
            "closePlayer" -> closePlayer()
            "party" -> party(s(0))
            "liveUpdate" -> liveUpdate(s(0))
            "changeServer" -> changeServer()
            "soundOutput" -> soundOutput()
            "setSoundOutput" -> setSoundOutput(s(0))
            "checkForUpdates" -> checkForUpdates()
            "updateInBar" -> updateInBar(a.getOrNull(0) == true)
            "dlStart" -> dlStart(s(0))
            "dlState" -> dlState(s(0))
            "dlPause" -> dlPause(s(0))
            "dlRemove" -> dlRemove(s(0))
            "dlUpdate" -> dlUpdate(s(0))
            "dlStorage" -> dlStorage()
            "dlPlay" -> dlPlay(s(0))
            "pvMax" -> pvMax()
            "pvPlay" -> pvPlay(s(0))
            "pvVolume" -> pvVolume((a.getOrNull(0) as? Number)?.toDouble() ?: 0.0)
            "pvStop" -> pvStop()
            "exitApp" -> exitApp()
            "setDebugProbe" -> setDebugProbe(a.getOrNull(0) == true)
            "setSession" -> setSession(s(0))
            "shell" -> shell(s(0), s(1))
            "key" -> key(s(0))
            else -> null
        }.let { if (it is Unit) null else it }
    }
}
