package com.evsiu.cinema.tv

import android.os.Bundle
import android.view.View

/**
 * The surface the web UI is drawn in. Two engines: [SystemPage] (Android System WebView, every box with a current one) and,
 * in the "gecko" build only, GeckoPage (GeckoView, bundled: for boxes whose web view is too old and can't be updated, the Zidoo
 * Z9X 8K's 83). Which one a box gets is decided by [Engines.create]; MainActivity only talks to this interface.
 */
interface Page {
    /** "webview" | "gecko" (shown in diagnostics) */
    val engine: String
    val view: View
    /** the page's current URL (null before the first load) */
    val url: String?
    /** a document is on its way in: its script can't answer yet */
    val loading: Boolean

    fun load(url: String)
    fun reload()

    /** run [js] in the page; [done] gets its result as JSON text (or "null") */
    fun eval(js: String, done: ((String) -> Unit)? = null)

    /**
     * [eval] for the player's events, in order. [refresh]: the event can change what the bridge answers (a refused bitstream, a new
     * sound choice), so an engine that keeps a copy of the answers sends the new ones first: the page may start the next try at once.
     */
    fun event(js: String, refresh: Boolean) = eval(js)

    /** see-through while a native preview plays behind the page; the app's base colour otherwise */
    fun setSeeThrough(on: Boolean)

    /** one Back for the web app's own back stack */
    fun back()

    /** true = the page took the remote's Menu here as a DOM event (an engine that never hands that key to the page) */
    fun menu(repeat: Boolean): Boolean = false

    /** the bridge's answers changed on their own (HDMI plug): an engine that keeps a copy of them sends it again */
    fun refreshBridge() {}
    fun resume()
    fun pause()
    fun destroy()
    fun save(out: Bundle)

    /** false = nothing usable was restored (load fresh) */
    fun restore(state: Bundle): Boolean
}

/** what the page tells the activity */
interface PageHost {
    /** the base URL of the chosen server: only its pages load, and only they see the bridge */
    val base: String
    fun onPageShown(url: String)
    fun onPageError(description: String)
    /** the engine's content process died (low memory): rebuild */
    fun onPageGone()
}
