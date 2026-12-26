package com.evsiu.cinema.tv

import android.annotation.SuppressLint
import android.app.AlertDialog
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.view.KeyEvent
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import com.evsiu.cinema.core.AppUpdate
import com.evsiu.cinema.core.WebViewFloor
import com.evsiu.cinema.core.CapabilityMapper
import com.evsiu.cinema.core.Json
import com.evsiu.cinema.core.VoiceLink
import com.evsiu.cinema.core.playSpecJson

/**
 * Hosts the evsiu Media web UI (served by the BFF on the LAN) in a [Page] (the system WebView, or the bundled GeckoView in the
 * "gecko" build on boxes whose web view is too old) — the same React app the browser and the
 * Samsung TV run — and exposes `window.evsiuNative` so playback goes to the native Media3 player.
 *
 * - The WebView only loads the server chosen on first run; any other origin is refused (the bridge stays private).
 * - The page is laid out at 1920 CSS px wide (the web app's 10-foot layout), whatever the box's UI density.
 * - Back: on the profile picker it leaves the app; elsewhere it becomes an Escape key for the web app's own back stack.
 * - While the native player is in front the WebView keeps running JavaScript, so progress events reach the BFF.
 */
class MainActivity : TvActivity(), PageHost {
    private lateinit var page: Page
    private lateinit var offline: View
    private lateinit var updatePill: Button
    private var updateDialog: UpdateDialog? = null
    private lateinit var prefs: Prefs
    /** the old-web-view notice shows once per app start */
    private var webViewWarned = false
    private var bridge: NativeBridge? = null
    /** native trailer previews behind the page ("pv:1") */
    var preview: PreviewLayer? = null
    /** tests: the see-through page also drops its dark colour-scheme (emulator-smoke.sh A/B) */
    private var pvCss = false
        private set
    override var base: String = ""
        private set
    private var lastBack = 0L
    private var lastBackPath = ""

    /** a voice / deep-link request that arrived before the page was ready (cold start): the first load opens it */
    private var pendingPath: String? = null
    private val events: (String) -> Unit = { json -> deliver(json) }

    /** the page shows the offer in its top bar (web TabBar.tsx): the capsule floated over the gear and the profile picture there */
    private var updateInBar = false

    fun setUpdateInBar(on: Boolean) {
        updateInBar = on
        updateState(Updater.state)
    }

    /** "Update available (vX)": a small capsule over a page that has no place for it (an older server's); Menu or a tap opens it */
    private val updateState: (Updater.State) -> Unit = { s ->
        if (::updatePill.isInitialized) {
            val offer = (s as? Updater.State.Available)?.info
            updatePill.visibility = if (offer != null && !updateInBar) View.VISIBLE else View.GONE
            if (offer != null) {
                val v = AppUpdate.offeredVersion(offer.versionName, BuildConfig.VERSION_NAME)
                updatePill.text = if (v.isEmpty()) getString(R.string.update_pill_plain) else getString(R.string.update_pill, v)
            }
        }
    }

    /** HDMI hot-plug (TV / soundbar / AVR changed): capabilities must be measured again */
    private val hdmi = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            remeasure()
            ui.postDelayed({ remeasure() }, 2_000) // the audio service lists the new sink's formats a moment after the plug
        }
        private fun remeasure() {
            bridge?.invalidate()
            if (::page.isInitialized) page.refreshBridge()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        LauncherAlias.apply(this)
        prefs = Prefs(this)
        val appCtx = applicationContext
        DiagSender.start(appCtx) { Prefs(appCtx).let { p -> p.server?.let { it to p.homeSession } } } // DiagSender.kt: logs, crashes, freezes to the server
        SpotSender.flush(appCtx) // a place an earlier run could not save (SpotSender.kt)
        val server = prefs.server
        if (server == null) {
            startActivity(Intent(this, SetupActivity::class.java))
            finish()
            return
        }
        base = server
        setContentView(R.layout.activity_main)
        offline = findViewById(R.id.offline)
        findViewById<Button>(R.id.retry).setOnClickListener { wait.reset(); reopen() }
        findViewById<Button>(R.id.change_server).setOnClickListener { changeServer() }
        updatePill = findViewById(R.id.update_pill)
        updatePill.setOnClickListener { openUpdates() }
        Updater.addListener(updateState)
        preview = PreviewLayer(this, findViewById(R.id.preview_layer)) { json -> previewEvent(json) }
        intent?.getStringExtra(EXTRA_PV_VIEW)?.let { v -> preview?.texture = v == "texture" }
        val b = NativeBridge(this)
        bridge = b
        page = Engines.create(this, findViewById(R.id.page_host), this, b, pageBack)
        PlayerHub.attach(events)
        registerHdmiReceiver()
        // saved copies whose time is up are deleted on start (and any download the app was closed in the middle of carries on)
        Thread { try { OfflineDownloads.sweep(this) } catch (_: RuntimeException) { /* next start */ } }.start()
        // a rebuild (the page's engine died) keeps the intent it was opened with: following it again would start that film a second time
        // (nor when the app is picked from the recent apps: Android hands it the link of last time)
        val again = (intent?.flags ?: 0) and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0
        pendingPath = if (savedInstanceState == null && !again) voicePath(intent)?.let { VoiceLink.linked(it) } else null
        // restoreState answers null when it had nothing usable (a big back stack is dropped): load fresh instead of a blank screen
        if (savedInstanceState == null || pendingPath != null || !page.restore(savedInstanceState)) load() else watchPage(LOAD_CHECK_MS)
    }

    // ACTION_HDMI_AUDIO_PLUG is a protected system broadcast; the exported/not-exported flag only exists on API 33+
    @SuppressLint("UnspecifiedRegisterReceiverFlag")
    private fun registerHdmiReceiver() {
        val filter = IntentFilter(AudioManager.ACTION_HDMI_AUDIO_PLUG)
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(hdmi, filter, Context.RECEIVER_NOT_EXPORTED) else registerReceiver(hdmi, filter)
    }

    /** which engine draws the page ("webview" | "gecko"): diagnostics, and the bridge's feature list */
    val engine: String get() = if (::page.isInitialized) page.engine else "webview"

    override fun onPageShown(url: String) {
        if (pvCss) page.eval(PV_CSS_JS)
    }

    override fun onPageError(description: String) {
        showOffline("${getString(R.string.offline_body)} ($description)")
        ui.removeCallbacks(serverLook)
        ui.postDelayed(serverLook, wait.failed())
    }

    // ---------------------------------------------------------------- the server is away: open the page as soon as it is back

    private val wait = com.evsiu.cinema.core.ServerWait()
    private var looking = false

    /** the page that could not be loaded (a voice search or an evsiu:// link keeps its target) */
    private var lastPath = "/"

    private val serverLook = Runnable { lookForServer() }

    private fun lookForServer() {
        if (!front || looking || isFinishing || offline.visibility != View.VISIBLE) return
        looking = true
        askServer { up ->
            looking = false
            if (!front || isFinishing || isDestroyed || offline.visibility != View.VISIBLE) return@askServer
            if (up) {
                android.util.Log.i("EvsiuPage", "server is back") // read by emulator-smoke.sh
                wait.reopened()
                reopen()
            } else {
                ui.postDelayed(serverLook, wait.next())
            }
        }
    }

    /** does the server itself answer? [done] is called on the main thread, within about 8 s */
    private fun askServer(done: (Boolean) -> Unit) {
        val url = "$base/healthz"
        Thread {
            var conn: java.net.HttpURLConnection? = null
            val up = try {
                conn = (java.net.URL(url).openConnection() as java.net.HttpURLConnection).apply {
                    connectTimeout = 4_000
                    readTimeout = 4_000
                    useCaches = false
                    instanceFollowRedirects = false
                    setRequestProperty("Connection", "close")
                }
                com.evsiu.cinema.core.ServerWait.up(conn.responseCode)
            } catch (_: Exception) {
                false
            } finally {
                conn?.disconnect()
            }
            ui.post { done(up) }
        }.start()
    }

    /** counts the loads: an answer about an earlier one says nothing about this one */
    private var loads = 0

    /**
     * The page shows nothing. A server that takes the connection and never answers (a PC back from sleep, a full disk) gives the page no
     * error, only a black screen for minutes (a friend's Android TV, 26 Dec 2026): say so, and open the page when it answers again.
     */
    private fun ifServerSilent(otherwise: () -> Unit) {
        val asked = loads
        askServer { up ->
            if (!front || isFinishing || isDestroyed || asked != loads || offline.visibility == View.VISIBLE) return@askServer
            if (up) return@askServer otherwise()
            android.util.Log.i("EvsiuPage", "server is silent") // read by emulator-smoke.sh
            onPageError(getString(R.string.offline_silent))
        }
    }

    /** some seconds into a load: nothing drawn yet, is it the server? (A slow page of a server that answers is left alone.) */
    private val silentCheck = Runnable {
        if (!front || !::page.isInitialized || offline.visibility == View.VISIBLE) return@Runnable
        askPage(DRAWN_JS, 2_000) { v ->
            val verdict = com.evsiu.cinema.core.PageRescue.verdict(v)
            if (verdict == com.evsiu.cinema.core.PageRescue.EMPTY || verdict == com.evsiu.cinema.core.PageRescue.SILENT) ifServerSilent {}
        }
    }

    private fun reopen() {
        // (a page that reloaded itself during the outage was not opened by load(): its own address then)
        pendingPath = pendingPath ?: lastPath.takeIf { it != "/" } ?: com.evsiu.cinema.core.PageRescue.path(base, page.url)
        load()
    }

    override fun onPageGone() {
        // the same page again; one that took its engine down twice within a minute is not opened a third time (Home instead)
        val now = SystemClock.uptimeMillis()
        rebuild(keepPage = lastGone == 0L || now - lastGone > 60_000)
        lastGone = now
    }

    private var keepPage = true

    private fun rebuild(keepPage: Boolean) {
        this.keepPage = keepPage
        recreate()
    }

    private fun load() {
        // a system web view older than the web UI needs draws every screen with broken spacing: say how to update it (core/WebViewFloor.kt).
        // A notice, not a wall: a box with no way to update still gets the app (and the TV-emulator smoke runs on an old image).
        val wv = DeviceProbe.webViewVersion()
        if (page.engine == "webview" && WebViewFloor.tooOld(wv) && !webViewWarned) {
            webViewWarned = true
            android.widget.Toast.makeText(this, getString(R.string.webview_old_title) + "\n" + getString(R.string.webview_old_body, wv), android.widget.Toast.LENGTH_LONG).show()
        }
        offline.visibility = View.GONE
        page.view.visibility = View.VISIBLE
        // ?layout=tv: the web app remembers it, so Google TV / Shield (whose UA it doesn't know) get the 10-foot layout
        val path = pendingPath ?: "/"
        pendingPath = null
        lastPath = path
        loads++
        ui.removeCallbacks(serverLook)
        page.load(base + VoiceLink.withTvLayout(path))
        watchPage(LOAD_CHECK_MS)
    }

    // ---------------------------------------------------------------- never stuck (21 Dec 2026: "i have to turn the whole device off")

    private val ui = android.os.Handler(android.os.Looper.getMainLooper())
    private var front = false
    private var rescues = 0
    private var lastRescue = 0L

    /** the page did not answer: open it again; when that did not help within a minute, build the engine's page anew */
    private fun rescue(why: String) {
        if (!front || isFinishing || offline.visibility == View.VISIBLE) return
        val now = SystemClock.uptimeMillis()
        rescues = if (now - lastRescue < 60_000) rescues + 1 else 1
        lastRescue = now
        android.util.Log.w("EvsiuPage", "rescue: $why")
        DiagSender.send(com.evsiu.cinema.core.Diag.KIND_NOTE, linkedMapOf("note" to "page rescue", "why" to why, "url" to page.url, "loading" to page.loading, "try" to rescues))
        if (rescues >= 2) return rebuild(keepPage = false)
        // back to the page that was open, not Home (a play page would start the film again)
        pendingPath = pendingPath ?: com.evsiu.cinema.core.PageRescue.path(base, page.url)
        load()
    }

    /** a moment after a load or a return to the app: the page must have drawn something */
    private val pageCheck = Runnable {
        if (!front || !::page.isInitialized || offline.visibility == View.VISIBLE) return@Runnable
        askPage(DRAWN_JS, 4_000) { v ->
            val verdict = com.evsiu.cinema.core.PageRescue.verdict(v)
            android.util.Log.i("EvsiuPage", "check: $verdict") // read by emulator-smoke.sh
            when (verdict) {
                com.evsiu.cinema.core.PageRescue.FINE -> wait.reset()
                // the page is alive but could not run the check: that says nothing about what it shows, so it is never reloaded for it
                com.evsiu.cinema.core.PageRescue.UNKNOWN -> DiagSender.send(com.evsiu.cinema.core.Diag.KIND_NOTE, linkedMapOf("note" to "page check", "answer" to v?.take(80), "url" to page.url))
                else -> ifServerSilent { rescue(verdict) }
            }
        }
    }

    private fun watchPage(afterMs: Long) {
        ui.removeCallbacks(pageCheck)
        ui.removeCallbacks(silentCheck)
        ui.postDelayed(pageCheck, afterMs)
        if (afterMs > SILENT_CHECK_MS) ui.postDelayed(silentCheck, SILENT_CHECK_MS)
    }

    /** run [js]; [done] gets its answer, or null when the page did not give one within [withinMs] */
    private fun askPage(js: String, withinMs: Long, done: (String?) -> Unit) {
        var answered = false
        val late = Runnable { if (!answered) { answered = true; done(null) } }
        ui.postDelayed(late, withinMs)
        page.eval(js) { v -> if (!answered) { answered = true; ui.removeCallbacks(late); done(v.trim('"')) } }
    }

    /** the path inside the web app that an incoming voice search / evsiu:// intent asks for (core/VoiceLink.kt), or null */
    private fun voicePath(i: Intent?): String? {
        if (i == null) return null
        return VoiceLink.path(i.action, i.dataString, i.getStringExtra("query"))
    }

    // singleTask: a voice request or evsiu:// link while the app is open arrives here; the web app's /voice route resolves it
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        // tests (emulator-smoke.sh): what paints over the banner's centre while a native preview plays (logged as EvsiuPv)
        if (intent.hasExtra("pv_dump")) {
            if (::page.isInitialized) page.eval(PV_DUMP_JS) { android.util.Log.i("EvsiuPv", "dump " + it.take(1500)) }
            return
        }
        // tests (emulator-smoke.sh): which view the native previews draw on; the page reloads so the banner starts a new one
        intent.getStringExtra(EXTRA_PV_VIEW)?.let { v ->
            preview?.texture = v == "texture"
            pvCss = intent.getStringExtra("pv_css") == "normal"
            if (::page.isInitialized) page.reload()
            return
        }
        val path = voicePath(intent) ?: return
        if (!::page.isInitialized || base.isEmpty()) return
        // from another app (evsiu Home): Back returns there. A voice request over this app, or over its player, stays in this app
        pendingPath = if (away && PlayerHub.owner == null) VoiceLink.linked(path) else path
        load()
    }

    /** something else has been on screen since this page was last in front: another app, or our own player */
    private var away = false

    override fun onStop() {
        away = true
        super.onStop()
    }

    private fun showOffline(detail: String) {
        findViewById<TextView>(R.id.offline_detail).text = detail
        offline.visibility = View.VISIBLE
        page.view.visibility = View.INVISIBLE
        val first = showOfflineCopies()
        (first ?: findViewById<Button>(R.id.retry)).requestFocus()
    }

    /** the server can't be reached: the copies saved on this TV still play (OfflineDownloads). Returns the first Play button. */
    private fun showOfflineCopies(): View? {
        val box = findViewById<LinearLayout>(R.id.offline_copies)
        box.removeAllViews()
        val copies = try { OfflineDownloads.playable(this) } catch (_: RuntimeException) { emptyList() }
        box.visibility = if (copies.isEmpty()) View.GONE else View.VISIBLE
        val now = System.currentTimeMillis()
        var first: View? = null
        for (c in copies) {
            val b = Button(this, null, 0, R.style.Evsiu_Capsule)
            b.text = listOfNotNull(c.title, c.subtitle, c.remainingLine(now)).joinToString("  ·  ")
            b.isAllCaps = false
            b.setOnClickListener { if (OfflineDownloads.beginPlay(this, c.id) != null) playOffline(c.id) else showOfflineCopies() }
            box.addView(b, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = (8 * resources.displayMetrics.density).toInt() })
            if (first == null) first = b
        }
        return first
    }

    /** play a saved copy in the native player (no network needed) */
    fun playOffline(id: String) {
        val c = OfflineDownloads.get(this, id) ?: return
        PlayerHub.playing = true
        startActivity(Intent(this, PlayerActivity::class.java).putExtra(PlayerActivity.EXTRA_SPEC, c.playSpecJson()))
    }

    fun openUpdates(forceCheck: Boolean = false) {
        val d = UpdateDialog(this)
        updateDialog = d
        if (forceCheck) d.check(base) else d.show()
    }

    fun changeServer() {
        prefs.server = null
        startActivity(Intent(this, SetupActivity::class.java))
        finish()
    }

    /** native preview event → web app (`window.__evsiuPreviewEvent`); the page is see-through only while a preview plays */
    private fun previewEvent(json: String) {
        if (!::page.isInitialized) return
        android.util.Log.i("EvsiuPv", json.take(400))
        page.setSeeThrough(json.contains("\"frame\""))
        val lit = Json.stringify(json)
        page.eval("window.__evsiuPreviewEvent&&window.__evsiuPreviewEvent($lit)")
    }

    /** native player event → web app (`window.__evsiuNativeEvent`), which reports to the BFF */
    private fun deliver(json: String) {
        if (!::page.isInitialized) return
        val lit = Json.stringify(json) // a JS string literal (U+2028/2029 escaped)
        page.event("window.__evsiuNativeEvent&&window.__evsiuNativeEvent($lit)", refresh = com.evsiu.cinema.core.PageRescue.changesAnswers(json))
    }

    /** Menu (☰) on the profile picker: change the server (the web Settings page only offers it in packaged builds) */
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.action == KeyEvent.ACTION_DOWN) DiagSender.onKey("web")
        if (event.keyCode == KeyEvent.KEYCODE_MENU && event.action == KeyEvent.ACTION_UP && ::page.isInitialized) {
            val path = page.url?.let { Uri.parse(it).path } ?: "/"
            if (path == "/profiles") {
                AlertDialog.Builder(this)
                    .setTitle(R.string.change_server)
                    .setMessage(getString(R.string.change_server_body, base))
                    .setPositiveButton(R.string.change_server) { _, _ -> changeServer() }
                    .setNeutralButton(R.string.check_updates) { _, _ -> openUpdates(forceCheck = true) }
                    .setNegativeButton(android.R.string.cancel, null)
                    .show()
                return true
            }
            // elsewhere Menu opens the update offer, when there is one (the pill is not on the D-pad's path)
            if (Updater.state is Updater.State.Available) {
                openUpdates()
                return true
            }
        }
        // GeckoView keeps Menu from the page: the tile's list and "Update available" open on it, like on every other box
        if (event.keyCode == KeyEvent.KEYCODE_MENU && event.action == KeyEvent.ACTION_DOWN && ::page.isInitialized && page.view.hasFocus()) {
            if (page.menu(repeat = event.repeatCount > 0)) return true
        }
        return super.dispatchKeyEvent(event)
    }

    override fun onBack() {
        if (offline.visibility == View.VISIBLE) return finish()
        if (!::page.isInitialized) return finish()
        val path = page.url?.let { Uri.parse(it).path } ?: "/"
        if (path == "/server-setup") return finish()
        // a film or title another app opened, still loading: nothing of ours is behind it, so Back takes it back there at once
        if (page.loading && VoiceLink.isLinked(page.url)) return finish()
        // two quick presses count only when both were on Home: the first of two on another page used to close the app by accident
        val now = SystemClock.uptimeMillis()
        val twiceOnHome = path == "/" && lastBackPath == "/" && now - lastBack < 350
        lastBack = now
        lastBackPath = path
        // the web app's own back stack (panels, pages, leaving from Home: web/src/native/leave.ts) listens for Escape
        page.back()
        // the page took the press only if its script still runs; a page that is still loading gets longer. A server whose web app does
        // not leave by itself yet keeps the old way out
        askPage("window.__evsiuBackRule?2:1", if (page.loading) 12_000 else 4_000) { v ->
            when {
                v == null -> rescue("back")
                v == "1" && !page.loading && (path == "/profiles" || twiceOnHome) -> finish()
            }
        }
    }

    /**
     * Zidoo / a system web view below the floor: Back needed two presses every time (19 Dec 2026, Z9X 8K, WebView 83): the
     * Escape key event made up here doesn't reliably reach the page on that engine. There the page gets the Escape as a DOM
     * keyboard event straight away (App.tsx's Back handler reads e.key, never isTrusted). Every other box keeps the key path.
     */
    private val pageBack: Boolean by lazy {
        CapabilityMapper.isZidoo(Build.MANUFACTURER ?: "", Build.MODEL ?: "") || WebViewFloor.tooOld(DeviceProbe.webViewVersion())
    }

    override fun onResume() {
        super.onResume()
        front = true
        away = false
        if (::offline.isInitialized && offline.visibility == View.VISIBLE) ui.post(serverLook)
        if (::page.isInitialized) page.resume()
        // no player open (one that never started, e.g. a bad spec): nothing plays. A player in picture-in-picture is still open while
        // this activity resumes behind it: clearing the flag then let an update install mid-film
        if (PlayerHub.owner == null) PlayerHub.playing = false
        if (::page.isInitialized) {
            // the player is gone but the page may have missed its goodbye (its engine was frozen or its port dropped): a loading screen
            // that waits for the player would stay for good. The page ignores this when nothing is waiting.
            ui.postDelayed({ if (front && PlayerHub.owner == null && !PlayerHub.playing) page.eval("window.__evsiuNativeGone&&window.__evsiuNativeGone('resume')") }, 1_500)
            watchPage(if (page.loading) LOAD_CHECK_MS else 6_000)
        }
        // back from the "Install unknown apps" screen; and the throttled (~6 h) launch check, never while a video plays
        if (base.isNotEmpty()) {
            Updater.onResume(this)
            Updater.check(this, base, force = false)
        }
    }

    override fun onPause() {
        front = false
        ui.removeCallbacks(pageCheck)
        ui.removeCallbacks(silentCheck)
        ui.removeCallbacks(serverLook)
        DiagSender.flushFrames()
        preview?.pause()
        // keep JavaScript alive while the native player runs (it reports progress through the page)
        if (::page.isInitialized && !PlayerHub.playing) {
            // the in-page player (HLS in the WebView): pause the <video> itself before the WebView is frozen, so the position the page last
            // reported is the position it resumes from (a frozen WebView otherwise leaves the picture and the saved progress a few seconds apart)
            val path = page.url?.let { Uri.parse(it).path } ?: ""
            if (path.startsWith("/play") && !isFinishing) {
                page.eval(PageScripts.PAUSE_VIDEO_JS)
            }
            page.pause()
        }
        super.onPause()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        if (::page.isInitialized && keepPage) page.save(outState)
    }

    override fun onDestroy() {
        ui.removeCallbacksAndMessages(null)
        preview?.stop()
        PlayerHub.detach(events)
        Updater.removeListener(updateState)
        updateDialog?.dismiss()
        if (::page.isInitialized) {
            try {
                unregisterReceiver(hdmi)
            } catch (_: IllegalArgumentException) {
                // not registered
            }
            page.destroy()
        }
        super.onDestroy()
    }

    private companion object {
        /** when the engine last went away under the page (kept across the rebuild that follows) */
        var lastGone = 0L
        const val LOAD_CHECK_MS = 20_000L
        const val SILENT_CHECK_MS = 7_000L
        /** has the page drawn anything? (core/PageRescue.kt reads the answer) */
        const val DRAWN_JS = "(function(){var r=document.getElementById('root');return r&&r.childElementCount?1:0})()"
        const val EXTRA_PV_VIEW = "pv_view"
        const val PV_DUMP_JS = "(function(){var o=[];var b=document.querySelector('[data-testid=hero-preview]');var r=b?b.getBoundingClientRect():null;" +
            "var x=r?Math.round(r.left+r.width*0.72):1400,y=r?Math.round(r.top+r.height*0.3):300;" +
            "o.push('html='+document.documentElement.className);o.push('pt='+x+','+y);" +
            "document.elementsFromPoint(x,y).forEach(function(e){var c=getComputedStyle(e);if(c.backgroundColor!=='rgba(0, 0, 0, 0)'||c.backgroundImage!=='none'||c.boxShadow!=='none')o.push(e.tagName+'#'+e.id+'.'+String(e.className).split(' ').slice(0,2).join('.')+' bg='+c.backgroundColor+' img='+c.backgroundImage.slice(0,40)+' op='+c.opacity+' sh='+c.boxShadow.slice(0,30));});" +
            "var n=document.getElementById('npv-bg');if(n){var nc=getComputedStyle(n);o.push('npv-bg '+nc.display+' '+nc.left+','+nc.top+' '+nc.width+'x'+nc.height+' sh='+nc.boxShadow.slice(0,40));}" +
            "o.push('cs='+getComputedStyle(document.documentElement).colorScheme);return o.join(' | ');})()"
        const val PV_CSS_JS = "(function(){var s=document.createElement('style');s.textContent='html.npv{color-scheme:normal!important}';document.head.appendChild(s);})()"
    }
}
