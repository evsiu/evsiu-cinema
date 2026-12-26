package com.evsiu.cinema.tv

import android.os.Handler
import android.os.Looper
import com.evsiu.cinema.core.AdMemory
import com.evsiu.cinema.core.SoundStreams

/**
 * Hands player events from [PlayerActivity] to the WebView in [MainActivity] (which forwards them to the web app as
 * `window.__evsiuNativeEvent(json)` so the web app reports progress to the BFF exactly as its own player does).
 * Events raised while no WebView listens are queued and delivered in order when it attaches.
 */
object PlayerHub {
    private val main = Handler(Looper.getMainLooper())
    private val pending = ArrayDeque<String>()
    private var listener: ((String) -> Unit)? = null

    /** true while the native player is in front: the WebView must keep running JavaScript (no onPause/pauseTimers) */
    @Volatile
    var playing: Boolean = false

    /** set by the open PlayerActivity: closes it without sending events (the web app took over a channel the player was waiting for) */
    @Volatile
    var closeQuietly: (() -> Unit)? = null

    /** the web app gave up on a player it had asked for before that player was on screen */
    @Volatile
    var dropNext = false

    /** set by the open PlayerActivity: the web app's answers to its live requests (guide refresh, record result), on the UI thread */
    @Volatile
    var liveUpdate: ((String) -> Unit)? = null

    /** set by the open PlayerActivity during a watch party: the party's commands from the web app (core/Party.kt), on the UI thread */
    @Volatile
    var party: ((String) -> Unit)? = null

    /** the PlayerActivity that set the hooks above: an older one closing after a newer one opened must not clear the newer one's */
    @Volatile
    var owner: Any? = null

    /** what your own ads remember across the sessions of one channel (one pre-roll per visit; the last ad shown) */
    val adMemory = AdMemory()

    /** the sound streams of every open player (main thread) */
    val sound = SoundStreams()

    fun attach(l: (String) -> Unit) {
        main.post {
            listener = l
            while (pending.isNotEmpty()) l(pending.removeFirst())
        }
    }

    fun detach(l: (String) -> Unit) {
        main.post { if (listener === l) listener = null }
    }

    fun emit(json: String) {
        main.post {
            val l = listener
            if (l != null) l(json) else {
                if (pending.size > 64) pending.removeFirst()
                pending.addLast(json)
            }
        }
    }
}
