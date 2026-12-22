package com.evsiu.cinema.tv

import android.app.Activity
import android.graphics.Color
import android.os.Bundle
import android.util.Log
import android.view.View
import android.view.ViewGroup
import com.evsiu.cinema.core.PageRescue
import com.evsiu.cinema.core.ServerCheck
import com.evsiu.cinema.core.VoiceLink
import org.json.JSONArray
import org.json.JSONObject
import org.mozilla.geckoview.AllowOrDeny
import org.mozilla.geckoview.GeckoResult
import org.mozilla.geckoview.GeckoRuntime
import org.mozilla.geckoview.GeckoRuntimeSettings
import org.mozilla.geckoview.GeckoSession
import org.mozilla.geckoview.GeckoSessionSettings
import org.mozilla.geckoview.GeckoView
import org.mozilla.geckoview.WebExtension
import org.mozilla.geckoview.WebRequestError
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

/**
 * The web UI in GeckoView (the gecko build). GeckoView has no JavaScript interface, so `window.evsiuNative` is made by a built-in
 * extension's content script (assets/evsiu-bridge/bridge.js) that talks to [NativeBridge] over a message port:
 *  - calls go native as {t:"call", m, a}; their answers come back as {t:"ret", k, v} and are kept by the script, so the page's
 *    synchronous getters (capabilities(), soundOutput(), dlState(id) ...) answer from that copy (pushed on connect and after every
 *    call, so the first capabilities() of a page already has the real one: bridge.ts waits for `ready()` before measuring);
 *  - script runs from here (events, viewport, Back) go as {t:"eval", id, js}; the answer comes back as {t:"evalr", id, v}.
 * Only pages of the chosen server load; the port of any other origin is ignored.
 */
class GeckoPage(
    private val activity: Activity,
    container: ViewGroup,
    private val host: PageHost,
    private val bridge: NativeBridge,
) : Page {
    override val engine = "gecko"
    private val gv = GeckoView(activity)
    private val session: GeckoSession
    override val view: View get() = gv
    override var url: String? = null
        private set

    /** the last page that can be opened again (a play page can't: it would start the film again), for [save] */
    private var lastPath: String? = null

    private var port: WebExtension.Port? = null
    /** script runs waiting for the page's port (the page is loading) */
    private val queued = ArrayList<JSONObject>()
    private val waiting = HashMap<Int, (String) -> Unit>()
    private val nextId = AtomicInteger(1)
    /** a document is on its way in (its bridge may not be connected yet) */
    override var loading = false
        private set
    private val io = Executors.newSingleThreadExecutor()
    /** this page has been put away: the engine can still hand over a message that was on its way */
    @Volatile
    private var closed = false

    /** run on the bridge's thread; a page that is put away does nothing (a late message crashed the app, 22 Dec 2026) */
    private fun work(block: () -> Unit) {
        if (closed) return
        try {
            io.execute(block)
        } catch (_: java.util.concurrent.RejectedExecutionException) {
            // put away between the check and here
        }
    }

    private val delegate = object : WebExtension.MessageDelegate {
        override fun onConnect(p: WebExtension.Port) {
            if (closed || !ServerCheck.sameOrigin(host.base, p.sender.url)) {
                p.disconnect()
                return
            }
            port = p
            p.setDelegate(object : WebExtension.PortDelegate {
                override fun onPortMessage(message: Any, port: WebExtension.Port) {
                    onMessage(message as? JSONObject ?: return)
                }
                override fun onDisconnect(dropped: WebExtension.Port) {
                    if (port === dropped) port = null
                }
            })
            pushSnapshot()
            synchronized(queued) {
                queued.forEach { p.postMessage(it) }
                queued.clear()
            }
        }
    }

    init {
        val r = runtime(activity)
        session = GeckoSession(
            GeckoSessionSettings.Builder()
                .usePrivateMode(false)
                .useTrackingProtection(false)
                .viewportMode(GeckoSessionSettings.VIEWPORT_MODE_MOBILE)
                .userAgentMode(GeckoSessionSettings.USER_AGENT_MODE_MOBILE)
                // the web app's TV detection reads the app name, the glass choice the model (Gecko's own UA names none); ?layout=tv (MainActivity) picks the 10-foot layout
                .userAgentOverride("${GeckoSession.getDefaultUserAgent()} evsiuCinemaTV/${BuildConfig.VERSION_NAME} evsiuModel/${(android.os.Build.MODEL ?: "").replace(' ', '_')}")
                .build(),
        )
        session.navigationDelegate = object : GeckoSession.NavigationDelegate {
            override fun onLoadRequest(session: GeckoSession, request: GeckoSession.NavigationDelegate.LoadRequest): GeckoResult<AllowOrDeny> =
                // links out (TMDB, attribution ...) can't open on a TV; never another origin with the bridge
                GeckoResult.fromValue(if (ServerCheck.sameOrigin(host.base, request.uri)) AllowOrDeny.ALLOW else AllowOrDeny.DENY)

            override fun onLocationChange(session: GeckoSession, url: String?, perms: MutableList<GeckoSession.PermissionDelegate.ContentPermission>, hasUserGesture: Boolean) {
                this@GeckoPage.url = url
                PageRescue.path(host.base, url)?.let { lastPath = it }
            }

            override fun onLoadError(session: GeckoSession, uri: String?, error: WebRequestError): GeckoResult<String>? {
                host.onPageError("Gecko ${error.code}")
                return null
            }
        }
        session.progressDelegate = object : GeckoSession.ProgressDelegate {
            override fun onPageStart(session: GeckoSession, url: String) {
                loading = true
            }

            override fun onPageStop(session: GeckoSession, success: Boolean) {
                loading = false
                if (!success) return
                eval(PageScripts.VIEWPORT_JS)
                url?.let { host.onPageShown(it) }
            }
        }
        session.contentDelegate = object : GeckoSession.ContentDelegate {
            override fun onCrash(session: GeckoSession) = host.onPageGone()
            override fun onKill(session: GeckoSession) = host.onPageGone()
        }
        session.permissionDelegate = object : GeckoSession.PermissionDelegate {
            // trailers and previews start with sound, like the web view (mediaPlaybackRequiresUserGesture = false)
            override fun onContentPermissionRequest(session: GeckoSession, perm: GeckoSession.PermissionDelegate.ContentPermission): GeckoResult<Int> =
                GeckoResult.fromValue(
                    when (perm.permission) {
                        GeckoSession.PermissionDelegate.PERMISSION_AUTOPLAY_AUDIBLE,
                        GeckoSession.PermissionDelegate.PERMISSION_AUTOPLAY_INAUDIBLE,
                        GeckoSession.PermissionDelegate.PERMISSION_MEDIA_KEY_SYSTEM_ACCESS,
                        -> GeckoSession.PermissionDelegate.ContentPermission.VALUE_ALLOW
                        else -> GeckoSession.PermissionDelegate.ContentPermission.VALUE_DENY
                    },
                )
        }
        session.open(r)
        gv.setSession(session)
        gv.coverUntilFirstPaint(activity.getColor(R.color.bg))
        gv.isFocusable = true
        gv.isFocusableInTouchMode = true
        container.addView(gv, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        setSeeThrough(false)
        ext?.let { attach(it) }
    }

    private fun attach(e: WebExtension) {
        session.webExtensionController.setMessageDelegate(e, delegate, "evsiu")
    }

    private fun onMessage(o: JSONObject) {
        if (closed) return
        when (o.optString("t")) {
            "call" -> {
                val m = o.optString("m")
                val args = o.optJSONArray("a") ?: JSONArray()
                val a = (0 until args.length()).map { args.opt(it) }
                work {
                    val v = try {
                        bridge.call(m, a)
                    } catch (e: RuntimeException) {
                        Log.w("EvsiuGecko", "bridge $m", e)
                        null
                    }
                    // the script told the page "accepted" without waiting (bridge.js OPTIMISTIC): a refused play must not leave its loading screen up
                    if (m == "play" && v != true) eval("window.__evsiuNativeGone&&window.__evsiuNativeGone('refused')")
                    val key = if (m == "dlState") "dlState|${a.firstOrNull()}" else m
                    send(JSONObject().put("t", "ret").put("k", key).put("v", v ?: JSONObject.NULL))
                    // anything but a read can change what the getters answer (Soundbar audio → caps, a download → storage)
                    if (m !in bridge.snapshotNames && m != "dlState") pushSnapshot()
                }
            }
            "evalr" -> {
                val cb = synchronized(waiting) { waiting.remove(o.optInt("id")) }
                cb?.let { c -> activity.runOnUiThread { c(o.opt("v")?.toString() ?: "null") } }
            }
        }
    }

    override fun refreshBridge() = pushSnapshot()

    private fun pushSnapshot() = work {
        val snap = JSONObject()
        for ((k, v) in bridge.snapshot()) snap.put(k, v ?: JSONObject.NULL)
        send(JSONObject().put("t", "snap").put("v", snap))
    }

    private fun send(o: JSONObject) {
        activity.runOnUiThread {
            if (closed) return@runOnUiThread
            val p = port
            if (p != null) p.postMessage(o) else synchronized(queued) { if (o.optString("t") == "eval") queued += o }
        }
    }

    override fun load(url: String) {
        this.url = url
        // the bridge extension first (the page's first call needs it); a slow first start still loads
        val e = ext
        if (e != null) {
            session.loadUri(url)
        } else {
            extReady(activity).accept({ x ->
                x?.let { attach(it) }
                session.loadUri(url)
            }, { err ->
                Log.w("EvsiuGecko", "bridge extension", err)
                session.loadUri(url)
            })
        }
        loading = true
        gv.requestFocus()
        session.setFocused(true)
    }

    override fun reload() = session.reload()

    override fun eval(js: String, done: ((String) -> Unit)?) {
        val id = nextId.getAndIncrement()
        if (done != null) synchronized(waiting) { waiting[id] = done }
        send(JSONObject().put("t", "eval").put("id", id).put("js", js))
    }

    // every player event takes the bridge's thread, so one that waits for fresh answers can't be overtaken by the next
    override fun event(js: String, refresh: Boolean) {
        if (refresh) pushSnapshot()
        work { eval(js) }
    }

    override fun menu(repeat: Boolean): Boolean {
        eval(PageScripts.menuJs(repeat))
        return true
    }

    override fun setSeeThrough(on: Boolean) {
        session.compositorController.clearColor = if (on) Color.TRANSPARENT else activity.getColor(R.color.bg)
    }

    override fun back() = eval(PageScripts.PAGE_BACK_JS)

    override fun resume() {
        // the box puts its views away behind another app: Gecko only draws for a view that holds its session
        if (gv.session == null) gv.setSession(session)
        session.setActive(true)
        session.setFocused(true)
    }

    override fun pause() = session.setActive(false)

    override fun destroy() {
        closed = true
        io.shutdownNow()
        port = null
        gv.releaseSession()
        session.close()
    }

    // GeckoView's own session state is not used (it would bring back a play page): the page's address is enough, the web app keeps the rest
    override fun save(out: Bundle) {
        lastPath?.let { out.putString(STATE_PATH, it) }
    }

    override fun restore(state: Bundle): Boolean {
        val path = state.getString(STATE_PATH) ?: return false
        lastPath = path
        Log.i("EvsiuPage", "restore: $path") // read by emulator-smoke.sh
        load(host.base + VoiceLink.withTvLayout(path))
        return true
    }

    private companion object {
        const val STATE_PATH = "evsiu.path"

        @Volatile
        private var rt: GeckoRuntime? = null
        @Volatile
        var ext: WebExtension? = null
        private var extLoad: GeckoResult<WebExtension>? = null

        /** one engine per app process (GeckoRuntime is a singleton) */
        fun runtime(a: Activity): GeckoRuntime = rt ?: synchronized(this) {
            rt ?: GeckoRuntime.create(
                a.applicationContext,
                GeckoRuntimeSettings.Builder()
                    .also { b -> prefsFile(a)?.let { b.configFilePath(it) } }
                    .remoteDebuggingEnabled(BuildConfig.DEBUG)
                    .consoleOutput(BuildConfig.DEBUG)
                    .javaScriptEnabled(true)
                    .preferredColorScheme(GeckoRuntimeSettings.COLOR_SCHEME_DARK)
                    // the TV layout is 1920 CSS px wide. Left to the box's own density (3.0 on the Zidoo) Gecko laid out 1920 px at
                    // devicePixelRatio 3 and zoomed the result down to fit: every layer, blur and video frame was painted for a
                    // 5760 px wide page (frameP95 133 ms, 20 Dec 2026). The density that makes 1920 CSS px fill the screen exactly:
                    // 1.0 on a 1080p UI, 2.0 on a 4K UI (full sharpness, nothing painted twice).
                    .displayDensityOverride(cssDensity(a))
                    .build(),
            ).also { rt = it }
        }

        /**
         * Engine preferences GeckoView has no setter for:
         * - trailers may start with sound without a click (a remote's arrow keys don't count as one, so previews stayed silent);
         * - no frozen copy of a page is kept on leaving it (one came back with a dead bridge: Back did nothing).
         */
        private fun prefsFile(a: Activity): String? = try {
            java.io.File(a.filesDir, "gecko-prefs.yaml").apply {
                writeText(
                    "prefs:\n" +
                        "  media.autoplay.default: 0\n" +
                        "  media.autoplay.blocking_policy: 0\n" +
                        "  media.geckoview.autoplay.request: false\n" +
                        "  browser.sessionhistory.max_total_viewers: 0\n",
                )
            }.absolutePath
        } catch (e: java.io.IOException) {
            Log.w("EvsiuGecko", "prefs", e)
            null
        }

        /** device pixels per CSS px for a 1920-wide layout on this screen */
        fun cssDensity(a: Activity): Float {
            val m = a.resources.displayMetrics
            return (maxOf(m.widthPixels, m.heightPixels) / 1920f).coerceIn(0.5f, 4f)
        }

        fun extReady(a: Activity): GeckoResult<WebExtension> = synchronized(this) {
            extLoad ?: runtime(a).webExtensionController
                .ensureBuiltIn("resource://android/assets/evsiu-bridge/", "bridge@evsiu.com")
                .map { e -> ext = e; e }
                .also { extLoad = it }
        }
    }
}
