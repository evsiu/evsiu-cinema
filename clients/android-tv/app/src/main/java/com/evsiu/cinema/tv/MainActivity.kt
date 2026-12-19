package com.evsiu.cinema.tv

import android.annotation.SuppressLint
import android.annotation.TargetApi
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
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import com.evsiu.cinema.core.WebViewFloor
import com.evsiu.cinema.core.CapabilityMapper
import com.evsiu.cinema.core.Json
import com.evsiu.cinema.core.ServerCheck
import com.evsiu.cinema.core.VoiceLink
import com.evsiu.cinema.core.playSpecJson

/**
 * Hosts the evsiu Media web UI (served by the BFF on the LAN) in a WebView — the same React app the browser and the
 * Samsung TV run — and exposes `window.evsiuNative` so playback goes to the native Media3 player.
 *
 * - The WebView only loads the server chosen on first run; any other origin is refused (the bridge stays private).
 * - The page is laid out at 1920 CSS px wide (the web app's 10-foot layout), whatever the box's UI density.
 * - Back: on the profile picker it leaves the app; elsewhere it becomes an Escape key for the web app's own back stack.
 * - While the native player is in front the WebView keeps running JavaScript, so progress events reach the BFF.
 */
class MainActivity : TvActivity() {
    private lateinit var web: WebView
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
    private var base: String = ""
    private var lastBack = 0L

    /** a voice / deep-link request that arrived before the page was ready (cold start): the first load opens it */
    private var pendingPath: String? = null
    private val events: (String) -> Unit = { json -> deliver(json) }

    /** "Update available (vX)": a small capsule over the page while the NAS has a newer build (Menu or a tap opens it) */
    private val updateState: (Updater.State) -> Unit = { s ->
        if (::updatePill.isInitialized) {
            val offer = (s as? Updater.State.Available)?.info
            updatePill.visibility = if (offer != null) View.VISIBLE else View.GONE
            if (offer != null) {
                updatePill.text = getString(R.string.update_pill, offer.versionName)
            }
        }
    }

    /** HDMI hot-plug (TV / soundbar / AVR changed): capabilities must be measured again */
    private val hdmi = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            bridge?.invalidate()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        LauncherAlias.apply(this)
        prefs = Prefs(this)
        val server = prefs.server
        if (server == null) {
            startActivity(Intent(this, SetupActivity::class.java))
            finish()
            return
        }
        base = server
        setContentView(R.layout.activity_main)
        web = findViewById(R.id.web)
        offline = findViewById(R.id.offline)
        findViewById<Button>(R.id.retry).setOnClickListener { load() }
        findViewById<Button>(R.id.change_server).setOnClickListener { changeServer() }
        updatePill = findViewById(R.id.update_pill)
        updatePill.setOnClickListener { openUpdates() }
        Updater.addListener(updateState)
        preview = PreviewLayer(this, findViewById(R.id.preview_layer)) { json -> previewEvent(json) }
        intent?.getStringExtra(EXTRA_PV_VIEW)?.let { v -> preview?.texture = v == "texture" }
        setUpWebView()
        PlayerHub.attach(events)
        registerHdmiReceiver()
        // saved copies whose time is up are deleted on start (and any download the app was closed in the middle of carries on)
        Thread { try { OfflineDownloads.sweep(this) } catch (_: RuntimeException) { /* next start */ } }.start()
        pendingPath = voicePath(intent)
        // restoreState answers null when it had nothing usable (a big back stack is dropped): load fresh instead of a blank screen
        if (savedInstanceState == null || pendingPath != null || web.restoreState(savedInstanceState) == null) load()
    }

    // ACTION_HDMI_AUDIO_PLUG is a protected system broadcast; the exported/not-exported flag only exists on API 33+
    @SuppressLint("UnspecifiedRegisterReceiverFlag")
    private fun registerHdmiReceiver() {
        val filter = IntentFilter(AudioManager.ACTION_HDMI_AUDIO_PLUG)
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(hdmi, filter, Context.RECEIVER_NOT_EXPORTED) else registerReceiver(hdmi, filter)
    }

    @SuppressLint("SetJavaScriptEnabled", "JavascriptInterface")
    private fun setUpWebView() {
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            useWideViewPort = true
            loadWithOverviewMode = true
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            // "AFT" already marks Fire TV models for the web app's TV detection; this names the app and its version
            userAgentString = "$userAgentString evsiuCinemaTV/${BuildConfig.VERSION_NAME}"
        }
        // the page's base colour only; a View background drawable under the WebView would stay opaque over native previews
        web.background = null
        web.setBackgroundColor(getColor(R.color.bg))
        val b = NativeBridge(this)
        bridge = b
        web.addJavascriptInterface(b, "evsiuNative")
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url.toString()
                if (ServerCheck.sameOrigin(base, url)) return false
                // links out (TMDB, JustWatch attribution, …) can't open on a TV; never load another origin with the bridge
                return true
            }

            override fun onPageCommitVisible(view: WebView, url: String) {
                // 10-foot layout at 1920 CSS px: the web app's TV design is drawn for 1920×1080
                view.evaluateJavascript(VIEWPORT_JS, null)
            }

            override fun onPageFinished(view: WebView, url: String) {
                view.evaluateJavascript(VIEWPORT_JS, null)
                if (pvCss) view.evaluateJavascript(PV_CSS_JS, null)
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) showOffline("${getString(R.string.offline_body)} (${error.description})")
            }

            @TargetApi(26)
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                // low-memory kill on a 1–2 GB stick: rebuild instead of crashing the app
                recreate()
                return true
            }
        }
    }

    private fun load() {
        // a system web view older than the web UI needs draws every screen with broken spacing: say how to update it (core/WebViewFloor.kt).
        // A notice, not a wall: a box with no way to update still gets the app (and the TV-emulator smoke runs on an old image).
        val wv = DeviceProbe.webViewVersion()
        if (WebViewFloor.tooOld(wv) && !webViewWarned) {
            webViewWarned = true
            android.widget.Toast.makeText(this, getString(R.string.webview_old_title) + "\n" + getString(R.string.webview_old_body, wv), android.widget.Toast.LENGTH_LONG).show()
        }
        offline.visibility = View.GONE
        web.visibility = View.VISIBLE
        // ?layout=tv: the web app remembers it, so Google TV / Shield (whose UA it doesn't know) get the 10-foot layout
        val path = pendingPath ?: "/"
        pendingPath = null
        web.loadUrl(base + VoiceLink.withTvLayout(path))
        web.requestFocus()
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
            if (::web.isInitialized) web.evaluateJavascript(PV_DUMP_JS) { android.util.Log.i("EvsiuPv", "dump " + it.take(1500)) }
            return
        }
        // tests (emulator-smoke.sh): which view the native previews draw on; the page reloads so the banner starts a new one
        intent.getStringExtra(EXTRA_PV_VIEW)?.let { v ->
            preview?.texture = v == "texture"
            pvCss = intent.getStringExtra("pv_css") == "normal"
            if (::web.isInitialized) web.reload()
            return
        }
        val path = voicePath(intent) ?: return
        if (!::web.isInitialized || base.isEmpty()) return
        pendingPath = path
        load()
    }

    private fun showOffline(detail: String) {
        findViewById<TextView>(R.id.offline_detail).text = detail
        offline.visibility = View.VISIBLE
        web.visibility = View.INVISIBLE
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
        if (!::web.isInitialized) return
        android.util.Log.i("EvsiuPv", json.take(400))
        if (json.contains("\"frame\"")) web.setBackgroundColor(android.graphics.Color.TRANSPARENT)
        else web.setBackgroundColor(getColor(R.color.bg))
        val lit = Json.stringify(json)
        web.evaluateJavascript("window.__evsiuPreviewEvent&&window.__evsiuPreviewEvent($lit)", null)
    }

    /** native player event → web app (`window.__evsiuNativeEvent`), which reports to the BFF */
    private fun deliver(json: String) {
        if (!::web.isInitialized) return
        val lit = Json.stringify(json) // a JS string literal (U+2028/2029 escaped)
        web.evaluateJavascript("window.__evsiuNativeEvent&&window.__evsiuNativeEvent($lit)", null)
    }

    /** Menu (☰) on the profile picker: change the server (the web Settings page only offers it in packaged builds) */
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.keyCode == KeyEvent.KEYCODE_MENU && event.action == KeyEvent.ACTION_UP && ::web.isInitialized) {
            val path = web.url?.let { Uri.parse(it).path } ?: "/"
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
        return super.dispatchKeyEvent(event)
    }

    override fun onBack() {
        if (offline.visibility == View.VISIBLE) return finish()
        val path = web.url?.let { Uri.parse(it).path } ?: "/"
        if (path == "/profiles" || path == "/server-setup") return finish()
        // the web app's own back stack (panels, pages, sidebar) listens for Escape; a quick double Back on a top-level
        // page (where Back opens the sidebar) leaves the app like the tvOS TV app does from its sidebar
        val now = SystemClock.uptimeMillis()
        if (now - lastBack < 350 && path in TOP_LEVEL) return finish()
        lastBack = now
        if (pageBack) {
            web.evaluateJavascript(PAGE_BACK_JS, null)
            return
        }
        web.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_ESCAPE))
        web.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_ESCAPE))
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
        if (::web.isInitialized) {
            web.onResume()
            web.resumeTimers()
        }
        // no player open (one that never started, e.g. a bad spec): nothing plays. A player in picture-in-picture is still open while
        // this activity resumes behind it: clearing the flag then let an update install mid-film
        if (PlayerHub.owner == null) PlayerHub.playing = false
        // back from the "Install unknown apps" screen; and the throttled (~6 h) launch check, never while a video plays
        if (base.isNotEmpty()) {
            Updater.onResume(this)
            Updater.check(this, base, force = false)
        }
    }

    override fun onPause() {
        preview?.pause()
        // keep JavaScript alive while the native player runs (it reports progress through the page)
        if (::web.isInitialized && !PlayerHub.playing) {
            // the in-page player (HLS in the WebView): pause the <video> itself before the WebView is frozen, so the position the page last
            // reported is the position it resumes from (a frozen WebView otherwise leaves the picture and the saved progress a few seconds apart)
            val path = web.url?.let { Uri.parse(it).path } ?: ""
            if (path.startsWith("/play") && !isFinishing) {
                web.evaluateJavascript("(function(){var v=document.querySelector('video');if(v&&!v.paused){try{window.dispatchEvent(new Event('evsiu:app-pause'));}catch(e){}v.pause();}})()", null)
            }
            web.onPause()
        }
        super.onPause()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        if (::web.isInitialized) web.saveState(outState)
    }

    override fun onDestroy() {
        preview?.stop()
        PlayerHub.detach(events)
        Updater.removeListener(updateState)
        updateDialog?.dismiss()
        if (::web.isInitialized) {
            try {
                unregisterReceiver(hdmi)
            } catch (_: IllegalArgumentException) {
                // not registered
            }
            web.destroy()
        }
        super.onDestroy()
    }

    private companion object {
        const val EXTRA_PV_VIEW = "pv_view"
        const val PV_DUMP_JS = "(function(){var o=[];var b=document.querySelector('[data-testid=hero-preview]');var r=b?b.getBoundingClientRect():null;" +
            "var x=r?Math.round(r.left+r.width*0.72):1400,y=r?Math.round(r.top+r.height*0.3):300;" +
            "o.push('html='+document.documentElement.className);o.push('pt='+x+','+y);" +
            "document.elementsFromPoint(x,y).forEach(function(e){var c=getComputedStyle(e);if(c.backgroundColor!=='rgba(0, 0, 0, 0)'||c.backgroundImage!=='none'||c.boxShadow!=='none')o.push(e.tagName+'#'+e.id+'.'+String(e.className).split(' ').slice(0,2).join('.')+' bg='+c.backgroundColor+' img='+c.backgroundImage.slice(0,40)+' op='+c.opacity+' sh='+c.boxShadow.slice(0,30));});" +
            "var n=document.getElementById('npv-bg');if(n){var nc=getComputedStyle(n);o.push('npv-bg '+nc.display+' '+nc.left+','+nc.top+' '+nc.width+'x'+nc.height+' sh='+nc.boxShadow.slice(0,40));}" +
            "o.push('cs='+getComputedStyle(document.documentElement).colorScheme);return o.join(' | ');})()"
        const val PV_CSS_JS = "(function(){var s=document.createElement('style');s.textContent='html.npv{color-scheme:normal!important}';document.head.appendChild(s);})()"
        /** one Back as the page sees an Escape key, on the focused element (bubbles to window like a real key) */
        const val PAGE_BACK_JS = "(function(){var t=document.activeElement||document.body;var o={key:'Escape',code:'Escape',bubbles:true,cancelable:true};" +
            "t.dispatchEvent(new KeyboardEvent('keydown',o));t.dispatchEvent(new KeyboardEvent('keyup',o));})()"

        val TOP_LEVEL = setOf("/", "/movies", "/shows", "/sports", "/live", "/mylist", "/search")
        const val VIEWPORT_JS = "(function(){var m=document.querySelector('meta[name=viewport]');" +
            "if(!m){m=document.createElement('meta');m.name='viewport';document.head.appendChild(m);}" +
            "if(m.content!=='width=1920, user-scalable=no'){m.content='width=1920, user-scalable=no';}" +
            "document.documentElement.classList.add('native-tv');})()"
    }
}
