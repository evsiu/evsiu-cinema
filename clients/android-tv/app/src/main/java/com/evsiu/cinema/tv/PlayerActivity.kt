package com.evsiu.cinema.tv

import android.content.Intent
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Rect
import android.graphics.Typeface
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Gravity
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.Surface
import android.view.SurfaceView
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.Timeline
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.HttpDataSource
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.audio.AudioCapabilities
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector
import androidx.media3.exoplayer.upstream.DefaultBandwidthMeter
import androidx.media3.ui.CaptionStyleCompat
import androidx.media3.ui.PlayerView
import androidx.media3.ui.SubtitleView
import com.evsiu.cinema.core.AudioCandidate
import com.evsiu.cinema.core.AudioPick
import com.evsiu.cinema.core.ChannelZap
import com.evsiu.cinema.core.Chapters
import com.evsiu.cinema.core.ExoFault
import com.evsiu.cinema.core.Fault
import com.evsiu.cinema.core.FaultKind
import com.evsiu.cinema.core.FrameRateMatcher
import com.evsiu.cinema.core.KeyMap
import com.evsiu.cinema.core.LiveChannelSpec
import com.evsiu.cinema.core.LiveGuide
import com.evsiu.cinema.core.LiveShift
import com.evsiu.cinema.core.NextSpec
import com.evsiu.cinema.core.PlaySpec
import com.evsiu.cinema.core.PlayerAction
import com.evsiu.cinema.core.PlayerEvents
import com.evsiu.cinema.core.ProgressClock
import com.evsiu.cinema.core.QualityGovernor
import com.evsiu.cinema.core.RecoveryOptions
import com.evsiu.cinema.core.RecoveryPolicy
import com.evsiu.cinema.core.RecoveryStep
import com.evsiu.cinema.core.SegmentSpec
import com.evsiu.cinema.core.Segments
import com.evsiu.cinema.core.ServerCheck
import com.evsiu.cinema.core.StallWatch
import com.evsiu.cinema.core.SubtitleLook
import com.evsiu.cinema.core.SubtitlePick
import com.evsiu.cinema.core.TapTracker
import com.evsiu.cinema.core.TransportRules
import com.evsiu.cinema.core.UpNext
import com.evsiu.cinema.core.UpNextController
import com.evsiu.cinema.core.UpNextStep
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.roundToLong

/**
 * Native playback for a session the web app started through the BFF (`/api/play` → direct-play or HLS URL behind the
 * BFF's /api/stream proxy). Media3 ExoPlayer gives what a WebView can't on these boxes:
 *  - audio passthrough of AC-3 / E-AC-3 (incl. JOC Atmos) / TrueHD / DTS(-HD) whenever the HDMI sink reports them
 *    (DefaultAudioSink + AudioCapabilities; nothing to configure beyond the device profile the BFF already built);
 *  - HDR10 / HDR10+ / HLG / Dolby Vision straight to the decoder (the display switches by itself);
 *  - frame-rate matching (Surface.setFrameRate on Android 12+, Display.Mode switching below — Fire OS needs
 *    Settings → Display & Sounds → Display → Match Original Frame Rate turned on);
 *  - optional tunneled playback, SRT/ASS/PGS subtitles, remote media keys;
 *  - trickplay thumbnails on the scrub bar, chapters, the up-next card (autoplay / "Still watching?"), Previous episode;
 *  - recovery shared with the web player's policy (core/Recovery.kt): retry in place, then a new session via the web app,
 *    then the web player; a stall watchdog and the quality governor (core/QualityGovernor.kt) for adaptive streams;
 *  - a platform MediaSession (voice remote / Alexa "pause", media keys, the system's now-playing);
 *  - live TV (a session with `spec.live`): Media3 live HLS sitting a few segments behind the edge, behind-live tracking,
 *    pause/seek inside the DVR window the relay serves, "Go live", channel up/down with a debounce and a compact channel bar
 *    (core/Live.kt holds the rules). A zap closes nothing: this activity stops its stream, tells the web app (`zap`), and waits
 *    for the new session to arrive through [onNewIntent];
 *  - touch (phones / tablets, no Leanback): tap shows/hides the controls, tap or drag on the bar seeks, double-tap left/right
 *    seeks -10/+10 s, double-tap in the middle plays/pauses; landscape only. D-pad behaviour is unchanged.
 * Progress goes back to the web app as events (PlayerHub), which reports to the BFF like its own player.
 */
@OptIn(UnstableApi::class)
class PlayerActivity : TvActivity(), Player.Listener {
    companion object {
        const val EXTRA_SPEC = "spec"
        private const val HIDE_AFTER_MS = 5000L
        private const val SCRUB_COMMIT_MS = 700L
        private const val TUNE_TIMEOUT_MS = 20_000L
        private const val SAFE_START_MS = 12_000L
    }

    private lateinit var spec: PlaySpec
    private lateinit var prefs: Prefs
    private var player: ExoPlayer? = null
    private lateinit var trackSelector: DefaultTrackSelector

    private lateinit var playerView: PlayerView
    private lateinit var controls: View
    private lateinit var scrub: ScrubBar
    private lateinit var elapsed: TextView
    private lateinit var remaining: TextView
    private lateinit var quality: TextView
    private lateinit var playBtn: ImageButton
    private lateinit var skip: Button
    private lateinit var buffering: ProgressBar
    private lateinit var panel: LinearLayout
    private lateinit var panelTitle: TextView
    private lateinit var panelItems: LinearLayout
    private lateinit var transportBar: View
    private lateinit var trick: TrickplayView
    private lateinit var upnext: View
    private lateinit var upnextKicker: TextView
    private lateinit var upnextTitle: TextView
    private lateinit var upnextPlay: Button
    private lateinit var upnextStay: Button
    private lateinit var root: FrameLayout
    private lateinit var titleBlock: View
    private lateinit var goLive: Button
    private lateinit var btnChUp: ImageButton
    private lateinit var btnChDown: ImageButton
    private lateinit var btnChapters: ImageButton
    private lateinit var btnSubs: ImageButton
    private lateinit var btnSpeed: ImageButton
    private lateinit var btnPrev: ImageButton
    private lateinit var btnNext: ImageButton
    private lateinit var liveBar: View
    private lateinit var liveBarNum: TextView
    private lateinit var liveBarName: TextView
    private lateinit var liveBarPill: TextView
    private lateinit var liveBarNow: TextView
    private lateinit var liveBarNext: TextView
    private lateinit var liveBarProgress: ProgressBar
    private lateinit var seekHint: TextView
    private lateinit var panelScroll: ScrollView

    private val ui = Handler(Looper.getMainLooper())
    private val clock = ProgressClock()
    private var started = false
    private var stopSent = false
    private var closing = false
    private var initialTracksApplied = false
    private var lastFps = 0f
    private var scrubTarget: Long? = null
    private var activeSegment: SegmentSpec? = null
    private var subtitleIndex = -1

    private var trickLoader: TrickplayLoader? = null
    private var upNext = UpNextController(enabled = false, stillWatching = false)
    private var creditsAtSec: Double? = null
    private var mediaSession: MediaSession? = null

    // live (core/Live.kt)
    private val isLive: Boolean get() = spec.live != null
    private var zap: ChannelZap? = null
    private var tuning = false
    private var tuningSince = 0L
    private var tuningTarget: LiveChannelSpec? = null
    private var liveBarUntil = 0L
    private var behindWindowRetries = 0
    private var forceLowest = false
    private val tlWindow = Timeline.Window()

    // touch
    private var touchUi = false
    private var tap = TapTracker()
    private var downOnChrome = false
    private var downX = 0f
    private var downY = 0f
    private var moved = false
    private var hintTotalMs = 0L
    private var hintAt = 0L
    private val hideHint = Runnable { seekHint.visibility = View.GONE }

    // recovery (core/Recovery.kt): decisions are pure, this activity carries them out
    private lateinit var recovery: RecoveryPolicy
    private var stallWatch = StallWatch()
    private var governor = QualityGovernor()
    private var goodSince = 0L
    private var lastSeekAt = 0L
    private var lastState = Player.STATE_IDLE
    private var pausedAt = 0L
    private var retryPending = false
    private var failing = false
    private val retryRun = Runnable { retryPlayback() }

    private val tick = object : Runnable {
        override fun run() {
            onTick()
            ui.postDelayed(this, 500)
        }
    }
    private val hide = Runnable { if (player?.isPlaying == true && panel.visibility != View.VISIBLE) setControls(false) }
    private val commitScrub = Runnable { commitScrub() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val raw = intent.getStringExtra(EXTRA_SPEC)
        val parsed = try {
            raw?.let { PlaySpec.parse(it) }
        } catch (_: IllegalArgumentException) {
            null
        }
        if (parsed == null) {
            finish()
            return
        }
        spec = parsed
        prefs = Prefs(this)
        touchUi = packageManager.hasSystemFeature(android.content.pm.PackageManager.FEATURE_TOUCHSCREEN) &&
            (resources.configuration.uiMode and Configuration.UI_MODE_TYPE_MASK) != Configuration.UI_MODE_TYPE_TELEVISION
        resetSession()
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        setContentView(R.layout.activity_player)
        bindViews()
        bindSpec()
        buildPlayer()
        buildMediaSession()
        applyImmersive()
        PlayerHub.closeQuietly = {
            // the web app plays the channel itself: leave without a word (the stop was sent before the zap)
            closing = true
            finish()
        }
        if (isLive) startLive() else if (spec.resumePrompt && spec.startSec > 5) showResumePanel() else start(spec.startSec)
        ui.post(tick)
    }

    /** everything that belongs to one session (a zap hands this activity a new one) */
    private fun resetSession() {
        subtitleIndex = spec.subtitleIndex
        recovery = RecoveryPolicy(spec.isHls, RecoveryOptions())
        upNext = UpNextController(enabled = spec.next != null && spec.prefs.autoplayNext, stillWatching = spec.prefs.stillWatching)
        creditsAtSec = UpNext.creditsStartSec(spec.segments, spec.chapters, spec.durationSec)
        trickLoader?.close()
        trickLoader = null
        spec.trickplay?.let { tp ->
            val base = prefs.server
            trickLoader = TrickplayLoader({ tp.sheetUrl(it) }, { u -> base != null && ServerCheck.sameOrigin(base, u) }, { onTrickSheet() })
        }
        stallWatch = StallWatch()
        governor = QualityGovernor()
        started = false
        stopSent = false
        closing = false
        failing = false
        initialTracksApplied = false
        lastFps = 0f
        scrubTarget = null
        activeSegment = null
        retryPending = false
        goodSince = 0L
        pausedAt = 0L
        lastState = Player.STATE_IDLE
        behindWindowRetries = 0
        tuning = false
        tuningTarget = null
        val live = spec.live
        zap = if (live != null && live.channels.size > 1) ChannelZap(live.channels, live.channelId) else null
        forceLowest = live?.safeStart == true
    }

    private fun bindViews() {
        playerView = findViewById(R.id.player_view)
        controls = findViewById(R.id.controls)
        scrub = findViewById(R.id.scrub)
        elapsed = findViewById(R.id.elapsed)
        remaining = findViewById(R.id.remaining)
        quality = findViewById(R.id.quality)
        playBtn = findViewById(R.id.btn_play)
        skip = findViewById(R.id.skip)
        buffering = findViewById(R.id.buffering)
        panel = findViewById(R.id.panel)
        panelTitle = findViewById(R.id.panel_title)
        panelItems = findViewById(R.id.panel_items)
        transportBar = findViewById(R.id.transport)
        trick = findViewById(R.id.trick)
        upnext = findViewById(R.id.upnext)
        upnextKicker = findViewById(R.id.upnext_kicker)
        upnextTitle = findViewById(R.id.upnext_title)
        upnextPlay = findViewById(R.id.upnext_play)
        upnextStay = findViewById(R.id.upnext_stay)
        upnextPlay.setOnClickListener { advanceToNext(auto = true) }
        upnextStay.setOnClickListener { dismissUpNext() }
        root = findViewById(R.id.player_root)
        titleBlock = findViewById(R.id.titleblock)
        goLive = findViewById(R.id.golive)
        btnChUp = findViewById(R.id.btn_chup)
        btnChDown = findViewById(R.id.btn_chdown)
        btnChapters = findViewById(R.id.btn_chapters)
        btnSubs = findViewById(R.id.btn_subs)
        btnSpeed = findViewById(R.id.btn_speed)
        btnPrev = findViewById(R.id.btn_prev)
        btnNext = findViewById(R.id.btn_next)
        liveBar = findViewById(R.id.livebar)
        liveBarNum = findViewById(R.id.livebar_num)
        liveBarName = findViewById(R.id.livebar_name)
        liveBarPill = findViewById(R.id.livebar_pill)
        liveBarNow = findViewById(R.id.livebar_now)
        liveBarNext = findViewById(R.id.livebar_next)
        liveBarProgress = findViewById(R.id.livebar_progress)
        seekHint = findViewById(R.id.seek_hint)
        panelScroll = findViewById(R.id.panel_scroll)
        playBtn.setOnClickListener { togglePlay() }
        findViewById<ImageButton>(R.id.btn_back10).setOnClickListener { seekBy(-10_000) }
        findViewById<ImageButton>(R.id.btn_fwd10).setOnClickListener { seekBy(10_000) }
        btnSubs.setOnClickListener { showSubtitlePanel() }
        findViewById<ImageButton>(R.id.btn_audio).setOnClickListener { showAudioPanel() }
        findViewById<ImageButton>(R.id.btn_info).setOnClickListener { showInfoPanel() }
        btnNext.setOnClickListener { advanceToNext(auto = false) }
        btnPrev.setOnClickListener { goPrevious() }
        btnChUp.setOnClickListener { zapPress(-1) }
        btnChDown.setOnClickListener { zapPress(1) }
        btnChapters.setOnClickListener { showChaptersPanel() }
        goLive.setOnClickListener { rejoinLive() }
        scrub.onTouchScrub = { ms, done -> touchScrub(ms, done) }
        if (touchUi) {
            // a fingertip needs more than the D-pad's 30 dp line
            scrub.layoutParams = scrub.layoutParams.also { it.height = (44 * resources.displayMetrics.density).toInt() }
        }
        val speeds = floatArrayOf(1f, 1.25f, 1.5f, 2f, 0.75f)
        var speedAt = 0
        btnSpeed.setOnClickListener {
            speedAt = (speedAt + 1) % speeds.size
            player?.setPlaybackSpeed(speeds[speedAt])
            android.widget.Toast.makeText(this, if (speeds[speedAt] == 1f) "Normal speed" else "${speeds[speedAt]}× speed", android.widget.Toast.LENGTH_SHORT).show()
        }
        // the list panel (subtitles / audio / info / resume) sits exactly on top of the transport bar, right edges aligned
        val dp = resources.displayMetrics.density
        transportBar.addOnLayoutChangeListener { v, _, _, _, _, _, _, _, _ ->
            val want = v.height + (16 * dp).toInt() + (8 * dp).toInt()
            for (target in listOf(panel, trick)) {
                val lp = target.layoutParams as? android.view.ViewGroup.MarginLayoutParams ?: continue
                if (lp.bottomMargin != want) {
                    lp.bottomMargin = want
                    target.layoutParams = lp
                }
            }
        }
        skip.setOnClickListener { skipSegment() }
    }

    /** the parts of the screen that follow the session: titles, which buttons exist, the live bar */
    private fun bindSpec() {
        val live = spec.live
        scrub.chaptersMs = if (live != null) LongArray(0) else LongArray(spec.chapters.size) { (spec.chapters[it].startSec * 1000).roundToLong() }
        scrub.durationMs = if (live != null) 0L else (spec.durationSec * 1000).roundToLong()
        findViewById<TextView>(R.id.title).text = spec.title
        findViewById<TextView>(R.id.subtitle).text = spec.subtitle ?: ""
        quality.text = spec.qualityLine ?: spec.quality
        btnNext.visibility = if (spec.next != null) View.VISIBLE else View.GONE
        btnPrev.visibility = if (spec.prev != null) View.VISIBLE else View.GONE
        btnChapters.visibility = if (live == null && spec.chapters.size >= 2) View.VISIBLE else View.GONE
        // live: the channel bar carries the name; no speed (1x keeps passthrough), no subtitle list (channel captions are the TV's); channel buttons when there is a lineup
        titleBlock.visibility = if (live != null) View.GONE else View.VISIBLE
        btnSpeed.visibility = if (live != null) View.GONE else View.VISIBLE
        btnSubs.visibility = if (live != null) View.GONE else View.VISIBLE
        btnChUp.visibility = if (zap != null) View.VISIBLE else View.GONE
        btnChDown.visibility = if (zap != null) View.VISIBLE else View.GONE
        goLive.visibility = View.GONE
        liveBar.visibility = View.GONE
        if (live != null) {
            elapsed.text = ""
            remaining.text = getString(R.string.live_pill_dot)
            liveBarUntil = SystemClock.elapsedRealtime() + 6000
        }
    }

    private fun buildPlayer() {
        trackSelector = DefaultTrackSelector(this)
        trackSelector.setParameters(
            trackSelector.buildUponParameters()
                // (tunneled playback and live HLS don't get along on every box: live never tunnels)
                .setTunnelingEnabled(prefs.tunneling && !isLive)
                // an AVR / soundbar switched on mid-film: re-select so E-AC-3 starts passing through
                .setAllowInvalidateSelectionsOnRendererCapabilitiesChange(true)
                .build(),
        )
        val renderers = DefaultRenderersFactory(this).setEnableDecoderFallback(true)
        val builder = ExoPlayer.Builder(this, renderers)
        // a live channel starts on the best rendition the LAN can carry (the web player: abrEwmaDefaultEstimate 20 Mbit/s), not on a cautious first guess
        if (isLive) builder.setBandwidthMeter(DefaultBandwidthMeter.Builder(this).setInitialBitrateEstimate(20_000_000L).build())
        val p = builder
            .setTrackSelector(trackSelector)
            .setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MOVIE).build(), true)
            .setHandleAudioBecomingNoisy(true)
            .setSeekBackIncrementMs(10_000)
            .setSeekForwardIncrementMs(10_000)
            .build()
        // we switch display modes ourselves (see matchFrameRate), so ExoPlayer must not call Surface.setFrameRate too
        if (prefs.frameRateMatching) p.setVideoChangeFrameRateStrategy(C.VIDEO_CHANGE_FRAME_RATE_STRATEGY_OFF)
        p.addListener(this)
        playerView.player = p
        applySubtitleLook()
        player = p
    }

    /** subtitle size: the choice made in this player wins, else the profile's setting from the web app (Settings → subtitles) */
    private fun subtitleSize(): String? = prefs.subtitleSize ?: spec.prefs.subtitleSize

    private fun applySubtitleLook() {
        playerView.subtitleView?.apply {
            setStyle(captionStyle())
            setFractionalTextSize(SubtitleView.DEFAULT_TEXT_SIZE_FRACTION * SubtitleLook.sizeScale(subtitleSize()))
            setApplyEmbeddedStyles(true)
        }
    }

    private fun captionStyle(): CaptionStyleCompat {
        val face: Typeface = if (Build.VERSION.SDK_INT >= 26) resources.getFont(R.font.ibm_plex_sans_semibold) else Typeface.DEFAULT_BOLD
        val ink = getColor(R.color.ink)
        return when (SubtitleLook.edge(spec.prefs.subtitleStyle)) {
            SubtitleLook.Edge.NONE -> CaptionStyleCompat(ink, 0x00000000, 0x00000000, CaptionStyleCompat.EDGE_TYPE_NONE, 0x00000000, face)
            SubtitleLook.Edge.BOX -> CaptionStyleCompat(ink, 0xB3000000.toInt(), 0x00000000, CaptionStyleCompat.EDGE_TYPE_NONE, 0x00000000, face)
            SubtitleLook.Edge.SHADOW -> CaptionStyleCompat(ink, 0x00000000, 0x00000000, CaptionStyleCompat.EDGE_TYPE_DROP_SHADOW, 0xCC000000.toInt(), face)
        }
    }

    private fun mediaItem(): MediaItem {
        val subs = spec.subtitleTracks.filter { it.url != null && (it.format == null || it.format == "vtt" || it.format == "ass") }.map {
            MediaItem.SubtitleConfiguration.Builder(Uri.parse(it.url))
                .setMimeType(if (it.format == "ass") MimeTypes.TEXT_SSA else MimeTypes.TEXT_VTT)
                .setLanguage(it.language)
                .setLabel(it.label)
                .setId("ext-${it.index}")
                .setSelectionFlags(if (it.index == spec.subtitleIndex) C.SELECTION_FLAG_DEFAULT else 0)
                .build()
        }
        return MediaItem.Builder()
            .setUri(spec.url)
            .setMimeType(if (spec.isHls) MimeTypes.APPLICATION_M3U8 else null)
            .setSubtitleConfigurations(subs)
            .build()
    }

    private fun liveMediaItem(): MediaItem = MediaItem.Builder()
        .setUri(spec.url)
        .setMimeType(MimeTypes.APPLICATION_M3U8)
        .setLiveConfiguration(
            // a few segments behind the edge (the web: liveSyncDurationCount 5); no speed-up to chase it (a speed change would also drop
            // passthrough audio to a decoded path): a viewer who fell behind uses Go live
            MediaItem.LiveConfiguration.Builder()
                .setTargetOffsetMs(LiveShift.TARGET_OFFSET_MS)
                .setMinOffsetMs(LiveShift.MIN_OFFSET_MS)
                .setMaxOffsetMs(LiveShift.MAX_OFFSET_MS)
                .setMinPlaybackSpeed(1f)
                .setMaxPlaybackSpeed(1f)
                .build(),
        )
        .build()

    /** tune the channel: no start position (the player's default is the live position), a slow-starting channel begins on the lowest rendition */
    private fun startLive() {
        val p = player ?: return
        hidePanel()
        trackSelector.setParameters(trackSelector.buildUponParameters().setTunnelingEnabled(false).setForceLowestBitrate(forceLowest).build())
        p.setMediaItem(liveMediaItem())
        p.prepare()
        p.playWhenReady = true
        setControls(true)
    }

    private fun start(sec: Double) {
        val p = player ?: return
        hidePanel()
        p.setMediaItem(mediaItem(), (sec * 1000).roundToLong())
        p.prepare()
        p.playWhenReady = true
        setControls(true)
    }

    // ---------------------------------------------------------------- events back to the web app

    private fun positionSec(): Double = (player?.currentPosition ?: 0L) / 1000.0

    private fun emit(type: String, extra: Map<String, Any?> = emptyMap(), at: Double = positionSec()) {
        PlayerHub.emit(PlayerEvents.json(type, spec.playSessionId, at, extra))
    }

    private fun sendStop() {
        if (!started || stopSent) return
        stopSent = true
        emit(PlayerEvents.STOP)
    }

    private fun close(extra: Map<String, Any?> = emptyMap()) {
        if (closing) return
        closing = true
        sendStop()
        emit(PlayerEvents.CLOSED, extra)
        finish()
    }

    /** what the web app needs to open an episode: `next` / `prev` with `auto` (up-next countdown or end of file) and `reset` ("Still watching?" → Yes) */
    private fun episodeExtra(key: String, n: NextSpec, auto: Boolean = false, reset: Boolean = false): Map<String, Any?> {
        val m = linkedMapOf<String, Any?>(key to mapOf("titleId" to n.titleId, "episodeId" to n.episodeId))
        if (key == "next") m["auto"] = auto
        if (reset) m["reset"] = true
        return m
    }

    /** go to the next episode: by a press (auto = false), or by the countdown / the end of the file (auto = true) */
    private fun advanceToNext(auto: Boolean, reset: Boolean = false) {
        val n = spec.next ?: return
        sendStop()
        close(episodeExtra("next", n, auto, reset))
    }

    override fun onPlaybackStateChanged(playbackState: Int) {
        val before = lastState
        lastState = playbackState
        if (playbackState == Player.STATE_READY) retryPending = false
        buffering.visibility = if (playbackState == Player.STATE_BUFFERING || retryPending || tuning) View.VISIBLE else View.GONE
        updateSession()
        if (closing) return
        if (playbackState == Player.STATE_READY && !started) {
            started = true
            emit(PlayerEvents.START)
            clock.reset(SystemClock.elapsedRealtime())
        }
        // a rebuffer the viewer felt (not the first load, not a seek they asked for): the quality governor's input
        if (playbackState == Player.STATE_BUFFERING && before == Player.STATE_READY && started && player?.playWhenReady == true &&
            SystemClock.elapsedRealtime() - lastSeekAt > 4000
        ) onRebuffer()
        if (playbackState == Player.STATE_ENDED && isLive) {
            // a live playlist that ended: the channel's stream went away. A new session lets the server pick another stream
            handleFault(Fault(FaultKind.STALL))
            return
        }
        if (playbackState == Player.STATE_ENDED) {
            val end = max(positionSec(), spec.durationSec)
            if (started && !stopSent) {
                stopSent = true
                emit(PlayerEvents.STOP, at = end)
            }
            val next = spec.next
            when {
                next != null && spec.prefs.autoplayNext && spec.prefs.stillWatching -> {
                    // the web player pauses and asks after N autoplayed episodes in a row
                    emit(PlayerEvents.ENDED, at = end)
                    askStillWatching()
                    return
                }
                next != null && spec.prefs.autoplayNext -> emit(PlayerEvents.ENDED, episodeExtra("next", next, auto = true), at = end)
                else -> emit(PlayerEvents.ENDED, at = end)
            }
            close()
        }
    }

    override fun onIsPlayingChanged(isPlaying: Boolean) {
        playBtn.setImageResource(if (isPlaying) R.drawable.ic_pause else R.drawable.ic_play)
        playBtn.contentDescription = getString(if (isPlaying) R.string.pause else R.string.play)
        val p = player ?: return
        if (!isPlaying && started && !closing && p.playbackState == Player.STATE_READY && !p.playWhenReady) {
            emit(PlayerEvents.PAUSE)
            if (pausedAt == 0L) pausedAt = SystemClock.elapsedRealtime()
        }
        if (isPlaying) pausedAt = 0L
        updateSession()
        if (isPlaying) scheduleHide() else setControls(true)
    }

    override fun onPositionDiscontinuity(oldPosition: Player.PositionInfo, newPosition: Player.PositionInfo, reason: Int) {
        if (reason == Player.DISCONTINUITY_REASON_SEEK) lastSeekAt = SystemClock.elapsedRealtime()
        updateSession()
    }

    // ---------------------------------------------------------------- recovery (core/Recovery.kt decides, this carries it out)

    override fun onPlayerError(error: PlaybackException) {
        // live: the paused spot (or a slow load) fell out of the window the relay serves. Rejoin live; not a fault, until it keeps happening
        if (isLive && !tuning && error.errorCode == ExoFault.BEHIND_LIVE_WINDOW && behindWindowRetries < 5) {
            behindWindowRetries++
            val p = player ?: return
            if (pausedAt != 0L) Toast.makeText(this, R.string.back_at_live, Toast.LENGTH_SHORT).show()
            pausedAt = 0L
            p.seekToDefaultPosition()
            p.prepare()
            p.playWhenReady = true
            return
        }
        handleFault(ExoFault.fault(error.errorCode, httpStatus(error)), error)
    }

    private fun httpStatus(error: Throwable): Int? {
        var c: Throwable? = error
        while (c != null) {
            if (c is HttpDataSource.InvalidResponseCodeException) return c.responseCode
            c = c.cause
        }
        return null
    }

    private fun handleFault(f: Fault, error: PlaybackException? = null) {
        if (closing || failing || tuning) return
        val a = recovery.decide(f)
        when (a.step) {
            RecoveryStep.IGNORE -> Unit
            RecoveryStep.RETRY -> {
                retryPending = true
                buffering.visibility = View.VISIBLE
                ui.removeCallbacks(retryRun)
                ui.postDelayed(retryRun, a.delayMs)
            }
            RecoveryStep.RESESSION -> failOver(error, f, PlayerEvents.RECOVER_RESESSION, a.reason)
            RecoveryStep.WEB_FALLBACK -> failOver(error, f, PlayerEvents.RECOVER_WEB, a.reason)
            RecoveryStep.GIVE_UP -> failOver(error, f, null, a.reason)
        }
    }

    /** prepare again from where it stopped (the same URL: this is the "retry with backoff" step) */
    private fun retryPlayback() {
        val p = player ?: return
        if (closing) return
        val pos = p.currentPosition
        if (p.playbackState != Player.STATE_IDLE) p.stop()
        p.seekTo(pos)
        p.prepare()
        p.playWhenReady = true
    }

    /**
     * Retries are used up (or the stream link is dead): report the error with what should happen next and close. The web app
     * starts a new session at this position and hands it back ("resession"), plays it itself ("web"), or, without a hint, goes back.
     */
    private fun failOver(error: PlaybackException?, f: Fault, recover: String?, reason: String) {
        failing = true
        val code = error?.errorCodeName ?: f.kind.name
        val extra = linkedMapOf<String, Any?>("message" to "$reason [$code]", "code" to code)
        if (recover != null) extra["recover"] = recover else Toast.makeText(this, getString(R.string.playback_error, code), Toast.LENGTH_LONG).show()
        emit(PlayerEvents.ERROR, extra)
        close()
    }

    /** no play after a long pause without a fresh session: the transcode is reaped and the play token may be stale */
    private fun resumePlayback() {
        val p = player ?: return
        if (isLive) return resumeLive(p)
        if (pausedAt != 0L && recovery.longPause(SystemClock.elapsedRealtime() - pausedAt)) {
            pausedAt = 0L
            handleFault(Fault(FaultKind.LONG_PAUSE))
            return
        }
        p.play()
    }

    /**
     * Play after a pause on a live channel: right where it stopped while that spot (or what is already buffered for it) still joins the
     * window the relay serves, else rejoin live and say so (web/src/player/liveTimeshift.ts). No new session: live is exempt from the
     * long-pause re-session (the web player skips it too).
     */
    private fun resumeLive(p: ExoPlayer) {
        pausedAt = 0L
        val dur = liveWindowMs(p)
        val pos = p.currentPosition
        val target = LiveShift.resumeTarget(pos, if (dur > 0) LiveShift.Span(0, dur) else null, listOf(LiveShift.Span(pos, max(pos, p.bufferedPosition))))
        if (target != null) {
            p.seekToDefaultPosition()
            Toast.makeText(this, R.string.back_at_live, Toast.LENGTH_SHORT).show()
        }
        p.play()
    }

    // ---------------------------------------------------------------- adaptive quality (core/QualityGovernor.kt)

    /** the selected video group's renditions, ascending by bitrate; empty when there is a single one or a bitrate is unknown */
    private fun videoLevels(): List<Format> {
        val g = player?.currentTracks?.groups?.firstOrNull { it.type == C.TRACK_TYPE_VIDEO && it.isSelected } ?: return emptyList()
        val formats = (0 until g.length).filter { g.isTrackSupported(it) }.map { g.getTrackFormat(it) }
        if (formats.size < 2 || formats.any { it.bitrate == Format.NO_VALUE }) return emptyList()
        return formats.sortedBy { it.bitrate }
    }

    private fun currentLevel(levels: List<Format>): Int {
        val bitrate = player?.videoFormat?.bitrate ?: return -1
        var at = 0
        levels.forEachIndexed { i, f -> if (f.bitrate <= bitrate) at = i }
        return at
    }

    private fun applyCap(cap: Int, levels: List<Format>, stepDown: Boolean) {
        val max = if (cap < 0 || cap >= levels.size) Int.MAX_VALUE else levels[cap].bitrate
        trackSelector.setParameters(trackSelector.buildUponParameters().setMaxVideoBitrate(max).build())
        if (stepDown) Toast.makeText(this, R.string.lower_quality, Toast.LENGTH_SHORT).show()
    }

    private fun onRebuffer() {
        val levels = videoLevels()
        if (levels.size < 2) return
        governor.stall(SystemClock.elapsedRealtime(), currentLevel(levels), levels.size)?.let { applyCap(it.cap, levels, true) }
    }

    override fun onTracksChanged(tracks: Tracks) {
        if (!initialTracksApplied && tracks.groups.isNotEmpty()) {
            initialTracksApplied = true
            applyInitialAudio(tracks)
            applySubtitle(subtitleIndex, tracks)
        }
        val video = tracks.groups.firstOrNull { it.type == C.TRACK_TYPE_VIDEO && it.isSelected }
        val fmt = video?.let { g -> (0 until g.length).firstOrNull { g.isTrackSelected(it) }?.let { g.getTrackFormat(it) } }
        val fps = fmt?.frameRate ?: Format.NO_VALUE.toFloat()
        if (fps > 0 && fps != lastFps) {
            lastFps = fps
            matchFrameRate(fps)
        }
    }

    // ---------------------------------------------------------------- tracks

    /** the BFF chose the best audio for this device (e.g. TrueHD Atmos on a Shield, DD+ Atmos on a Fire TV) */
    private fun applyInitialAudio(tracks: Tracks) {
        val wanted = spec.audioIndex
        if (wanted != null && spec.isHls) return // a transcode/remux carries exactly the track the BFF asked Jellyfin for
        val groups = tracks.groups.filter { it.type == C.TRACK_TYPE_AUDIO }
        if (groups.size < 2) return
        val chosen = if (wanted != null) {
            val ordered = spec.audioTracks.sortedBy { it.index }
            val n = ordered.indexOfFirst { it.index == wanted }
            if (n < 0 || n >= groups.size) return
            groups[n]
        } else {
            // the BFF named none: the profile's language, then the richest track this device can play (core/AudioPick.kt)
            val i = AudioPick.best(groups.map { audioCandidate(it) }, spec.prefs.audioLang)
            if (i < 0) return
            groups[i]
        }
        val p = player ?: return
        p.trackSelectionParameters = p.trackSelectionParameters.buildUpon()
            .setOverrideForType(TrackSelectionOverride(chosen.mediaTrackGroup, 0))
            .build()
    }

    private fun audioCandidate(g: Tracks.Group): AudioCandidate {
        val f = g.getTrackFormat(0)
        return AudioCandidate(f.language, max(0, f.channelCount), f.sampleMimeType, (f.selectionFlags and C.SELECTION_FLAG_DEFAULT) != 0, g.isTrackSupported(0))
    }

    private fun applySubtitle(index: Int, tracks: Tracks = player?.currentTracks ?: Tracks.EMPTY) {
        val p = player ?: return
        subtitleIndex = index
        val b = p.trackSelectionParameters.buildUpon().clearOverridesOfType(C.TRACK_TYPE_TEXT)
        if (index < 0) {
            p.trackSelectionParameters = b.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true).build()
            return
        }
        b.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
        val text = tracks.groups.filter { it.type == C.TRACK_TYPE_TEXT }
        val external = text.firstOrNull { g -> g.length > 0 && g.getTrackFormat(0).id?.endsWith("ext-$index") == true }
        val group = external ?: run {
            // embedded (direct-played MKV/MP4): the n-th track of that language in file order
            val (lang, nth) = SubtitlePick.ordinalInLanguage(spec.subtitleTracks, index) ?: return@run null
            val embedded = text.filter { g -> g.length > 0 && g.getTrackFormat(0).id?.contains("ext-") != true }
            val sameLang = embedded.filter { g -> SubtitlePick.sameLanguage(g.getTrackFormat(0).language, lang) }
            sameLang.getOrNull(nth) ?: embedded.getOrNull(nth)
        }
        if (group != null) b.setOverrideForType(TrackSelectionOverride(group.mediaTrackGroup, 0))
        p.trackSelectionParameters = b.build()
    }

    // ---------------------------------------------------------------- frame rate

    private fun matchFrameRate(fps: Float) {
        if (!prefs.frameRateMatching) return
        val nominal = FrameRateMatcher.nominal(fps)
        if (Build.VERSION.SDK_INT >= 31) {
            val surface = (playerView.videoSurfaceView as? SurfaceView)?.holder?.surface
            if (surface != null && surface.isValid) {
                // ALWAYS = also non-seamless switches (a brief HDMI blank), as the user's "match content frame rate" allows
                surface.setFrameRate(nominal, Surface.FRAME_RATE_COMPATIBILITY_FIXED_SOURCE, Surface.CHANGE_FRAME_RATE_ALWAYS)
                return
            }
        }
        // Fire OS 6/7/8 and Android TV ≤ 11: ask for the matching display mode for this window
        val d = DeviceProbe.display(this) ?: return
        val cur = DeviceProbe.currentMode(d) ?: return
        val mode = FrameRateMatcher.pick(DeviceProbe.modes(d), cur, nominal) ?: return
        window.attributes = window.attributes.also { it.preferredDisplayModeId = mode.id }
    }

    // ---------------------------------------------------------------- transport

    private fun onTick() {
        val p = player ?: return
        val now = SystemClock.elapsedRealtime()
        val pos = p.currentPosition
        val dur = if (isLive) liveWindowMs(p) else if (p.duration > 0) p.duration else (spec.durationSec * 1000).roundToLong()
        scrub.durationMs = dur
        scrub.positionMs = pos
        scrub.bufferedMs = p.bufferedPosition
        if (isLive) {
            // channel up/down: tune once the presses went quiet; while tuning wait for the web app's new session
            zap?.due(now)?.let { tuneChannel(it) }
            if (tuning) {
                if (now - tuningSince > TUNE_TIMEOUT_MS) {
                    Toast.makeText(this, R.string.channel_failed, Toast.LENGTH_LONG).show()
                    close()
                    return
                }
                updateLiveBar(now)
                return
            }
            liveTick(p, pos, dur, now)
        } else {
            val shown = scrubTarget ?: pos
            elapsed.text = formatClock(shown)
            remaining.text = "-${formatClock(max(0L, dur - shown))}"
        }
        val seg = Segments.active(spec.segments, pos / 1000.0)
        if (seg != activeSegment) {
            activeSegment = seg
            if (seg == null) skip.visibility = View.GONE else {
                skip.text = Segments.label(seg, spec.next != null)
                skip.visibility = View.VISIBLE
                if (controls.visibility != View.VISIBLE && panel.visibility != View.VISIBLE) skip.requestFocus()
            }
        }
        if (clock.due(now, p.isPlaying) && started) emit(PlayerEvents.PROGRESS)
        if (!started || closing) return
        // up next: the countdown card in the credits (core/UpNext.kt)
        if (spec.next != null) {
            val near = UpNext.nearEnd(pos / 1000.0, dur / 1000.0, creditsAtSec)
            when (upNext.update(now, near, p.isPlaying)) {
                UpNextStep.SHOW -> showUpNext()
                UpNextStep.UPDATE -> upnextKicker.text = getString(R.string.next_episode_in, upNext.secondsLeft)
                UpNextStep.HIDE -> hideUpNext()
                UpNextStep.ADVANCE -> {
                    hideUpNext()
                    advanceToNext(auto = true)
                    return
                }
                UpNextStep.ASK_STILL_WATCHING -> {
                    hideUpNext()
                    askStillWatching()
                }
                UpNextStep.NONE -> Unit
            }
            if (upNext.showing) skip.visibility = View.GONE
        }
        // stall watchdog, "playback has been fine" for the recovery counters, and the governor's way back up
        // (a live window slides: the position inside it barely moves while the picture plays, so the watchdog follows the position in the stream)
        val watched = if (isLive) pos + livePeriodOffsetMs(p) else pos
        if (!retryPending && stallWatch.update(now, p.playWhenReady && (p.playbackState == Player.STATE_BUFFERING || p.playbackState == Player.STATE_READY), watched)) {
            handleFault(Fault(FaultKind.STALL))
        }
        if (p.isPlaying) {
            if (goodSince == 0L) goodSince = now else if (now - goodSince >= RecoveryOptions().healthyMs) {
                recovery.healthy()
                behindWindowRetries = 0
                goodSince = now
            }
            // a channel that started slowly begins on the lowest rendition; once it plays cleanly, ABR may climb
            if (forceLowest && goodSince != 0L && now - goodSince >= SAFE_START_MS) {
                forceLowest = false
                trackSelector.setParameters(trackSelector.buildUponParameters().setForceLowestBitrate(false).build())
            }
            if (governor.cap >= 0) {
                val levels = videoLevels()
                governor.healthy(now, levels.size)?.let { applyCap(it.cap, levels, false) }
            }
        } else {
            goodSince = 0L
        }
    }

    // ---------------------------------------------------------------- live TV (core/Live.kt holds the rules)

    /** the DVR window the relay serves, as the player sees it (ms); 0 until the first playlist is in */
    private fun liveWindowMs(p: ExoPlayer): Long {
        val d = p.duration
        return if (d == C.TIME_UNSET || d <= 0L) 0L else d
    }

    /** where "live" is inside that window: the player's default position (the target offset behind the newest segment) */
    private fun liveDefaultMs(p: ExoPlayer): Long {
        val t = p.currentTimeline
        if (t.isEmpty) return liveWindowMs(p)
        val dp = t.getWindow(p.currentMediaItemIndex, tlWindow).defaultPositionMs
        return if (dp == C.TIME_UNSET) liveWindowMs(p) else dp
    }

    /** where the live window starts inside the stream (ms): window position + this = a position that only ever grows while playing */
    private fun livePeriodOffsetMs(p: ExoPlayer): Long {
        val t = p.currentTimeline
        return if (t.isEmpty) 0L else t.getWindow(p.currentMediaItemIndex, tlWindow).positionInFirstPeriodMs
    }

    private fun setLine(tv: TextView, text: String) {
        if (tv.text.toString() != text) tv.text = text
        tv.visibility = if (text.isEmpty()) View.GONE else View.VISIBLE
    }

    private fun liveTick(p: ExoPlayer, pos: Long, dur: Long, now: Long) {
        val def = liveDefaultMs(p)
        val shown = scrubTarget ?: pos
        val behind = LiveShift.behindMs(def, shown)
        val atLive = behind <= LiveShift.AT_LIVE_MS
        elapsed.text = LiveShift.behindLabel(behind)
        remaining.text = if (atLive) getString(R.string.live_pill_dot) else ""
        goLive.visibility = if (atLive) View.GONE else View.VISIBLE
        // paused: say honestly how long this spot stays resumable (web: pauseNote)
        val paused = started && p.playbackState == Player.STATE_READY && !p.playWhenReady
        val realBehind = LiveShift.behindMs(def, pos)
        val centre = if (paused && realBehind > 500L) {
            val held = listOf(LiveShift.Span(pos, max(pos, p.bufferedPosition)))
            LiveShift.pauseNote(realBehind / 1000.0, LiveShift.pauseTimeLeftSec(pos, if (dur > 0) LiveShift.Span(0, dur) else null, held))
        } else {
            spec.qualityLine ?: spec.quality
        }
        if (quality.text.toString() != centre) quality.text = centre
        updateLiveBar(now)
    }

    /** the compact channel bar: number, name, LIVE, now (with progress) and next; with the controls, and a few seconds after a zap */
    private fun updateLiveBar(now: Long) {
        val live = spec.live ?: return
        val show = controls.visibility == View.VISIBLE || now < liveBarUntil || tuning || zap?.waiting == true
        liveBar.visibility = if (show) View.VISIBLE else View.GONE
        if (!show) return
        val target = zap?.highlighted ?: tuningTarget
        if (target != null) {
            // the channel the presses landed on (its programme is only known once it is tuned)
            setLine(liveBarNum, target.number)
            setLine(liveBarName, target.name)
            liveBarPill.visibility = View.GONE
            setLine(liveBarNow, if (tuning) getString(R.string.tuning) else "")
            liveBarProgress.visibility = View.GONE
            setLine(liveBarNext, "")
            return
        }
        val wall = System.currentTimeMillis()
        val (np, nx) = LiveGuide.nowNext(live.now, live.next, wall)
        setLine(liveBarNum, live.number)
        setLine(liveBarName, live.name)
        liveBarPill.visibility = View.VISIBLE
        setLine(liveBarNow, np?.let { "${it.title}  ${LiveGuide.clock(it.startMs)} \u2013 ${LiveGuide.clock(it.endMs)}" } ?: "")
        liveBarProgress.visibility = if (np != null) View.VISIBLE else View.GONE
        liveBarProgress.progress = (LiveGuide.progress(np, wall) * 1000).toInt()
        setLine(liveBarNext, nx?.let { getString(R.string.next_programme, LiveGuide.clock(it.startMs), it.title) } ?: "")
    }

    /** Go live: back to the live position (a few segments behind the newest, like a fresh tune) */
    private fun rejoinLive() {
        val p = player ?: return
        ui.removeCallbacks(commitScrub)
        scrubTarget = null
        scrub.scrubMs = null
        updateTrick(null)
        lastSeekAt = SystemClock.elapsedRealtime()
        p.seekToDefaultPosition()
        p.play()
        scheduleHide()
    }

    /** a channel key / button press: moves the highlight in the channel bar; the channel is tuned once the presses went quiet */
    private fun zapPress(dir: Int) {
        val z = zap ?: return
        if (tuning || closing) return
        val now = SystemClock.elapsedRealtime()
        z.press(now, dir) ?: return
        liveBarUntil = now + 4000
        updateLiveBar(now)
    }

    /**
     * Leave this channel: stop its stream (the web app reports the stop to the BFF, which frees the screen and closes the channel's
     * stream), ask the web app for the new channel's session, and wait for it in [onNewIntent]. The web app answers by handing a
     * session over, or, when the new channel needs your ads / the venue overlay, by closing this player.
     */
    private fun tuneChannel(ch: LiveChannelSpec) {
        val p = player ?: return
        ui.removeCallbacks(retryRun)
        sendStop()
        emit(PlayerEvents.ZAP, mapOf("channelId" to ch.id))
        tuning = true
        tuningSince = SystemClock.elapsedRealtime()
        tuningTarget = ch
        retryPending = false
        liveBarUntil = tuningSince + 4000
        p.stop()
        p.clearMediaItems()
        buffering.visibility = View.VISIBLE
        updateSession()
    }

    /** the web app's answer to a zap: the new channel's session (singleTop delivers it here instead of opening a second player) */
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        val next = try {
            intent.getStringExtra(EXTRA_SPEC)?.let { PlaySpec.parse(it) }
        } catch (_: IllegalArgumentException) {
            null
        }
        // only a live zap hands this player a new session; anything else is not for an open player
        if (next == null || next.live == null || !tuning || closing) return
        setIntent(intent)
        spec = next
        resetSession()
        bindSpec()
        updateSessionMetadata()
        startLive()
        updateSession()
    }

    // ---------------------------------------------------------------- up next / still watching

    private fun showUpNext() {
        val n = spec.next ?: return
        upnextTitle.text = n.label
        upnextKicker.text = getString(R.string.next_episode_in, upNext.secondsLeft)
        upnext.visibility = View.VISIBLE
        skip.visibility = View.GONE
        if (panel.visibility != View.VISIBLE) upnextPlay.requestFocus()
    }

    private fun hideUpNext() {
        if (upnext.visibility != View.VISIBLE) return
        upnext.visibility = View.GONE
        if (activeSegment != null) skip.visibility = View.VISIBLE
        if (controls.visibility == View.VISIBLE) scrub.requestFocus() else if (skip.visibility == View.VISIBLE) skip.requestFocus()
    }

    /** "Watch credits": the card goes away until the credits are left and entered again */
    private fun dismissUpNext() {
        upNext.dismiss()
        hideUpNext()
    }

    private fun askStillWatching() {
        player?.pause()
        setControls(true)
        showPanel(
            getString(R.string.still_watching),
            listOf(
                getString(R.string.keep_watching) to { advanceToNext(auto = true, reset = true) },
                getString(R.string.stop_watching) to { close() },
            ),
        )
    }

    private fun goPrevious() {
        val p = spec.prev
        when (TransportRules.previous(positionSec(), p != null, spec.chapters.isNotEmpty())) {
            TransportRules.Previous.PREVIOUS_EPISODE -> goPreviousEpisode()
            TransportRules.Previous.PREVIOUS_CHAPTER -> seekTo(((Chapters.previousStart(spec.chapters, positionSec()) ?: 0.0) * 1000).roundToLong())
            TransportRules.Previous.RESTART -> seekTo(0)
        }
    }

    private fun goPreviousEpisode() {
        val p = spec.prev ?: return
        sendStop()
        close(episodeExtra("prev", p))
    }

    // ---------------------------------------------------------------- scrub preview (trickplay)

    private fun prefetchTrick() {
        val tp = spec.trickplay ?: return
        trickLoader?.request(tp.tile(positionSec()).sheet)
    }

    private fun onTrickSheet() {
        scrubTarget?.let { updateTrick(it) }
    }

    /** the thumbnail + time (+ chapter) over the scrub bar for [ms]; null hides it */
    private fun updateTrick(ms: Long?) {
        if (ms == null) {
            trick.visibility = View.GONE
            return
        }
        val tp = spec.trickplay
        val loader = trickLoader
        var sheet: Bitmap? = null
        var crop: Rect? = null
        if (tp != null && loader != null) {
            val tile = tp.tile(ms / 1000.0)
            val bmp = loader.get(tile.sheet)
            if (bmp == null) loader.request(tile.sheet) else {
                val r = Rect(tile.left, tile.top, tile.left + tile.width, tile.top + tile.height)
                // a sheet that is smaller than declared (resized upstream) would crop garbage: show the label only
                if (r.right <= bmp.width && r.bottom <= bmp.height) {
                    sheet = bmp
                    crop = r
                }
                if (tile.sheet + 1 < tp.sheetCount) loader.request(tile.sheet + 1)
            }
        }
        val aspect = if (tp != null) tp.width.toFloat() / tp.height else 16f / 9f
        val label = if (isLive) liveScrubLabel(ms) else formatClock(ms)
        trick.show(sheet, crop, aspect, label, if (isLive) null else Chapters.at(spec.chapters, ms / 1000.0)?.name)
        trick.visibility = View.VISIBLE
        val dur = max(1L, scrub.durationMs)
        val barW = scrub.width - scrub.paddingLeft - scrub.paddingRight
        val cx = transportBar.left + scrub.left + scrub.paddingLeft + barW * (ms.coerceIn(0L, dur).toFloat() / dur)
        val gutter = resources.getDimension(R.dimen.gutter)
        val maxX = max(gutter, controls.width - gutter - trick.frameWidth)
        trick.translationX = (cx - trick.frameWidth / 2f).coerceIn(gutter, maxX)
    }

    /** live: "−0:42" behind live, "LIVE" at it */
    private fun liveScrubLabel(ms: Long): String {
        val p = player ?: return ""
        return LiveShift.behindLabel(LiveShift.behindMs(liveDefaultMs(p), ms)).ifEmpty { getString(R.string.live_pill) }
    }

    // ---------------------------------------------------------------- media session (voice remote, media keys, now playing)

    @Suppress("DEPRECATION")
    private fun buildMediaSession() {
        val s = MediaSession(this, "evsiu-player")
        // API < 26 still needs the flags; later versions ignore them
        s.setFlags(MediaSession.FLAG_HANDLES_MEDIA_BUTTONS or MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS)
        s.setCallback(
            object : MediaSession.Callback() {
                override fun onPlay() = resumePlayback()
                override fun onPause() {
                    player?.pause()
                }
                override fun onStop() = close()
                override fun onSeekTo(pos: Long) = seekTo(pos.coerceAtLeast(0L))
                override fun onFastForward() = seekBy(30_000)
                override fun onRewind() = seekBy(-10_000)
                override fun onSkipToNext() {
                    if (isLive) zapPress(1) else if (spec.next != null) advanceToNext(auto = false)
                }
                override fun onSkipToPrevious() {
                    if (isLive) zapPress(-1) else goPrevious()
                }
            },
        )
        s.isActive = true
        mediaSession = s
        updateSessionMetadata()
        updateSession()
    }

    @Suppress("DEPRECATION")
    private fun updateSessionMetadata() {
        val b = MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, spec.live?.let { listOf(it.number, it.name).filter { x -> x.isNotEmpty() }.joinToString("  ") } ?: spec.title)
            .putString(MediaMetadata.METADATA_KEY_ARTIST, spec.live?.now?.title ?: spec.subtitle ?: "")
        // a live channel has no length
        if (!isLive) b.putLong(MediaMetadata.METADATA_KEY_DURATION, (spec.durationSec * 1000).roundToLong())
        mediaSession?.setMetadata(b.build())
    }

    private fun updateSession() {
        val s = mediaSession ?: return
        val p = player ?: return
        val state = when {
            closing || failing -> PlaybackState.STATE_STOPPED
            p.playbackState == Player.STATE_BUFFERING -> PlaybackState.STATE_BUFFERING
            p.isPlaying -> PlaybackState.STATE_PLAYING
            p.playbackState == Player.STATE_ENDED -> PlaybackState.STATE_STOPPED
            else -> PlaybackState.STATE_PAUSED
        }
        var actions = PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or PlaybackState.ACTION_STOP or
            PlaybackState.ACTION_SEEK_TO or PlaybackState.ACTION_FAST_FORWARD or PlaybackState.ACTION_REWIND or PlaybackState.ACTION_SKIP_TO_PREVIOUS
        if (spec.next != null || zap != null) actions = actions or PlaybackState.ACTION_SKIP_TO_NEXT
        val speed = if (p.isPlaying) p.playbackParameters.speed else 0f
        s.setPlaybackState(PlaybackState.Builder().setActions(actions).setState(state, p.currentPosition, speed, SystemClock.elapsedRealtime()).build())
    }

    private fun formatClock(ms: Long): String {
        val s = ms / 1000
        val h = s / 3600
        val m = (s % 3600) / 60
        val sec = s % 60
        return if (h > 0) String.format(java.util.Locale.US, "%d:%02d:%02d", h, m, sec) else String.format(java.util.Locale.US, "%d:%02d", m, sec)
    }

    private fun setControls(visible: Boolean) {
        controls.visibility = if (visible) View.VISIBLE else View.GONE
        if (visible) {
            if (currentFocus == null || currentFocus == playerView) scrub.requestFocus()
            prefetchTrick()
            scheduleHide()
        } else {
            commitScrub()
            if (skip.visibility == View.VISIBLE) skip.requestFocus()
        }
    }

    private fun scheduleHide() {
        ui.removeCallbacks(hide)
        ui.postDelayed(hide, HIDE_AFTER_MS)
    }

    private fun togglePlay() {
        val p = player ?: return
        if (scrubTarget != null) return commitScrub()
        if (p.isPlaying) p.pause() else resumePlayback()
    }

    private fun seekTo(ms: Long) {
        val p = player ?: return
        // live: only inside the window the relay serves (the web: win.a .. win.b - 1); nothing until the window is known
        val target = if (isLive) (LiveShift.clampSeek(ms, liveWindowMs(p)) ?: return) else ms
        lastSeekAt = SystemClock.elapsedRealtime()
        p.seekTo(target)
    }

    private fun seekBy(deltaMs: Long) {
        val p = player ?: return
        seekTo(max(0L, p.currentPosition + deltaMs))
        scheduleHide()
    }

    private fun scrubBy(deltaMs: Long) {
        val p = player ?: return
        val window = if (isLive) liveWindowMs(p) else 0L
        if (isLive && window <= 0L) return
        val dur = if (isLive) window else if (p.duration > 0) p.duration else Long.MAX_VALUE
        val t = ((scrubTarget ?: p.currentPosition) + deltaMs).coerceIn(0L, dur)
        scrubTarget = t
        scrub.scrubMs = t
        elapsed.text = if (isLive) LiveShift.behindLabel(LiveShift.behindMs(liveDefaultMs(p), t)) else formatClock(t)
        updateTrick(t)
        ui.removeCallbacks(commitScrub)
        ui.postDelayed(commitScrub, SCRUB_COMMIT_MS)
        scheduleHide()
    }

    private fun commitScrub() {
        ui.removeCallbacks(commitScrub)
        val t = scrubTarget ?: return
        scrubTarget = null
        scrub.scrubMs = null
        updateTrick(null)
        seekTo(t)
    }

    private fun skipSegment() {
        val seg = activeSegment ?: return
        val next = spec.next
        if (seg.type == "Outro" && next != null) return advanceToNext(auto = false)
        seekTo((seg.endSec * 1000).roundToLong())
    }

    // ---------------------------------------------------------------- panels (resume, subtitles, audio, info)

    private fun showPanel(title: String, items: List<Pair<String, () -> Unit>>, selected: Int = 0) {
        panelTitle.text = title
        panelItems.removeAllViews()
        val views = items.map { (label, action) ->
            Button(this, null, 0, R.style.Evsiu_Capsule).apply {
                text = label
                isAllCaps = false
                gravity = android.view.Gravity.START or android.view.Gravity.CENTER_VERTICAL
                layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).also { it.topMargin = (4 * resources.displayMetrics.density).toInt() }
                setOnClickListener { action() }
            }
        }
        views.forEach { panelItems.addView(it) }
        // a long list (chapters, info) scrolls instead of running off the screen
        val dp = resources.displayMetrics.density
        panelItems.measure(View.MeasureSpec.makeMeasureSpec((336 * dp).toInt(), View.MeasureSpec.AT_MOST), View.MeasureSpec.UNSPECIFIED)
        val maxH = (root.height * 0.55f).toInt()
        panelScroll.layoutParams = panelScroll.layoutParams.also {
            it.height = if (maxH > 0 && panelItems.measuredHeight > maxH) maxH else android.view.ViewGroup.LayoutParams.WRAP_CONTENT
        }
        panel.visibility = View.VISIBLE
        ui.removeCallbacks(hide)
        views.getOrNull(selected.coerceIn(0, max(0, views.size - 1)))?.requestFocus()
    }

    private fun hidePanel() {
        if (panel.visibility != View.VISIBLE) return
        panel.visibility = View.GONE
        panelItems.removeAllViews()
        if (controls.visibility == View.VISIBLE) scrub.requestFocus()
        scheduleHide()
    }

    private fun showResumePanel() {
        showPanel(
            spec.title,
            listOf(
                getString(R.string.resume_from, formatClock((spec.startSec * 1000).roundToLong())) to { start(spec.startSec) },
                getString(R.string.start_over) to { start(0.0) },
            ),
        )
    }

    /** the chapter list: tap / select one to jump to it (VOD with two or more chapters) */
    private fun showChaptersPanel() {
        val chapters = spec.chapters
        if (isLive || chapters.size < 2) return
        val here = Chapters.at(chapters, positionSec())
        val items = chapters.map { c ->
            val at = (c.startSec * 1000).roundToLong()
            "${formatClock(at)}   ${c.name.ifEmpty { getString(R.string.chapters) }}" to {
                seekTo(at)
                hidePanel()
            }
        }
        showPanel(getString(R.string.chapters), items, chapters.indexOf(here).coerceAtLeast(0))
    }

    private fun showSubtitlePanel() {
        val tracks = spec.subtitleTracks.filter { it.format != "burn-in" }
        val items = mutableListOf<Pair<String, () -> Unit>>(getString(R.string.subtitles_off) to {
            applySubtitle(-1)
            hidePanel()
        })
        tracks.forEach { t ->
            items += t.label.ifEmpty { t.language } to {
                applySubtitle(t.index)
                hidePanel()
            }
        }
        val sizeName = when (subtitleSize()) {
            "small" -> R.string.size_small
            "large" -> R.string.size_large
            else -> R.string.size_medium
        }
        items += getString(R.string.subtitle_size, getString(sizeName)) to {
            prefs.subtitleSize = SubtitleLook.nextSize(subtitleSize())
            applySubtitleLook()
            showSubtitlePanel()
        }
        showPanel(getString(R.string.subtitles), items, 1 + tracks.indexOfFirst { it.index == subtitleIndex }.coerceAtLeast(-1))
    }

    private fun showAudioPanel() {
        val p = player ?: return
        val groups = p.currentTracks.groups.filter { it.type == C.TRACK_TYPE_AUDIO }
        val items = groups.map { g ->
            val f = g.getTrackFormat(0)
            val label = listOfNotNull(f.label, f.language?.uppercase(), AudioPick.codecName(f.sampleMimeType), AudioPick.channelLabel(f.channelCount)).distinct().joinToString(" · ")
            label to {
                p.trackSelectionParameters = p.trackSelectionParameters.buildUpon().setOverrideForType(TrackSelectionOverride(g.mediaTrackGroup, 0)).build()
                hidePanel()
            }
        }
        if (items.isEmpty()) return
        showPanel(getString(R.string.audio), items, groups.indexOfFirst { it.isSelected }.coerceAtLeast(0))
    }

    private fun audioName(f: Format): String? = AudioPick.codecName(f.sampleMimeType)

    /** What is really reaching the TV and soundbar (for the Fire TV test plan: Atmos, HDR, frame rate). */
    private fun showInfoPanel() {
        val p = player ?: return
        val v = p.videoFormat
        val a = p.audioFormat
        val ac = AudioCapabilities.getCapabilities(this, AudioAttributes.DEFAULT, null, emptyList())
        val encoding = a?.sampleMimeType?.let { MimeTypes.getEncoding(it, a.codecs) } ?: C.ENCODING_INVALID
        val pass = encoding != C.ENCODING_INVALID && ac.supportsEncoding(encoding)
        val transfer = when (v?.colorInfo?.colorTransfer) {
            C.COLOR_TRANSFER_ST2084 -> if (v.sampleMimeType == MimeTypes.VIDEO_DOLBY_VISION) "Dolby Vision" else "HDR10 / HDR10+ (PQ)"
            C.COLOR_TRANSFER_HLG -> "HLG"
            else -> "SDR"
        }
        val mode = DeviceProbe.currentMode(DeviceProbe.display(this))
        val lines = mutableListOf<String>()
        spec.qualityLine?.let { lines += it }
        lines += spec.qualityWhy
        if (v != null) lines += "Video: ${v.width}×${v.height} ${v.sampleMimeType?.substringAfter('/')} ${if (v.frameRate > 0) "%.3f fps".format(java.util.Locale.US, v.frameRate) else ""} · $transfer"
        if (a != null) lines += "Audio: ${audioName(a)} ${a.channelCount}ch · ${if (pass) "passthrough (bitstream to the TV/soundbar)" else "decoded on this device"}"
        if (mode != null) lines += "Display: ${mode.width}×${mode.height} @ ${"%.3f".format(java.util.Locale.US, mode.refreshHz)} Hz"
        val items = mutableListOf<Pair<String, () -> Unit>>()
        lines.forEach { items += it to {} }
        items += "${getString(R.string.afr)}: ${getString(if (prefs.frameRateMatching) R.string.on else R.string.off)}" to {
            prefs.frameRateMatching = !prefs.frameRateMatching
            showInfoPanel()
        }
        items += "${getString(R.string.tunneling)}: ${getString(if (prefs.tunneling) R.string.on else R.string.off)}" to {
            prefs.tunneling = !prefs.tunneling
            Toast.makeText(this, R.string.tunneling_body, Toast.LENGTH_SHORT).show()
            showInfoPanel()
        }
        showPanel(getString(R.string.info), items, items.size - 2)
    }

    // ---------------------------------------------------------------- touch (phones / tablets; the D-pad path above is untouched)

    private fun hits(v: View, rawX: Float, rawY: Float): Boolean {
        if (v.visibility != View.VISIBLE) return false
        val at = IntArray(2)
        v.getLocationOnScreen(at)
        return rawX >= at[0] && rawX <= at[0] + v.width && rawY >= at[1] && rawY <= at[1] + v.height
    }

    /** a touch that starts on the transport, a panel, the skip button or the up-next card belongs to that view, not to the tap gestures */
    private fun onChrome(ev: MotionEvent): Boolean =
        (controls.visibility == View.VISIBLE && hits(transportBar, ev.rawX, ev.rawY)) || hits(panel, ev.rawX, ev.rawY) ||
            hits(skip, ev.rawX, ev.rawY) || hits(upnext, ev.rawX, ev.rawY)

    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
        if (!::root.isInitialized) return super.dispatchTouchEvent(ev)
        when (ev.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                downOnChrome = onChrome(ev)
                downX = ev.x
                downY = ev.y
                moved = false
                if (controls.visibility == View.VISIBLE) scheduleHide()
            }
            MotionEvent.ACTION_MOVE -> {
                val slop = ViewConfiguration.get(this).scaledTouchSlop
                if (abs(ev.x - downX) > slop || abs(ev.y - downY) > slop) moved = true
            }
            MotionEvent.ACTION_UP -> if (!downOnChrome && !moved) onScreenTap(ev.x)
        }
        return super.dispatchTouchEvent(ev)
    }

    private fun onScreenTap(x: Float) {
        // a tap outside an open list is "Back" for it (not for the resume question: that one needs an answer)
        if (panel.visibility == View.VISIBLE) {
            if (started || player?.playbackState != Player.STATE_IDLE) hidePanel()
            return
        }
        if (tuning || closing) return
        when (tap.tap(SystemClock.elapsedRealtime(), x, root.width.toFloat())) {
            TapTracker.Action.WAIT -> {
                val seq = tap.seq
                ui.postDelayed({ if (tap.singleDue(seq)) toggleControls() }, 300L)
            }
            TapTracker.Action.SEEK_BACK -> doubleTapSeek(-10_000L)
            TapTracker.Action.SEEK_FORWARD -> doubleTapSeek(10_000L)
            TapTracker.Action.TOGGLE_PLAY -> togglePlay()
        }
    }

    private fun toggleControls() {
        if (upnext.visibility == View.VISIBLE && controls.visibility != View.VISIBLE) return
        setControls(controls.visibility != View.VISIBLE)
    }

    /** double-tap left / right: -10 / +10 s, adding up while the taps keep coming, with a "+20 s" hint on that side */
    private fun doubleTapSeek(deltaMs: Long) {
        val now = SystemClock.elapsedRealtime()
        hintTotalMs = if (now - hintAt < 900L && (hintTotalMs < 0) == (deltaMs < 0)) hintTotalMs + deltaMs else deltaMs
        hintAt = now
        seekBy(deltaMs)
        val lp = seekHint.layoutParams as FrameLayout.LayoutParams
        lp.gravity = Gravity.CENTER_VERTICAL or (if (deltaMs < 0) Gravity.START else Gravity.END)
        lp.marginStart = if (deltaMs < 0) root.width / 8 else 0
        lp.marginEnd = if (deltaMs < 0) 0 else root.width / 8
        seekHint.layoutParams = lp
        seekHint.text = TapTracker.hintText(hintTotalMs)
        seekHint.visibility = View.VISIBLE
        ui.removeCallbacks(hideHint)
        ui.postDelayed(hideHint, 700L)
    }

    /** a finger on the scrub bar: follows it with the preview, seeks when it lifts */
    private fun touchScrub(ms: Long?, done: Boolean) {
        ui.removeCallbacks(commitScrub)
        ui.removeCallbacks(hide)
        if (ms == null) {
            scrubTarget = null
            scrub.scrubMs = null
            updateTrick(null)
            scheduleHide()
            return
        }
        scrubTarget = ms
        scrub.scrubMs = ms
        val p = player
        elapsed.text = if (isLive && p != null) LiveShift.behindLabel(LiveShift.behindMs(liveDefaultMs(p), ms)) else formatClock(ms)
        updateTrick(ms)
        if (done) {
            commitScrub()
            scheduleHide()
        }
    }

    /** phones: the status and navigation bars stay out of the picture (a swipe from the edge shows them for a moment); a no-op on TVs */
    @Suppress("DEPRECATION")
    private fun applyImmersive() {
        if (Build.VERSION.SDK_INT >= 30) {
            window.insetsController?.let {
                it.hide(WindowInsets.Type.systemBars())
                it.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            }
        } else {
            window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_LAYOUT_STABLE or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
                View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) applyImmersive()
    }

    // ---------------------------------------------------------------- keys

    // Back is handled through OnBackInvokedCallback on API 33+ (TvActivity); this key path only serves Fire OS 7/8 (API 28–30).
    @android.annotation.SuppressLint("GestureBackNavigation")
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.keyCode == KeyEvent.KEYCODE_BACK) return super.dispatchKeyEvent(event)
        if (event.action != KeyEvent.ACTION_DOWN) return super.dispatchKeyEvent(event)
        if (panel.visibility == View.VISIBLE) return super.dispatchKeyEvent(event)
        if (tuning) return true // a channel is being tuned: only Back (above) does anything
        val controlsVisible = controls.visibility == View.VISIBLE
        val focus = currentFocus
        val inButtons = controlsVisible && focus != null && focus != scrub && focus != playerView
        val skipFocused = focus == skip && skip.visibility == View.VISIBLE
        val cardFocused = upnext.visibility == View.VISIBLE && (focus == upnextPlay || focus == upnextStay)
        val action = KeyMap.action(event.keyCode, inButtons || skipFocused || cardFocused)
        // (channel keys show the channel bar, not the transport)
        val zapKey = isLive && (action == PlayerAction.CHANNEL_UP || action == PlayerAction.CHANNEL_DOWN || action == PlayerAction.NEXT || action == PlayerAction.PREVIOUS)
        if (!controlsVisible && action != PlayerAction.NONE && action != PlayerAction.BACK && !skipFocused && !cardFocused && !zapKey) setControls(true)
        when (action) {
            PlayerAction.PLAY_PAUSE -> togglePlay()
            PlayerAction.PLAY -> resumePlayback()
            PlayerAction.PAUSE -> player?.pause()
            PlayerAction.STOP -> close()
            PlayerAction.SEEK_BACK -> scrubBy(-KeyMap.seekStepSec(event.repeatCount) * 1000L)
            PlayerAction.SEEK_FORWARD -> scrubBy(KeyMap.seekStepSec(event.repeatCount) * 1000L)
            PlayerAction.SKIP_BACK_BIG -> scrubBy(-600_000)
            PlayerAction.SKIP_FORWARD_BIG -> scrubBy(600_000)
            // live: Next / Previous are Channel down / up (remotes without channel keys); Channel keys do nothing on a film
            PlayerAction.NEXT -> if (isLive) zapPress(1) else if (spec.next != null) advanceToNext(auto = false)
            PlayerAction.PREVIOUS -> if (isLive) zapPress(-1) else goPrevious()
            PlayerAction.CHANNEL_UP -> if (isLive) zapPress(-1)
            PlayerAction.CHANNEL_DOWN -> if (isLive) zapPress(1)
            PlayerAction.INFO -> showInfoPanel()
            PlayerAction.SUBTITLES -> showSubtitlePanel()
            PlayerAction.AUDIO -> showAudioPanel()
            PlayerAction.SHOW_CONTROLS -> if (controlsVisible) return super.dispatchKeyEvent(event)
            PlayerAction.SELECT, PlayerAction.UP, PlayerAction.DOWN, PlayerAction.NONE, PlayerAction.BACK -> {
                if (controlsVisible) scheduleHide()
                return super.dispatchKeyEvent(event)
            }
        }
        return true
    }

    override fun onBack() {
        when {
            upnext.visibility == View.VISIBLE -> dismissUpNext()
            panel.visibility == View.VISIBLE -> {
                hidePanel()
                // Back on the resume question means "not now"
                if (!started && player?.playbackState == Player.STATE_IDLE) close()
            }
            scrubTarget != null -> {
                ui.removeCallbacks(commitScrub)
                scrubTarget = null
                scrub.scrubMs = null
                updateTrick(null)
            }
            controls.visibility == View.VISIBLE && player?.isPlaying == true -> setControls(false)
            else -> close()
        }
    }

    // ---------------------------------------------------------------- lifecycle

    override fun onStop() {
        super.onStop()
        // Home / input switch: stop like the web player does on unload (progress is saved through the BFF)
        if (!isFinishing) close()
    }

    override fun onDestroy() {
        ui.removeCallbacksAndMessages(null)
        if (::spec.isInitialized) {
            sendStop()
            if (!closing) emit(PlayerEvents.CLOSED)
        }
        if (Build.VERSION.SDK_INT >= 31 && ::playerView.isInitialized) {
            (playerView.videoSurfaceView as? SurfaceView)?.holder?.surface?.takeIf { it.isValid }?.setFrameRate(0f, Surface.FRAME_RATE_COMPATIBILITY_DEFAULT, Surface.CHANGE_FRAME_RATE_ONLY_IF_SEAMLESS)
        }
        PlayerHub.closeQuietly = null
        trickLoader?.close()
        mediaSession?.let {
            it.isActive = false
            it.release()
        }
        mediaSession = null
        player?.removeListener(this)
        player?.release()
        player = null
        PlayerHub.playing = false
        super.onDestroy()
    }
}
