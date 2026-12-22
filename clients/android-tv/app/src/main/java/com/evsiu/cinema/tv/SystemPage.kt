package com.evsiu.cinema.tv

import android.annotation.SuppressLint
import android.annotation.TargetApi
import android.app.Activity
import android.os.Bundle
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import com.evsiu.cinema.core.ServerCheck

/**
 * The web UI in the Android System WebView, with `window.evsiuNative` as a JavaScript interface.
 * [domBack]: Back as a DOM Escape event instead of a made-up key (Zidoo / web view below the floor: the key needed two presses).
 */
class SystemPage(
    private val activity: Activity,
    container: ViewGroup,
    private val host: PageHost,
    bridge: NativeBridge,
    private val domBack: Boolean,
) : Page {
    private val web = WebView(activity)
    override val engine = "webview"
    override val view: View get() = web
    override val url: String? get() = web.url
    override var loading = false
        private set

    init {
        web.isFocusable = true
        web.isFocusableInTouchMode = true
        container.addView(web, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        setUp(bridge)
    }

    @SuppressLint("SetJavaScriptEnabled", "JavascriptInterface")
    private fun setUp(bridge: NativeBridge) {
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
        web.setBackgroundColor(activity.getColor(R.color.bg))
        web.addJavascriptInterface(bridge, "evsiuNative")
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                // links out (TMDB, JustWatch attribution, …) can't open on a TV; never load another origin with the bridge
                return !ServerCheck.sameOrigin(host.base, request.url.toString())
            }

            override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
                loading = true
            }

            override fun onPageCommitVisible(view: WebView, url: String) {
                // 10-foot layout at 1920 CSS px: the web app's TV design is drawn for 1920×1080
                view.evaluateJavascript(PageScripts.VIEWPORT_JS, null)
            }

            override fun onPageFinished(view: WebView, url: String) {
                loading = false
                view.evaluateJavascript(PageScripts.VIEWPORT_JS, null)
                host.onPageShown(url)
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) host.onPageError(error.description?.toString() ?: "")
            }

            @TargetApi(26)
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                // low-memory kill on a 1–2 GB stick: rebuild instead of crashing the app
                host.onPageGone()
                return true
            }
        }
    }

    override fun load(url: String) {
        loading = true
        web.loadUrl(url)
        web.requestFocus()
    }

    override fun reload() = web.reload()

    override fun eval(js: String, done: ((String) -> Unit)?) {
        web.evaluateJavascript(js, done?.let { d -> android.webkit.ValueCallback<String> { d(it ?: "null") } })
    }

    override fun setSeeThrough(on: Boolean) {
        web.setBackgroundColor(if (on) android.graphics.Color.TRANSPARENT else activity.getColor(R.color.bg))
    }

    override fun back() {
        if (domBack) {
            web.evaluateJavascript(PageScripts.PAGE_BACK_JS, null)
            return
        }
        web.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_ESCAPE))
        web.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_ESCAPE))
    }

    override fun resume() {
        web.onResume()
        web.resumeTimers()
    }

    override fun pause() = web.onPause()

    override fun destroy() = web.destroy()

    override fun save(out: Bundle) {
        web.saveState(out)
    }

    override fun restore(state: Bundle): Boolean = web.restoreState(state) != null
}

/** scripts both engines run in the page */
object PageScripts {
    const val VIEWPORT_JS = "(function(){var m=document.querySelector('meta[name=viewport]');" +
        "if(!m){m=document.createElement('meta');m.name='viewport';document.head.appendChild(m);}" +
        "if(m.content!=='width=1920, user-scalable=no'){m.content='width=1920, user-scalable=no';}" +
        "document.documentElement.classList.add('native-tv');})()"

    /** one Back as the page sees an Escape key, on the focused element (bubbles to window like a real key) */
    const val PAGE_BACK_JS = "(function(){var t=document.activeElement||document.body;var o={key:'Escape',code:'Escape',bubbles:true,cancelable:true};" +
        "t.dispatchEvent(new KeyboardEvent('keydown',o));t.dispatchEvent(new KeyboardEvent('keyup',o));})()"

    /** the remote's Menu, for GeckoView, which keeps that key from the page (GeckoSession's key filter): the tile lists and the player's tabs open on it */
    fun menuJs(repeat: Boolean) = "(function(){var t=document.activeElement||document.body;var o={key:'ContextMenu',code:'ContextMenu',bubbles:true,cancelable:true,repeat:$repeat};" +
        "t.dispatchEvent(new KeyboardEvent('keydown',o));" + (if (repeat) "" else "t.dispatchEvent(new KeyboardEvent('keyup',o));") + "})()"

    /** the in-page player: pause the <video> before the page is frozen, so the saved position and the picture agree */
    const val PAUSE_VIDEO_JS = "(function(){var v=document.querySelector('video');if(v&&!v.paused){try{window.dispatchEvent(new Event('evsiu:app-pause'));}catch(e){}v.pause();}})()"
}
