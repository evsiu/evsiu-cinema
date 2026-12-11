package com.evsiu.cinema.tv

import android.app.Activity
import android.media.MediaCodecList
import android.os.Handler
import android.os.Looper
import android.view.SurfaceView
import android.view.TextureView
import android.view.View
import android.widget.FrameLayout
import androidx.annotation.OptIn
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.VideoSize
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.analytics.AnalyticsListener
import com.evsiu.cinema.core.Json
import com.evsiu.cinema.core.obj
import com.evsiu.cinema.core.str

/**
 * Native trailer previews ("pv:1"): the Home banner / title page backdrop trailer played by Media3 on a SurfaceView BEHIND the
 * WebView, so it reaches the screen through the hardware video plane at full resolution (4K VP9 decoded in hardware).
 *
 * Why (10 Dec 2026): the Fire TV web view draws the page at 1920x1080 and upscales it, so a preview <video> could never
 * look better than 1080p, and a 4K VP9 clip in the web view played its sound with no picture at all.
 *
 * How it lines up with the page: the web app sends the preview box as fractions of its viewport; this layer sizes the
 * surface to COVER that box (cropping the trailer's own black bars when the server measured them), and the page makes
 * only that box transparent (an opaque layer with a hole covers everything else, web/src/native/nativePreview.ts), so
 * the surface may safely run past the box. Events go back as `window.__evsiuPreviewEvent(json)`:
 * {"type":"frame"} (first picture: the page may fade its artwork out), "ended", "error", "stopped" (with "pos", s).
 */
@OptIn(UnstableApi::class)
class PreviewLayer(private val activity: Activity, private val host: FrameLayout, private val emit: (String) -> Unit) {
    /** draw on a TextureView (inside the view tree, under the WebView) instead of a SurfaceView (its own layer under the window) */
    var texture = false
    private val ui = Handler(Looper.getMainLooper())
    private var player: ExoPlayer? = null
    private var surface: View? = null
    private var rect = floatArrayOf(0f, 0f, 1f, 1f)
    private var bars = floatArrayOf(0f, 0f, 0f, 0f) // top, bottom, left, right
    private var video = VideoSize.UNKNOWN
    private var volume = 0f
    private var shownVolume = 0f
    private var ramp: Runnable? = null
    /** no first picture in time: the page plays the clip itself (Edison, 11 Dec: banners on the stick showed no trailer) */
    private var watchdog: Runnable? = null
    /** what this clip did, sent with its last event so the web app can report it (decoders, dropped frames, audio underruns) */
    private var stats = Stats()

    private class Stats {
        var video = ""
        var audio = ""
        var size = ""
        var dropped = 0
        var underruns = 0
        var firstFrameMs = -1L
        var view = ""
        val t0 = System.currentTimeMillis()
        fun json(): String = "{\"video\":${Json.stringify(video)},\"audio\":${Json.stringify(audio)},\"size\":${Json.stringify(size)},\"dropped\":$dropped,\"underruns\":$underruns,\"firstFrameMs\":$firstFrameMs,\"view\":\"$view\"}"
    }

    companion object {
        /** the tallest VP9 this box decodes in hardware at 30 fps (0 = none): what the web app may ask the server for */
        /** how long the first picture may take before the page plays the clip instead (a cold 4K clip's first bytes: ~2.5-9 s) */
        const val FIRST_FRAME_MS = 12_000L

        /** the height of the TV's current output mode (its HDMI signal, not the UI's size): a sharper clip than this is only extra load */
        fun screenHeight(activity: Activity): Int = try {
            @Suppress("DEPRECATION")
            val d = activity.windowManager.defaultDisplay
            maxOf(0, minOf(d.mode.physicalHeight, d.mode.physicalWidth))
        } catch (_: RuntimeException) {
            0
        }

        fun vp9Max(): Int = try {
            var best = 0
            for (info in MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos) {
                if (info.isEncoder || !info.supportedTypes.any { it.equals("video/x-vnd.on2.vp9", true) }) continue
                val name = info.name.lowercase()
                if (name.startsWith("omx.google") || name.startsWith("c2.android")) continue // software
                val caps = info.getCapabilitiesForType("video/x-vnd.on2.vp9").videoCapabilities ?: continue
                for ((w, h) in listOf(3840 to 2160, 2560 to 1440, 1920 to 1080)) {
                    if (h > best && caps.areSizeAndRateSupported(w, h, 30.0)) best = h
                }
            }
            best
        } catch (_: RuntimeException) {
            0
        }
    }

    fun play(json: String): Boolean {
        val o = try { Json.parse(json).obj() } catch (_: IllegalArgumentException) { null } ?: return false
        val url = o.str("url") ?: return false
        val r = (o["rect"] as? List<*>)?.mapNotNull { (it as? Number)?.toFloat() }
        val b = (o["bars"] as? List<*>)?.mapNotNull { (it as? Number)?.toFloat() }
        ui.post {
            stopNow(silent = true)
            if (r != null && r.size == 4) rect = r.toFloatArray()
            bars = if (b != null && b.size == 4) b.toFloatArray() else floatArrayOf(0f, 0f, 0f, 0f)
            volume = ((o["volume"] as? Number)?.toFloat() ?: 0f).coerceIn(0f, 1f)
            start(url, (((o["start"] as? Number)?.toDouble() ?: 0.0) * 1000).toLong().coerceAtLeast(0L))
        }
        return true
    }

    fun setVolume(v: Double) {
        ui.post {
            volume = v.toFloat().coerceIn(0f, 1f)
            rampTo(volume, 400)
        }
    }

    fun stop() {
        ui.post { stopNow(silent = false) }
    }

    /** the activity went to the background or the full player opened: no preview keeps playing behind it */
    fun pause() = stop()

    private fun start(url: String, startMs: Long) {
        stats = Stats()
        stats.view = if (texture) "texture" else "surface"
        android.util.Log.i("EvsiuPv", "start ${stats.view} $url")
        val sv: View = if (texture) TextureView(activity) else SurfaceView(activity)
        sv.isFocusable = false
        host.addView(sv, FrameLayout.LayoutParams(1, 1))
        surface = sv
        host.visibility = View.VISIBLE
        val p = ExoPlayer.Builder(activity)
            // a 60 s clip: a short buffer keeps the 2 GB stick's memory free (11 Mbit/s 4K = ~20 MB for 15 s)
            .setLoadControl(DefaultLoadControl.Builder().setBufferDurationsMs(4_000, 15_000, 700, 1_500).build())
            .build()
        player = p
        if (sv is TextureView) p.setVideoTextureView(sv) else p.setVideoSurfaceView(sv as SurfaceView)
        p.volume = 0f
        shownVolume = 0f
        p.repeatMode = Player.REPEAT_MODE_OFF
        p.addListener(object : Player.Listener {
            override fun onVideoSizeChanged(size: VideoSize) {
                video = size
                layout()
            }
            override fun onRenderedFirstFrame() {
                if (stats.firstFrameMs < 0) stats.firstFrameMs = System.currentTimeMillis() - stats.t0
                watchdog?.let { ui.removeCallbacks(it) }
                watchdog = null
                emit("{\"type\":\"frame\"}")
                rampTo(volume, 600)
            }
            override fun onPlaybackStateChanged(state: Int) {
                if (state == Player.STATE_ENDED) {
                    emit("{\"type\":\"ended\",\"pos\":${pos()},\"stats\":${stats.json()}}")
                }
            }
            override fun onPlayerError(error: PlaybackException) {
                emit("{\"type\":\"error\",\"code\":${Json.stringify(error.errorCodeName)},\"stats\":${stats.json()}}")
                ui.post { if (player === p) stopNow(silent = true) }
            }
        })
        p.addAnalyticsListener(object : AnalyticsListener {
            override fun onVideoDecoderInitialized(eventTime: AnalyticsListener.EventTime, decoderName: String, initializedTimestampMs: Long, initializationDurationMs: Long) {
                stats.video = decoderName
            }
            override fun onAudioDecoderInitialized(eventTime: AnalyticsListener.EventTime, decoderName: String, initializedTimestampMs: Long, initializationDurationMs: Long) {
                stats.audio = decoderName
            }
            override fun onVideoSizeChanged(eventTime: AnalyticsListener.EventTime, videoSize: VideoSize) {
                stats.size = "${videoSize.width}x${videoSize.height}"
            }
            override fun onDroppedVideoFrames(eventTime: AnalyticsListener.EventTime, droppedFrames: Int, elapsedMs: Long) {
                stats.dropped += droppedFrames
            }
            override fun onAudioUnderrun(eventTime: AnalyticsListener.EventTime, bufferSize: Int, bufferSizeMs: Long, elapsedSinceLastFeedMs: Long) {
                stats.underruns++
            }
        })
        val dog = Runnable {
            if (player === p && stats.firstFrameMs < 0) {
                emit("{\"type\":\"error\",\"code\":\"NO_FIRST_FRAME\",\"stats\":${stats.json()}}")
                stopNow(silent = true)
            }
        }
        watchdog = dog
        ui.postDelayed(dog, FIRST_FRAME_MS)
        // the title page opened from a playing banner continues from the same moment
        p.setMediaItem(MediaItem.fromUri(url), startMs)
        p.playWhenReady = true
        p.prepare()
    }

    private fun pos(): Double = (player?.currentPosition ?: 0L) / 1000.0

    /** cover the page's box with the picture (its black bars cropped); the page hides everything outside the box */
    private fun layout() {
        val sv = surface ?: return
        val W = host.width.toFloat().takeIf { it > 0 } ?: return
        val H = host.height.toFloat().takeIf { it > 0 } ?: return
        val bx = rect[0] * W
        val by = rect[1] * H
        val bw = rect[2] * W
        val bh = rect[3] * H
        val vw = (if (video.width > 0) video.width else 16).toFloat() * (if (video.pixelWidthHeightRatio > 0) video.pixelWidthHeightRatio else 1f)
        val vh = (if (video.height > 0) video.height else 9).toFloat()
        val cw = vw * (1f - bars[2] - bars[3]).coerceAtLeast(0.3f)
        val ch = vh * (1f - bars[0] - bars[1]).coerceAtLeast(0.3f)
        val s = maxOf(bw / cw, bh / ch)
        val fw = vw * s
        val fh = vh * s
        // the content's centre (not the frame's) sits on the box centre
        val cx = (bars[2] + (1f - bars[2] - bars[3]) / 2f) * fw
        val cy = (bars[0] + (1f - bars[0] - bars[1]) / 2f) * fh
        val lp = FrameLayout.LayoutParams(fw.toInt(), fh.toInt())
        lp.leftMargin = (bx + bw / 2f - cx).toInt()
        lp.topMargin = (by + bh / 2f - cy).toInt()
        sv.layoutParams = lp
        android.util.Log.i("EvsiuPv", "layout host=${W.toInt()}x${H.toInt()} box=${rect.joinToString()} video=${video.width}x${video.height} view=${lp.width}x${lp.height}@${lp.leftMargin},${lp.topMargin}")
    }

    private fun rampTo(target: Float, ms: Long) {
        ramp?.let { ui.removeCallbacks(it) }
        val p = player ?: return
        val from = shownVolume
        val t0 = System.currentTimeMillis()
        val r = object : Runnable {
            override fun run() {
                val k = ((System.currentTimeMillis() - t0).toFloat() / ms).coerceIn(0f, 1f)
                shownVolume = from + (target - from) * k
                p.volume = shownVolume
                if (k < 1f && player === p) ui.postDelayed(this, 16)
            }
        }
        ramp = r
        ui.post(r)
    }

    private fun stopNow(silent: Boolean) {
        ramp?.let { ui.removeCallbacks(it) }
        ramp = null
        watchdog?.let { ui.removeCallbacks(it) }
        watchdog = null
        val p = player
        val at = pos()
        player = null
        if (p != null) {
            p.volume = 0f
            p.release()
        }
        surface?.let { host.removeView(it) }
        surface = null
        video = VideoSize.UNKNOWN
        host.visibility = View.GONE
        if (p != null && !silent) emit("{\"type\":\"stopped\",\"pos\":$at,\"stats\":${stats.json()}}")
    }
}
