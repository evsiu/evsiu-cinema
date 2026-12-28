package com.evsiu.cinema.tv

import android.app.PictureInPictureParams
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Rect
import android.graphics.Typeface
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.util.Rational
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
import android.widget.HorizontalScrollView
import android.widget.ImageButton
import android.widget.ImageView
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
import androidx.media3.common.text.CueGroup
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.HttpDataSource
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.DefaultRenderersFactory
import com.evsiu.cinema.core.BarSpace
import com.evsiu.cinema.core.BoxSoundPlug
import com.evsiu.cinema.core.BoxSoundSettings
import com.evsiu.cinema.core.PlayReport
import androidx.media3.exoplayer.DecoderReuseEvaluation
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.hls.HlsManifest
import androidx.media3.exoplayer.analytics.AnalyticsListener
import androidx.media3.exoplayer.audio.AudioCapabilities
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.AudioTrackAudioOutputProvider
import androidx.media3.exoplayer.audio.DefaultAudioSink
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector
import androidx.media3.exoplayer.upstream.DefaultBandwidthMeter
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.CaptionStyleCompat
import androidx.media3.ui.PlayerView
import androidx.media3.ui.SubtitleView
import com.evsiu.cinema.core.AdBox
import com.evsiu.cinema.core.PlayIntent
import com.evsiu.cinema.core.FileTrack
import com.evsiu.cinema.core.FrozenPicture
import com.evsiu.cinema.core.AdCarry
import com.evsiu.cinema.core.AdCues
import com.evsiu.cinema.core.AdDecision
import com.evsiu.cinema.core.AdGeo
import com.evsiu.cinema.core.AdKind
import com.evsiu.cinema.core.AdPrefetch
import com.evsiu.cinema.core.AdSkip
import com.evsiu.cinema.core.AdRun
import com.evsiu.cinema.core.AdSpan
import com.evsiu.cinema.core.AdsSpec
import com.evsiu.cinema.core.AudioCandidate
import com.evsiu.cinema.core.AudioFx
import com.evsiu.cinema.core.AudioHealth
import com.evsiu.cinema.core.SoundOutput
import com.evsiu.cinema.core.AudioOrder
import com.evsiu.cinema.core.AudioPick
import com.evsiu.cinema.core.AudioSwitch
import com.evsiu.cinema.core.AudioWarm
import com.evsiu.cinema.core.SeekAim
import com.evsiu.cinema.core.CaptionLabel
import com.evsiu.cinema.core.ChannelZap
import com.evsiu.cinema.core.Chapters
import com.evsiu.cinema.core.ExoFault
import com.evsiu.cinema.core.Fault
import com.evsiu.cinema.core.FaultKind
import com.evsiu.cinema.core.Frac
import com.evsiu.cinema.core.FrameRateMatcher
import com.evsiu.cinema.core.GuideRefresh
import com.evsiu.cinema.core.KeyMap
import com.evsiu.cinema.core.SelfFocus
import com.evsiu.cinema.core.LeadIn
import com.evsiu.cinema.core.LiveAdPlanner
import com.evsiu.cinema.core.LiveBuffer
import com.evsiu.cinema.core.LiveBarSmoother
import com.evsiu.cinema.core.MarkPlacement
import com.evsiu.cinema.core.LiveChannelSpec
import com.evsiu.cinema.core.LiveGuide
import com.evsiu.cinema.core.LiveProgramSpec
import com.evsiu.cinema.core.LiveUpdate
import com.evsiu.cinema.core.LiveShift
import com.evsiu.cinema.core.MoreSpec
import com.evsiu.cinema.core.NextSpec
import com.evsiu.cinema.core.PlaySpec
import com.evsiu.cinema.core.PlayerAction
import com.evsiu.cinema.core.Passthrough
import com.evsiu.cinema.core.PassthroughResolver
import com.evsiu.cinema.core.PlayerEvents
import com.evsiu.cinema.core.Pip
import com.evsiu.cinema.core.ProgressClock
import com.evsiu.cinema.core.QualityGovernor
import com.evsiu.cinema.core.RecoveryOptions
import com.evsiu.cinema.core.RecoveryPolicy
import com.evsiu.cinema.core.RecoveryStep
import com.evsiu.cinema.core.SegmentSpec
import com.evsiu.cinema.core.Sitting
import com.evsiu.cinema.core.SleepTimer
import com.evsiu.cinema.core.SportsAdDirector
import com.evsiu.cinema.core.SportsAds
import com.evsiu.cinema.core.SportsFrame
import com.evsiu.cinema.core.SportsLayoutOut
import com.evsiu.cinema.core.VodAds
import com.evsiu.cinema.core.VodBreaks
import com.evsiu.cinema.core.Segments
import com.evsiu.cinema.core.ServerCheck
import com.evsiu.cinema.core.SessionActions
import com.evsiu.cinema.core.StallWatch
import com.evsiu.cinema.core.StepLander
import com.evsiu.cinema.core.SubtitleLook
import com.evsiu.cinema.core.SubtitlePick
import com.evsiu.cinema.core.TrackMatch
import com.evsiu.cinema.core.SwipeAdjust
import com.evsiu.cinema.core.PartyCommand
import com.evsiu.cinema.core.PartyEcho
import com.evsiu.cinema.core.PartyEvents
import com.evsiu.cinema.core.PartyFeed
import com.evsiu.cinema.core.SubtitleMenu
import com.evsiu.cinema.core.TapTracker
import com.evsiu.cinema.core.TransportRules
import com.evsiu.cinema.core.Unplayable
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
 *  - live extras: closed captions (CEA-608/708) in the subtitle panel, Start over (the programme's recording through the web app, else
 *    the DVR window), Record, a guide refresh every minute, the channel logo; a sleep timer; sound adjustments (DynamicsProcessing);
 *  - phones: portrait layout, picture-in-picture, display-cutout insets, brightness / volume swipes (left / right half).
 *  - your own ads on a live channel (spec.ads, `ads:1`): a cover for the channel's own breaks (read from the relay's
 *    `#EXT-X-EVSIU-AD` / CUE-OUT tags in the loaded media playlist; no ad on tune-in, none by the clock); a second player draws the ad on a texture
 *    view over the picture (the whole screen or the channel's own ad window, found with [AdSampler]) while the channel keeps playing
 *    silently underneath. Pure parts in core/AdCues.kt, AdBreaks.kt, AdBox.kt.
 * Progress goes back to the web app as events (PlayerHub), which reports to the BFF like its own player.
 */
@OptIn(UnstableApi::class)
class PlayerActivity : TvActivity(), Player.Listener {
    companion object {
        /** Audio sync choices in the info panel, in the order OK walks them (ms; positive = the picture waits for the sound) */
        val SYNC_STEPS = intArrayOf(0, 40, 80, 120, 160, 200, 250, 300, 400, -40, -80, -120, -160, -200)
        const val EXTRA_SPEC = "spec"
        /** the reduced-sound notice was shown in this app start (tellBareSink) */
        private var bareSinkTold = false
        private var boxFaultTold = false
        private const val HIDE_AFTER_MS = 5000L
        private const val TUNE_TIMEOUT_MS = 20_000L
        private const val SAFE_START_MS = 12_000L
        private const val AD_TICK_MS = 50L
        private const val VOD_POLL_MS = 250L
        private const val AD_HUD_MS = 250L
        private const val AD_MEASURES = 40
        private const val AD_MEASURE_GAP_MS = 1_500L
        private const val AD_MEASURE_LONG_MS = 6_000L
        private const val AD_FADE_MS = 250L
        private const val AD_VOLUME = 0.4f
    }

    private lateinit var spec: PlaySpec
    private lateinit var prefs: Prefs
    private var player: ExoPlayer? = null
    /** the VOD load control: told when an in-place audio switch happens (AudioResume) */
    private var switchLoad: SwitchAwareLoadControl? = null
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
    private lateinit var btnFav: ImageButton
    private lateinit var btnChDown: ImageButton
    private lateinit var btnChapters: View
    private lateinit var btnParty: View

    // watch party (spec.party, core/Party.kt): the party runs in the web app behind this player; here it is applied and shown
    private val partyEcho = PartyEcho()
    private val partyFeed = PartyFeed()
    private var partyStalled = false
    private var partyPosAt = 0L
    private var partyLines: LinearLayout? = null
    private var partyPill: TextView? = null
    /** the Language button (audio + subtitles in one place, as the web bar) */
    private lateinit var btnSubs: View
    private lateinit var btnSpeed: View
    private lateinit var moreRow: LinearLayout
    private lateinit var btnPrev: ImageButton
    private lateinit var btnNext: ImageButton
    private lateinit var liveBar: View
    private lateinit var liveBarNum: TextView
    private lateinit var liveBarName: TextView
    private lateinit var liveBarPill: TextView
    private lateinit var liveBarNow: TextView
    private lateinit var liveBarNext: TextView
    private lateinit var seekHint: TextView
    private lateinit var panelScroll: ScrollView
    private lateinit var liveActions: View
    private lateinit var btnStartOver: Button
    private lateinit var btnRecord: Button
    private lateinit var livebarLogo: ImageView
    private lateinit var sleepPill: TextView
    private lateinit var swipeHud: TextView
    private lateinit var btnSleep: View
    private lateinit var btnPip: View
    private lateinit var rightGroup: LinearLayout
    private lateinit var centerGroup: View
    private lateinit var transportRow: FrameLayout
    private lateinit var adLayer: View
    private lateinit var adStage: FrameLayout
    private lateinit var adView: PlayerView
    private lateinit var adTag: TextView
    private lateinit var adFoot: TextView
    private lateinit var adBar: View
    private lateinit var adBarFill: View
    private lateinit var adSkip: Button
    private lateinit var adMarksHost: FrameLayout
    private lateinit var adSportsView: SportsAdView

    private val ui = Handler(Looper.getMainLooper())
    private val clock = ProgressClock()
    private var started = false
    private var stopSent = false
    private var closing = false
    private var initialTracksApplied = false
    private var lastFps = 0f
    private var scrubTarget: Long? = null
    private val steps = StepLander()
    private var activeSegment: SegmentSpec? = null
    private var subtitleIndex = -1

    private var trickLoader: TrickplayLoader? = null
    private var upNext = UpNextController(enabled = false, stillWatching = false)
    private var creditsAtSec: Double? = null
    private var mediaSession: MediaSession? = null

    // live (core/Live.kt)
    private val isLive: Boolean get() = spec.live != null

    /** this instance's identity in PlayerHub.owner */
    private val hubToken = Any()
    private var zap: ChannelZap? = null
    private var tuning = false
    private var tuningSince = 0L
    private var tuningTarget: LiveChannelSpec? = null
    private var liveBarUntil = 0L
    private var behindWindowRetries = 0
    // live: the transport bar drawn on a smoothed clock (the raw window steps a segment at a time)
    private val liveSmooth = LiveBarSmoother()
    private var liveShown: LiveBarSmoother.Bar? = null
    private var forceLowest = false
    private val tlWindow = Timeline.Window()

    // live controls: the programmes the bar shows (refreshed from the guide through the web app), Start over, Record
    private var liveNow: LiveProgramSpec? = null
    private var liveNext: LiveProgramSpec? = null
    private var startOverId: String? = null
    private var startOverForMs = 0L
    private var recording = false
    private var recordTimerId: String? = null
    private var recordProgramId: String? = null
    private var recordBusyUntil = 0L
    private var favorite = false
    private var favBusyUntil = 0L
    private var guideRefresh = GuideRefresh()
    private var logoLoader: LogoLoader? = null
    private var shownLogo: Bitmap? = null

    // sleep timer, sound adjustments
    // (they live on through the next episode and a reconnect, which each open a new player screen: core/Sitting.kt)
    private val sitting = Sitting.current
    private val sleep = sitting.sleep
    private var fx: FxEngine? = null

    /** repeated audio underruns while Atmos / DD+ / TrueHD / DTS pass through → Dolby Digital 5.1 from the next play */
    private val audioHealth = AudioHealth { SystemClock.elapsedRealtime() }

    // phones: swipes, picture-in-picture, portrait
    private var swiping = false
    private var swipeSide = SwipeAdjust.Side.LEFT
    private var swipeStart = 0f
    private val hideSwipeHud = Runnable { swipeHud.visibility = View.GONE }
    private var pipSupported = false
    private var inPip = false
    private var portrait = false
    private var rightScroll: HorizontalScrollView? = null
    private var portraitRow: LinearLayout? = null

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

    // your own ads on a live channel (core/AdBreaks.kt decides, this activity plays them)
    private var adsCfg: AdsSpec? = null
    private var adPlanner: LiveAdPlanner? = null
    private var adRun: AdRun? = null
    private var adTagFrag = true
    private var adTagStartAbs = 0L
    private var adTagHardEndAbs = 0L
    private var adIgnoreAbsStart = Long.MIN_VALUE
    private var adSpan: AdSpan? = null
    private var adSpans: List<AdSpan> = emptyList()
    private var adPlaylist: Any? = null
    private var adPlayer: ExoPlayer? = null
    private var adSampler: AdSampler? = null
    private var adBox: Frac? = null
    private var adBoxed = false
    private var adKind = AdKind.LIVE
    private var adBugs: List<Frac> = emptyList()
    private var adMarks: AdMarks? = null
    private var adDirector: SportsAdDirector? = null
    // films and episodes: one ad before the picture and the mid-roll clock (core/VodAds.kt)
    private var vodBreaks: VodBreaks? = null
    private var vodPre = false
    private var vodPrevSec = 0.0
    private var vodPrevAt = 0L
    private var vodPollAt = 0L
    private var vodPrefetch: AdRun? = null
    private var adPrefetchedUrl: String? = null
    private var preHold = false
    private var adBarShown = -1
    private var adHudAt = 0L
    private val adTick = object : Runnable {
        override fun run() {
            onAdTick()
            ui.postDelayed(this, AD_TICK_MS)
        }
    }
    private val adListener = object : Player.Listener {
        override fun onPlaybackStateChanged(playbackState: Int) {
            if (playbackState == Player.STATE_ENDED) onAdEnded()
        }

        override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
            if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO) onAdAdvanced()
        }

        override fun onPlayerError(error: PlaybackException) {
            onAdFailed()
        }
    }

    // recovery (core/Recovery.kt): decisions are pure, this activity carries them out
    private lateinit var recovery: RecoveryPolicy
    private var stallWatch = StallWatch()
    private val frozenPicture = FrozenPicture()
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
    private val hide = Runnable {
        if (player?.isPlaying == true && panel.visibility != View.VISIBLE) {
            // an open More row stays, like an open list: somebody is reading it
            if (controls.visibility == View.VISIBLE && moreRow.visibility == View.VISIBLE) scheduleHide() else setControls(false)
        }
    }
    private val commitScrub = Runnable { commitScrub() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val appCtx = applicationContext
        DiagSender.start(appCtx) { Prefs(appCtx).let { p -> p.server?.let { it to p.homeSession } } }
        DiagSender.screen = "player"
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
        pipSupported = Build.VERSION.SDK_INT >= 26 && packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)
        resetSession()
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        // phones with a notch: the picture runs into the cutout area, the controls stay inside the safe area (applyInsets)
        if (Build.VERSION.SDK_INT >= 28) {
            window.attributes = window.attributes.also { it.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES }
        }
        setContentView(R.layout.activity_player)
        bindViews()
        bindSpec()
        buildPlayer()
        buildMediaSession()
        applyImmersive()
        applyOrientationLayout()
        matchKnownRate()
        PlayerHub.owner = hubToken
        PlayerHub.playing = true
        PlayerHub.liveUpdate = { onLiveUpdate(it) }
        PlayerHub.closeQuietly = {
            // the web app plays the channel itself: leave without a word (the stop was sent before the zap)
            closing = true
            letGoOfSound()
            finish()
        }
        // Back was pressed while this player was still opening: its page is gone, so it never starts
        if (PlayerHub.dropNext) {
            PlayerHub.dropNext = false
            closing = true
            finish()
            return
        }
        if (spec.party && !isLive) startParty()
        initAds()
        if (isLive) startLive() else if (spec.resumePrompt && spec.startSec > 5) showResumePanel() else start(spec.startSec)
        ui.post(tick)
    }

    /** everything that belongs to one session (a zap hands this activity a new one) */
    private fun resetSession() {
        sitting.open(spec.itemId)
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
        frozenPicture.reset()
        governor = QualityGovernor()
        started = false
        stopSent = false
        closing = false
        failing = false
        initialTracksApplied = false
        lastFps = 0f
        scrubTarget = null
        steps.rest(-1L)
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
        liveNow = live?.now
        liveNext = live?.next
        startOverId = live?.startOverId
        startOverForMs = live?.now?.startMs ?: 0L
        recordProgramId = live?.now?.id
        recording = live?.now?.timerId != null
        recordTimerId = live?.now?.timerId
        recordBusyUntil = 0L
        favorite = live?.favorite == true
        favBusyUntil = 0L
        guideRefresh = GuideRefresh()
        guideRefresh.start(SystemClock.elapsedRealtime())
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
        btnFav = findViewById(R.id.btn_fav)
        btnChDown = findViewById(R.id.btn_chdown)
        btnChapters = findViewById(R.id.btn_chapters)
        btnParty = findViewById(R.id.btn_party)
        btnSubs = findViewById(R.id.btn_lang)
        moreRow = findViewById(R.id.more_row)
        btnSpeed = findViewById(R.id.btn_speed)
        btnPrev = findViewById(R.id.btn_prev)
        btnNext = findViewById(R.id.btn_next)
        liveBar = findViewById(R.id.livebar)
        liveBarNum = findViewById(R.id.livebar_num)
        liveBarName = findViewById(R.id.livebar_name)
        liveBarPill = findViewById(R.id.livebar_pill)
        liveBarNow = findViewById(R.id.livebar_now)
        liveBarNext = findViewById(R.id.livebar_next)
        seekHint = findViewById(R.id.seek_hint)
        panelScroll = findViewById(R.id.panel_scroll)
        liveActions = findViewById(R.id.live_actions)
        btnStartOver = findViewById(R.id.btn_startover)
        btnRecord = findViewById(R.id.btn_record)
        livebarLogo = findViewById(R.id.livebar_logo)
        sleepPill = findViewById(R.id.sleep_pill)
        swipeHud = findViewById(R.id.swipe_hud)
        btnSleep = findViewById(R.id.btn_sleep)
        btnPip = findViewById(R.id.btn_pip)
        rightGroup = findViewById(R.id.right_group)
        centerGroup = findViewById(R.id.center_group)
        transportRow = findViewById(R.id.transport_row)
        adLayer = findViewById(R.id.ad_layer)
        adStage = findViewById(R.id.ad_stage)
        adView = findViewById(R.id.ad_view)
        adTag = findViewById(R.id.ad_tag)
        adFoot = findViewById(R.id.ad_foot)
        adBar = findViewById(R.id.ad_bar)
        adBarFill = findViewById(R.id.ad_bar_fill)
        adSkip = findViewById(R.id.ad_skip)
        adMarksHost = findViewById(R.id.ad_marks)
        adSportsView = findViewById(R.id.ad_sports)
        adSkip.setOnClickListener { skipAd() }
        adMarks = AdMarks(adMarksHost) { playerView.videoSurfaceView as? SurfaceView }
        btnStartOver.setOnClickListener { startOver() }
        btnRecord.setOnClickListener { toggleRecord() }
        btnSleep.setOnClickListener { showSleepPanel() }
        btnPip.visibility = if (pipSupported && touchUi) View.VISIBLE else View.GONE
        btnPip.setOnClickListener { enterPip() }
        root.setOnApplyWindowInsetsListener { _, insets ->
            applyInsets(insets)
            insets
        }
        playBtn.setOnClickListener { togglePlay() }
        findViewById<ImageButton>(R.id.btn_back10).setOnClickListener { seekBy(-10_000) }
        findViewById<ImageButton>(R.id.btn_fwd10).setOnClickListener { seekBy(10_000) }
        btnSubs.setOnClickListener { showLanguagePanel() }
        findViewById<View>(R.id.btn_info).setOnClickListener { showInfoPanel() }
        findViewById<View>(R.id.btn_more).setOnClickListener { toggleMore() }
        btnNext.setOnClickListener { advanceToNext(auto = false) }
        btnPrev.setOnClickListener { goPrevious() }
        btnChUp.setOnClickListener { zapPress(-1) }
        btnFav.setOnClickListener { toggleFavorite() }
        btnChDown.setOnClickListener { zapPress(1) }
        btnChapters.setOnClickListener { showChaptersPanel() }
        btnParty.setOnClickListener { showReactions() }
        goLive.setOnClickListener { rejoinLive() }
        scrub.onTouchScrub = { ms, done -> touchScrub(ms, done) }
        if (touchUi) {
            // a fingertip needs more than the D-pad's 30 dp line
            scrub.layoutParams = scrub.layoutParams.also { it.height = (44 * resources.displayMetrics.density).toInt() }
        }
        btnSpeed.setOnClickListener {
            val speed = Sitting.nextSpeed(sitting.speedFor(spec.titleId, isLive))
            sitting.setSpeed(spec.titleId, speed)
            player?.setPlaybackSpeed(speed)
            android.widget.Toast.makeText(this, if (speed == 1f) "Normal speed" else "${speed}× speed", android.widget.Toast.LENGTH_SHORT).show()
        }
        // the lists, the scrub preview, Skip and the up-next card all stand clear above the bar, however tall it is (one row, More, portrait)
        val dp = resources.displayMetrics.density
        transportBar.addOnLayoutChangeListener { v, _, _, _, _, _, _, _, _ ->
            val want = BarSpace.above(v.height, (v.layoutParams as android.view.ViewGroup.MarginLayoutParams).bottomMargin, dp)
            for (target in listOf(panel, trick, skip, upnext)) {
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
        quality.text = if (live != null) spec.qualityLine ?: spec.quality else ""
        btnNext.visibility = if (spec.next != null) View.VISIBLE else View.GONE
        btnPrev.visibility = if (spec.prev != null) View.VISIBLE else View.GONE
        btnChapters.visibility = if (live == null && spec.chapters.size >= 2) View.VISIBLE else View.GONE
        // live: the channel bar carries the name; no speed (1x keeps passthrough); captions when the channel has them; channel buttons when there is a lineup
        titleBlock.visibility = if (live != null) View.GONE else View.VISIBLE
        btnSpeed.visibility = if (live != null) View.GONE else View.VISIBLE
        btnSubs.visibility = if (live != null) View.GONE else View.VISIBLE // live: shown once the channel carries captions (onTracksChanged)
        btnStartOver.visibility = View.GONE
        btnRecord.visibility = View.GONE
        btnFav.visibility = if (live?.ctl == true) View.VISIBLE else View.GONE
        showFavorite()
        updateSubsButton()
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
        // pieces fetched ahead for an earlier session's audio switch are never read again
        AudioPreload.clear()
        trackSelector = DefaultTrackSelector(this)
        trackSelector.setParameters(
            trackSelector.buildUponParameters()
                // (tunneled playback and live HLS don't get along on every box: live never tunnels)
                .setTunnelingEnabled(prefs.tunneling && !isLive)
                // an AVR / soundbar switched on mid-film: re-select so E-AC-3 starts passing through
                .setAllowInvalidateSelectionsOnRendererCapabilitiesChange(true)
                // a file's own "default" subtitle flag never switches text on (only the picked track, or a forced one in the
                // audio's language, which ExoPlayer still selects)
                .setIgnoredTextSelectionFlags(C.SELECTION_FLAG_DEFAULT)
                .build(),
        )
        syncUs = prefs.audioSyncMs * 1000L
        // not on live channels: changing channels has to stay quick
        leadInMs = if (isLive) 0 else prefs.leadInMs
        leadInPossible = false
        val renderers = soundRenderers(prefs.effectiveSoundOutput).setEnableDecoderFallback(true)
        // the box says Dolby Vision but the TV has none (Zidoo VS10 → Samsung S95C): no DV decoder, so Media3 takes the HEVC
        // decoder for DV 8.x (HDR10 + HDR10+ reach the TV untouched) instead of a conversion on the box (core/HdrEvidence.kt)
        playReport.dvDecoderBlocked = DeviceProbe.dvDecoderBlocked(this)
        if (playReport.dvDecoderBlocked) renderers.setMediaCodecSelector { mime, secure, tunneling ->
            if (mime == MimeTypes.VIDEO_DOLBY_VISION) emptyList() else MediaCodecSelector.DEFAULT.getDecoderInfos(mime, secure, tunneling)
        }
        val builder = ExoPlayer.Builder(this, renderers)
        // a live channel starts on the best rendition the LAN can carry (the web player: abrEwmaDefaultEstimate 20 Mbit/s), not on a cautious first guess
        if (isLive) builder.setBandwidthMeter(DefaultBandwidthMeter.Builder(this).setInitialBitrateEstimate(20_000_000L).build())
        // ... and shows the first picture as soon as 1 s is buffered instead of 2.5 s (core/Live.kt LiveBuffer; the value after a stall is the default)
        if (isLive) builder.setLoadControl(
            DefaultLoadControl.Builder()
                .setBufferDurationsMs(LiveBuffer.MIN_BUFFER_MS, LiveBuffer.MAX_BUFFER_MS, LiveBuffer.PLAYBACK_START_MS, LiveBuffer.AFTER_REBUFFER_MS)
                .build(),
        )
        // VOD: a deep buffer. Media3's default stops loading at ~128 MB of video, which is only ~25 s of a 40 Mbit/s UHD
        // Blu-ray (Spider-Man, 8 Dec: 3 s pieces that took 4-11 s to arrive over the Fire Stick's ~46 Mbit/s Wi-Fi emptied
        // it, and the picture froze while the separate audio track kept going). Up to 150 s and up to half the app's heap
        // (largeHeap; at most 400 MB) are loaded ahead in easy scenes to ride through busy ones; start and restart stay quick.
        else builder.setLoadControl(
            SwitchAwareLoadControl(
                DefaultLoadControl.Builder()
                    .setBufferDurationsMs(VOD_MIN_BUFFER_MS, VOD_MAX_BUFFER_MS, VOD_START_MS, VOD_AFTER_REBUFFER_MS)
                    .setTargetBufferBytes(vodBufferBytes(Runtime.getRuntime().maxMemory()))
                    .setPrioritizeTimeOverSizeThresholds(false)
                    // a little of what was just played stays in memory, from its keyframe: an audio switch seeks to the playhead
                    // (switchAudioTrack), and without it that seek threw away the loaded picture and fetched it again (10 Dec,
                    // Spider-Man BND 4K over HLS: ~4 s frozen on every language change, even with the new sound ready in 4 ms)
                    .setBackBuffer(VOD_BACK_BUFFER_MS, true)
                    .build(),
            ).also { switchLoad = it },
        )
        // a saved copy: read from the app's download cache only, never the network (OfflineDownloads)
        val saved = spec.offlineId
        if (saved != null) builder.setMediaSourceFactory(DefaultMediaSourceFactory(OfflineDownloads.playbackFactory(this, saved)))
        // a film or episode: the other languages' pieces fetched while the Audio panel is open are read from memory (AudioPreload)
        else if (!isLive) builder.setMediaSourceFactory(DefaultMediaSourceFactory(PreloadDataSource.Factory(DefaultDataSource.Factory(this))))
        // live: a server restart under the channel (deploy, auto-update) is ridden over instead of ending the play (LiveLoadErrors)
        else builder.setMediaSourceFactory(DefaultMediaSourceFactory(this).setLoadErrorHandlingPolicy(LiveLoadErrors()))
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
        p.addAnalyticsListener(object : AnalyticsListener {
            override fun onAudioUnderrun(eventTime: AnalyticsListener.EventTime, bufferSize: Int, bufferSizeMs: Long, elapsedSinceLastFeedMs: Long) {
                playReport.underruns++
                onAudioUnderrun()
            }
            // how long picture and sound took after each start and skip (core/SkipTimes.kt)
            override fun onPositionDiscontinuity(eventTime: AnalyticsListener.EventTime, oldPosition: Player.PositionInfo, newPosition: Player.PositionInfo, reason: Int) {
                if (reason == Player.DISCONTINUITY_REASON_SEEK && !reopenSeek) playReport.skips.begin(SystemClock.elapsedRealtime(), newPosition.positionMs)
            }
            override fun onAudioPositionAdvancing(eventTime: AnalyticsListener.EventTime, playoutStartSystemTimeMs: Long) {
                val ago = (System.currentTimeMillis() - playoutStartSystemTimeMs).coerceAtLeast(0L)
                playReport.skips.sound(SystemClock.elapsedRealtime() - ago, streamLeadMs)
            }
            // is another player's sound stream still open when this one's opens? (core/SoundStreams.kt)
            override fun onAudioTrackInitialized(eventTime: AnalyticsListener.EventTime, audioTrackConfig: AudioSink.AudioTrackConfig) {
                val others = PlayerHub.sound.opened(hubToken)
                playReport.soundOverlap = maxOf(playReport.soundOverlap, others)
                android.util.Log.i("EvsiuPlayer", "sound: opened, $others of another player still open")
            }
            override fun onAudioTrackReleased(eventTime: AnalyticsListener.EventTime, audioTrackConfig: AudioSink.AudioTrackConfig) {
                PlayerHub.sound.released(hubToken)
            }
            // the play report: what really decoded (core/PlayReport.kt)
            override fun onVideoDecoderInitialized(eventTime: AnalyticsListener.EventTime, decoderName: String, initializedTimestampMs: Long, initializationDurationMs: Long) {
                playReport.videoDecoder = decoderName
            }
            override fun onAudioDecoderInitialized(eventTime: AnalyticsListener.EventTime, decoderName: String, initializedTimestampMs: Long, initializationDurationMs: Long) {
                playReport.audioDecoder = decoderName
            }
            override fun onVideoInputFormatChanged(eventTime: AnalyticsListener.EventTime, format: Format, decoderReuseEvaluation: DecoderReuseEvaluation?) {
                playReport.video = PlayReport.videoLine(format.sampleMimeType, format.codecs, format.width, format.height, format.frameRate, format.colorInfo?.colorTransfer ?: 0)
            }
            override fun onAudioInputFormatChanged(eventTime: AnalyticsListener.EventTime, format: Format, decoderReuseEvaluation: DecoderReuseEvaluation?) {
                playReport.audio = PlayReport.audioLine(format.sampleMimeType, format.channelCount)
                applyFx() // the sound effects are set up per speaker, and only now is the number of speakers known
            }
            override fun onDroppedVideoFrames(eventTime: AnalyticsListener.EventTime, droppedFrames: Int, elapsedMs: Long) {
                playReport.droppedFrames += droppedFrames
            }
            override fun onRenderedFirstFrame(eventTime: AnalyticsListener.EventTime, output: Any, renderTimeMs: Long) {
                playReport.firstFrame(SystemClock.elapsedRealtime())
                playReport.skips.picture(SystemClock.elapsedRealtime())
                passthroughFormat()?.name?.let { playReport.passthrough = it }
            }
        })
        playerView.player = p
        applySubtitleLook()
        val speed = sitting.speedFor(spec.titleId, isLive)
        if (speed != 1f) p.setPlaybackSpeed(speed)
        player = p
    }

    /** subtitle size: the choice made in this player wins, else the profile's setting from the web app (Settings → subtitles) */
    private fun subtitleSize(): String? = sizePick ?: prefs.subtitleSize ?: spec.prefs.subtitleSize

    /** picked in "Subtitle options" during this play, and saved in the profile by the web app */
    private var sizePick: String? = null
    private var stylePick: String? = null
    private var modePick: String? = null

    private fun applySubtitleLook() {
        playerView.subtitleView?.apply {
            setStyle(captionStyle())
            setFractionalTextSize(SubtitleView.DEFAULT_TEXT_SIZE_FRACTION * SubtitleLook.sizeScale(subtitleSize()))
            setApplyEmbeddedStyles(true)
        }
    }

    private fun captionStyle(): CaptionStyleCompat {
        // the Apple TV subtitle face: Inter, the free SF stand-in (SF itself may only ship on Apple devices), as the web player's ::cue
        val face: Typeface = if (Build.VERSION.SDK_INT >= 26) resources.getFont(R.font.inter_semibold) else Typeface.DEFAULT_BOLD
        val ink = getColor(R.color.ink)
        return when (SubtitleLook.edge(stylePick ?: spec.prefs.subtitleStyle)) {
            SubtitleLook.Edge.NONE -> CaptionStyleCompat(ink, 0x00000000, 0x00000000, CaptionStyleCompat.EDGE_TYPE_NONE, 0x00000000, face)
            SubtitleLook.Edge.BOX -> CaptionStyleCompat(ink, 0xB3000000.toInt(), 0x00000000, CaptionStyleCompat.EDGE_TYPE_NONE, 0x00000000, face)
            SubtitleLook.Edge.SHADOW -> CaptionStyleCompat(ink, 0x00000000, 0x00000000, CaptionStyleCompat.EDGE_TYPE_DROP_SHADOW, 0xCC000000.toInt(), face)
        }
    }

    private fun mediaItem(): MediaItem {
        spec.offlineId?.let { return offlineMediaItem(it) }
        // text sidecars (srt arrives from the BFF as WebVTT, ass/ssa as-is); bitmap tracks (PGS) are read from the container by Media3, never side-loaded
        val subs = spec.subtitleTracks.filter { SubtitlePick.sideLoaded(it) }.map {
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

    /** a saved copy: its HLS (or the file itself) from the download cache, its subtitles from the files saved beside it */
    private fun offlineMediaItem(id: String): MediaItem {
        val subs = OfflineDownloads.get(this, id)?.subs.orEmpty().mapIndexedNotNull { i, sub ->
            val uri = OfflineDownloads.subtitleUri(this, id, sub) ?: return@mapIndexedNotNull null
            MediaItem.SubtitleConfiguration.Builder(uri).setMimeType(MimeTypes.TEXT_VTT).setLanguage(sub.language).setLabel(sub.label).setId("ext-${sub.index ?: i}").build()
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
        playReport.skips.begin(SystemClock.elapsedRealtime(), (sec * 1000).roundToLong())
        p.setMediaItem(mediaItem(), (sec * 1000).roundToLong())
        p.prepare()
        // a film's or episode's pre-roll: the picture is already loading and waits behind the ad
        val pre = vodPre
        vodPre = false
        if (pre && beginVodBreak(AdKind.PRE)) return
        p.playWhenReady = true
        setControls(true)
    }

    // ---------------------------------------------------------------- events back to the web app

    private fun positionSec(): Double = (player?.currentPosition ?: 0L) / 1000.0

    private fun emit(type: String, extra: Map<String, Any?> = emptyMap(), at: Double = positionSec()) {
        PlayerHub.emit(PlayerEvents.json(type, spec.playSessionId, at, extra))
        SpotSender.note(applicationContext, spec, type, at, creditsAtSec)
        // a saved copy keeps its own resume spot (there may be no web app or server to tell); the end of the film starts it over
        spec.offlineId?.let { id ->
            val pos = if (type == PlayerEvents.ENDED || (spec.durationSec > 0 && at > spec.durationSec - 90)) 0.0 else at
            if ((type != PlayerEvents.START && at > 5) || type == PlayerEvents.ENDED) Thread { OfflineDownloads.savePosition(applicationContext, id, pos) }.start()
        }
    }

    private fun sendStop() {
        if (!started || stopSent) return
        stopSent = true
        emit(PlayerEvents.STOP)
    }

    /** this play summed up for the server log (core/PlayReport.kt), sent with `closed` */
    private val playReport = PlayReport(SystemClock.elapsedRealtime())

    private fun reportExtra(): Map<String, Any?> {
        passthroughFormat()?.name?.let { playReport.passthrough = it }
        val r = playReport.toMap(SystemClock.elapsedRealtime(), player?.currentPosition ?: 0L)
        val full = DeviceProbe.adbLocalNow()?.let { r + ("adbLocal" to it) } ?: r
        // the same report straight to the server's diagnostics too (DiagSender.kt), with what the picture and sound settings were
        DiagSender.send(com.evsiu.cinema.core.Diag.KIND_PLAY, full + mapOf("title" to spec.title, "live" to isLive, "dvDecoder" to prefs.dvDecoder,
            "sound" to prefs.soundOutput, "audioSyncMs" to prefs.audioSyncMs, "leadInMs" to prefs.leadInMs, "afr" to prefs.frameRateMatching, "tunneling" to prefs.tunneling) + displayNow())
        return mapOf("report" to full)
    }

    /** the HDMI mode the box is sending at the end of the play and what the TV said it takes (for the diagnostics report) */
    private fun displayNow(): Map<String, Any?> = try {
        @Suppress("DEPRECATION") val d = windowManager.defaultDisplay
        val m = d.mode
        mapOf("hdmiMode" to "${m.physicalWidth}x${m.physicalHeight}@${"%.3f".format(java.util.Locale.US, m.refreshRate)}",
            "tvHdr" to d.hdrCapabilities?.supportedHdrTypes?.map { when (it) { 1 -> "DV"; 2 -> "HDR10"; 3 -> "HLG"; 4 -> "HDR10+"; else -> "$it" } })
    } catch (_: Exception) { emptyMap() }

    private fun close(extra: Map<String, Any?> = emptyMap()) {
        if (closing) return
        closing = true
        // whatever a report runs into, the screen closes and the web app hears about it
        try {
            sendStop()
        } catch (e: RuntimeException) {
            android.util.Log.w("EvsiuPlayer", "stop", e)
        }
        val report = try { reportExtra() } catch (e: RuntimeException) { mapOf("reportError" to e.toString()) }
        // silent from the press on, and before the web app hears of it: it may open the next episode at once
        letGoOfSound()
        emit(PlayerEvents.CLOSED, extra + report)
        finish()
    }

    /**
     * Closes this player's sound stream now. The player itself (picture, decoders) is only let go when the screen has gone, and by
     * then the next episode's player is already open: a paused Dolby stream would still hold the HDMI output while the next one
     * starts (Edison, 26 Dec 2026: episode 2 straight after episode 1 had no speech; this overlap is the suspect, not proven).
     * PlayReport.soundOverlap says whether it ever happens again.
     */
    private fun letGoOfSound() {
        val p = player ?: return
        passthroughFormat()?.name?.let { playReport.passthrough = it } // the report asks later, when no sound is selected any more
        p.removeListener(this)
        p.pause()
        p.trackSelectionParameters = p.trackSelectionParameters.buildUpon().setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, true).build()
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
        // the sound stream reopened during a pause (reopenSound): nobody asked for anything, so nothing shows it
        val quiet = reopening
        if (playbackState != Player.STATE_BUFFERING) reopening = false
        buffering.visibility = if ((playbackState == Player.STATE_BUFFERING && !quiet) || retryPending || tuning) View.VISIBLE else View.GONE
        updateSession()
        if (closing) return
        if (spec.party && started && adRun == null && !quiet) {
            if (playbackState == Player.STATE_BUFFERING && !partyStalled) {
                partyStalled = true
                emitParty(PartyEvents.STALL)
            } else if (playbackState == Player.STATE_READY && partyStalled) {
                partyStalled = false
                emitParty(PartyEvents.READY)
            }
        }
        // (a film's pre-roll holds the start: the picture only starts when the ad is over, see resumeAfterFilmAd)
        if (playbackState == Player.STATE_READY && !started && !preHold) markStarted()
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
                // the sleep timer's "end of episode": nothing follows
                sleep.atEnd -> {
                    sleep.off()
                    emit(PlayerEvents.ENDED, at = end)
                }
                next != null && spec.prefs.autoplayNext && spec.prefs.stillWatching -> {
                    // the web player pauses and asks after N autoplayed episodes in a row
                    emit(PlayerEvents.ENDED, at = end)
                    atEnd = true
                    askStillWatching()
                    return
                }
                next != null && spec.prefs.autoplayNext -> {
                    letGoOfSound()
                    emit(PlayerEvents.ENDED, episodeExtra("next", next, auto = true), at = end)
                }
                else -> {
                    emit(PlayerEvents.ENDED, at = end)
                    if (spec.endCard != null && !inPip) return showEndCard()
                }
            }
            close()
        }
    }

    private fun markStarted() {
        started = true
        recovery.played = true
        audioHealth.restart()
        emit(PlayerEvents.START)
        clock.reset(SystemClock.elapsedRealtime())
    }

    /**
     * The Play / Pause button shows what the viewer asked for (playWhenReady), not whether frames are moving this instant: a rebuffer
     * after pressing play is "playing, waiting for data" (the spinner says so), not a pause. Following isPlaying flipped the icon
     * Pause -> Play -> Pause and popped the bar up on every rebuffer right after a resume (9 Dec "play pause several times").
     * Same rule as the web player (its icon follows the desired state while the element waits). core PlayIntent decides.
     */
    private fun showPlayIntent() {
        val p = player ?: return
        val want = PlayIntent.showsPause(p.playWhenReady, p.playbackState)
        playBtn.setImageResource(if (want) R.drawable.ic_pause else R.drawable.ic_play)
        playBtn.contentDescription = getString(if (want) R.string.pause else R.string.play)
    }

    override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
        showPlayIntent()
        if (closing) return
        // only a real pause (the viewer, the remote, the OS) shows the bar; a rebuffer leaves it as it is
        if (playWhenReady) scheduleHide() else setControls(true)
        if (playWhenReady && soundReopened) {
            soundReopened = false
            // the picture waits for the soundbar now, as after a skip: not a stall
            lastSeekAt = SystemClock.elapsedRealtime()
            playReport.skips.begin(lastSeekAt, player?.currentPosition ?: 0L, resume = true)
        }
        partyPlayIntent(playWhenReady)
    }

    override fun onIsPlayingChanged(isPlaying: Boolean) {
        showPlayIntent()
        val p = player ?: return
        if (!isPlaying && started && !closing && adRun == null && p.playbackState == Player.STATE_READY && !p.playWhenReady) {
            emit(PlayerEvents.PAUSE)
            if (pausedAt == 0L) pausedAt = SystemClock.elapsedRealtime()
            ui.post(reopenSound)
        }
        if (isPlaying) pausedAt = 0L
        updateSession()
        if (isPlaying) scheduleHide()
    }

    /** inside the seek of [reopenSound] itself: it is no skip of the viewer's, so the party and the report stay out of it */
    private var reopenSeek = false
    /** ... and until the player is ready again there: no spinner */
    private var reopening = false
    /** the next play starts on the stream [reopenSound] made ready */
    private var soundReopened = false

    /**
     * A pause stops the Dolby stream, and the soundbar has to recognise it again when it goes on, while the picture already runs
     * (Edison, 24 Dec 2026). A seek to where the film stands, right after the pause, makes Media3 open a new stream, and that one
     * begins with the same silence as after a skip (LeadInOutput.kt). The picture stands anyway and comes from memory
     * (VOD_BACK_BUFFER_MS). Only for a stream that had a lead-in itself: other sound, live and "off" go on as they were.
     */
    private val reopenSound = Runnable {
        val p = player ?: return@Runnable
        if (closing || isLive || adRun != null || leadInMs == 0 || streamLeadMs == 0) return@Runnable
        if (p.playWhenReady || p.playbackState != Player.STATE_READY) return@Runnable
        val at = p.currentPosition
        if (at < 1) return@Runnable
        reopening = true
        soundReopened = true
        reopenSeek = true
        // (1 ms back: Media3 leaves out a seek to the very spot it is at)
        p.seekTo(at - 1)
        reopenSeek = false
    }

    /** the viewer pressed play or pause (or the party asked for it: then it is an echo and stays quiet) */
    private fun partyPlayIntent(playWhenReady: Boolean) {
        if (!spec.party || !started || closing || adRun != null || isLive) return
        val act = if (playWhenReady) PartyEvents.PLAY else PartyEvents.PAUSE
        if (!partyEcho.isEcho(act, positionSec(), SystemClock.elapsedRealtime())) emitParty(act)
    }

    override fun onPositionDiscontinuity(oldPosition: Player.PositionInfo, newPosition: Player.PositionInfo, reason: Int) {
        if (reason == Player.DISCONTINUITY_REASON_SEEK) {
            lastSeekAt = SystemClock.elapsedRealtime()
            audioHealth.restart()
            // a skip while the stream reopens is the viewer's own again: spinner, party and report as always
            if (!reopenSeek) {
                reopening = false
                soundReopened = false
            }
            if (!reopenSeek && spec.party && started && adRun == null && !isLive && !partyEcho.isEcho(PartyEvents.SEEK, newPosition.positionMs / 1000.0, lastSeekAt)) emitParty(PartyEvents.SEEK)
        }
        updateSession()
    }

    // ---------------------------------------------------------------- recovery (core/Recovery.kt decides, this carries it out)

    override fun onPlayerError(error: PlaybackException) {
        playReport.error(error.errorCodeName)
        rememberRefusedBitstream(error)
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

    /**
     * The TV / soundbar path would not open a bitstream this box said it could pass (an AudioTrack init failure on a
     * passthrough format): remember it, so the caps stop claiming it and the server converts it from the next session
     * on (the recovery below starts one). Never for PCM: that is not a passthrough claim.
     */
    private fun rememberRefusedBitstream(error: PlaybackException) {
        if (error.errorCode != PlaybackException.ERROR_CODE_AUDIO_TRACK_INIT_FAILED) return
        var c: Throwable? = error
        while (c != null && c !is AudioSink.InitializationException) c = c.cause
        val f = (c as? AudioSink.InitializationException)?.format ?: return
        val enc = f.sampleMimeType?.let { MimeTypes.getEncoding(it, f.codecs) } ?: return
        val p = DeviceProbe.ENCODINGS[enc] ?: return
        prefs.refusedPassthrough = prefs.refusedPassthrough + p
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
            RecoveryStep.REMUX -> failOver(error, f, PlayerEvents.RECOVER_REMUX, a.reason)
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
        // (paused stays paused: the retry only loads the stream again)
        p.prepare()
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
        if (adRun != null) return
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
        playReport.rebuffers++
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
        if (adRun == null && !isLive) Unplayable.fault(playable(tracks, C.TRACK_TYPE_VIDEO), playable(tracks, C.TRACK_TYPE_AUDIO))?.let {
            handleFault(it)
            return
        }
        if (isLive) applyLiveCaptions(tracks)
        updateSubsButton(tracks)
        noteAudio(tracks)
        applyFx()
        val video = tracks.groups.firstOrNull { it.type == C.TRACK_TYPE_VIDEO && it.isSelected }
        val fmt = video?.let { g -> (0 until g.length).firstOrNull { g.isTrackSelected(it) }?.let { g.getTrackFormat(it) } }
        val fps = fmt?.frameRate ?: Format.NO_VALUE.toFloat()
        if (fps > 0 && FrameRateMatcher.nominal(fps) != FrameRateMatcher.nominal(lastFps)) {
            lastFps = fps
            matchFrameRate(fps)
        }
    }

    private fun playable(tracks: Tracks, type: Int): List<Boolean> =
        tracks.groups.filter { it.type == type }.map { g -> (0 until g.length).any { g.isTrackSupported(it, true) } }

    override fun onAudioSessionIdChanged(audioSessionId: Int) {
        applyFx()
    }

    // ---------------------------------------------------------------- tracks

    /** the BFF chose the best audio for this device (e.g. TrueHD Atmos on a Shield, DD+ Atmos on a Fire TV) */
    private fun applyInitialAudio(tracks: Tracks) {
        val wanted = spec.audioIndex
        if (wanted != null && spec.isHls) return // a transcode/remux carries exactly the track the BFF asked Jellyfin for
        val groups = tracks.groups.filter { it.type == C.TRACK_TYPE_AUDIO }
        if (groups.size < 2) return
        val chosen = if (wanted != null) {
            fileGroup(wanted, tracks)?.takeIf { it.type == C.TRACK_TYPE_AUDIO } ?: return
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

    /**
     * The text group that shows subtitle track [index] in this stream, or null when this stream can't show it (a bitmap track
     * in a transcode, a format this device can't render). The menu lists only tracks this returns a group for.
     */
    private fun subtitleGroupFor(index: Int, tracks: Tracks): Tracks.Group? {
        // the track inside the file first: it is read along with the film. The whole-track address makes the server read the
        // whole film before the first line, and the picture waits for it
        if (!spec.isHls && spec.offlineId == null) fileGroup(index, tracks)?.takeIf { it.type == C.TRACK_TYPE_TEXT && it.isSupported }?.let { return it }
        return tracks.groups.firstOrNull { g -> g.type == C.TRACK_TYPE_TEXT && g.isSupported && g.length > 0 && g.getTrackFormat(0).id?.endsWith("ext-$index") == true }
    }

    /** the file's sound and text tracks as core/TrackMatch.kt compares them with the server's list */
    private fun fileTracks(tracks: Tracks): List<Pair<Tracks.Group, FileTrack>> =
        tracks.groups.filter { (it.type == C.TRACK_TYPE_AUDIO || it.type == C.TRACK_TYPE_TEXT) && it.length > 0 && it.getTrackFormat(0).id?.contains("ext-") != true }.map { g ->
            val f = g.getTrackFormat(0)
            // text is parsed while it loads: its own type is then in `codecs`
            g to FileTrack(f.id, f.language, if (f.sampleMimeType == MimeTypes.APPLICATION_MEDIA3_CUES) f.codecs else f.sampleMimeType)
        }

    /** the group in a direct-played file that is the server's track [index], or null */
    private fun fileGroup(index: Int, tracks: Tracks): Tracks.Group? {
        val file = fileTracks(tracks)
        return file.getOrNull(TrackMatch.find(spec.audioTracks + spec.subtitleTracks, index, file.map { it.second }))?.first
    }

    /** the windows this track is shown from when the stream itself does not carry it */
    private fun cuesOf(index: Int): String? = spec.subtitleTracks.firstOrNull { it.index == index }?.cues

    private var windowed: WindowedSubtitles? = null

    /** a language pick, for the box's own log and the play report */
    private fun notePick(what: String) {
        android.util.Log.i("EvsiuPlayer", what)
        playReport.pick(what)
    }

    private var pickedTextAt = 0L

    /** the first line of a picked subtitle track is on screen */
    private fun textShown() {
        if (pickedTextAt == 0L) return
        notePick("subtitles: first line after ${SystemClock.elapsedRealtime() - pickedTextAt} ms")
        pickedTextAt = 0L
    }

    private var playingAudio: String? = null

    /** the sound track that is really selected, noted when it changes */
    private fun noteAudio(tracks: Tracks) {
        val f = tracks.groups.firstOrNull { it.type == C.TRACK_TYPE_AUDIO && it.isSelected }?.getTrackFormat(0) ?: return
        val now = "${f.id} ${f.language} ${f.sampleMimeType}"
        if (now == playingAudio) return
        playingAudio = now
        notePick("audio: now $now")
    }

    private fun showWindowed(base: String?) {
        windowed?.stop()
        windowed = base?.let { b -> WindowedSubtitles(b, { positionSec() }, {
            val into = spec.subtitleTracks.firstOrNull { it.index == subtitleIndex }?.let { SubtitleMenu.madeInto(it) }
            if (into != null) Toast.makeText(this, getString(R.string.subtitle_untranslated, into), Toast.LENGTH_LONG).show()
        }, {
            if (it.isNotEmpty()) textShown()
            playerView.subtitleView?.setCues(it)
        }).also { it.start() } }
    }

    override fun onCues(cueGroup: CueGroup) {
        if (cueGroup.cues.isNotEmpty()) textShown()
        // the player empties the subtitle view on a seek or a track change: not while the windows draw in it
        windowed?.let { w -> playerView.post { w.redraw() } }
    }

    /** @return false when the wanted track is not in this stream (a bitmap track in a transcode, say): text is then off */
    private fun applySubtitle(index: Int, tracks: Tracks = player?.currentTracks ?: Tracks.EMPTY): Boolean {
        val p = player ?: return false
        subtitleIndex = index
        val group = if (index < 0) null else subtitleGroupFor(index, tracks)
        val cues = if (index < 0 || group != null) null else cuesOf(index)
        showWindowed(cues)
        notePick("subtitles: $index ${if (group != null) "track ${group.getTrackFormat(0).id}" else if (cues != null) "windows" else "none"}")
        pickedTextAt = if (group != null || cues != null) SystemClock.elapsedRealtime() else 0L
        val b = p.trackSelectionParameters.buildUpon().clearOverridesOfType(C.TRACK_TYPE_TEXT)
        if (index < 0) {
            p.trackSelectionParameters = b.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true).build()
            return true
        }
        if (group == null) {
            p.trackSelectionParameters = b.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true).build()
            return cues != null
        }
        p.trackSelectionParameters = b.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false).setOverrideForType(TrackSelectionOverride(group.mediaTrackGroup, 0)).build()
        return true
    }

    // ---------------------------------------------------------------- closed captions on live (CEA-608/708 in the channel)

    private fun textGroups(tracks: Tracks = player?.currentTracks ?: Tracks.EMPTY): List<Tracks.Group> = tracks.groups.filter { it.type == C.TRACK_TYPE_TEXT }

    /** the subtitle button: always on VOD; on live only when the channel carries text tracks (HLS declares or implies CEA-608; see docs) */
    private fun updateSubsButton(tracks: Tracks = player?.currentTracks ?: Tracks.EMPTY) {
        if (!::btnSubs.isInitialized) return
        btnSubs.visibility = if (!isLive || textGroups(tracks).any { it.isSupported }) View.VISIBLE else View.GONE
    }

    /** captions the viewer switched on stay on for the next channel; otherwise text stays off (the initial applySubtitle(-1)) */
    private fun applyLiveCaptions(tracks: Tracks) {
        if (!prefs.liveCaptions) return
        val groups = textGroups(tracks)
        if (groups.any { it.isSelected }) return
        val first = groups.firstOrNull { it.isSupported } ?: return
        selectText(first)
    }

    private fun selectText(g: Tracks.Group?) {
        val p = player ?: return
        val b = p.trackSelectionParameters.buildUpon().clearOverridesOfType(C.TRACK_TYPE_TEXT)
        p.trackSelectionParameters = if (g == null) b.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true).build()
        else b.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false).setOverrideForType(TrackSelectionOverride(g.mediaTrackGroup, 0)).build()
    }

    private fun showCaptionsPanel() {
        val groups = textGroups().filter { it.isSupported }
        if (groups.isEmpty()) return
        val items = mutableListOf<Pair<String, () -> Unit>>(getString(R.string.captions_off) to {
            prefs.liveCaptions = false
            selectText(null)
            hidePanel()
        })
        groups.forEachIndexed { i, g ->
            val f = g.getTrackFormat(0)
            items += CaptionLabel.of(f.label, f.language, f.sampleMimeType, f.codecs, f.accessibilityChannel, i) to {
                prefs.liveCaptions = true
                selectText(g)
                hidePanel()
            }
        }
        items += subtitleSizeItem { showCaptionsPanel() }
        val on = groups.indexOfFirst { it.isSelected }
        showPanel(getString(R.string.captions), items, if (on >= 0) on + 1 else 0)
    }

    private fun subtitleSizeItem(reopen: () -> Unit): Pair<String, () -> Unit> {
        val sizeName = when (subtitleSize()) {
            "small" -> R.string.size_small
            "large" -> R.string.size_large
            else -> R.string.size_medium
        }
        return getString(R.string.subtitle_size, getString(sizeName)) to {
            prefs.subtitleSize = SubtitleLook.nextSize(subtitleSize())
            applySubtitleLook()
            reopen()
        }
    }

    // ---------------------------------------------------------------- frame rate

    /**
     * The file's rate as the server knows it, before the first frame: an MKV or HLS stream often declares none to the player (the
     * Zidoo stayed at 60 Hz for a 23.976 film, 21 Dec 2026), and a switch now blanks the TV behind the loading screen, not in the film.
     */
    private fun matchKnownRate() {
        val fps = spec.frameRate.toFloat()
        if (isLive || fps <= 0f || Build.VERSION.SDK_INT >= 31) return
        lastFps = fps
        matchFrameRate(fps)
    }

    private fun matchFrameRate(fps: Float) {
        val nominal = FrameRateMatcher.nominal(fps)
        playReport.fps = nominal
        if (!prefs.frameRateMatching) return
        if (Build.VERSION.SDK_INT >= 31) {
            val surface = (playerView.videoSurfaceView as? SurfaceView)?.holder?.surface
            if (surface != null && surface.isValid) {
                // ALWAYS = also non-seamless switches (a brief HDMI blank), as the user's "match content frame rate" allows
                surface.setFrameRate(nominal, Surface.FRAME_RATE_COMPATIBILITY_FIXED_SOURCE, Surface.CHANGE_FRAME_RATE_ALWAYS)
                playReport.modeSwitches++
                return
            }
        }
        // Fire OS 6/7/8 and Android TV ≤ 11: ask for the matching display mode for this window
        val d = DeviceProbe.display(this) ?: return
        val cur = DeviceProbe.currentMode(d) ?: return
        val modes = DeviceProbe.modes(d)
        val mode = FrameRateMatcher.pick(modes, cur, nominal)
        playReport.mode = "${cur.refreshHz} Hz, wanted $nominal -> ${mode?.let { "mode ${it.id} ${it.refreshHz} Hz" } ?: "none fits"} of " +
            modes.joinToString(" ") { "${it.width}x${it.height}@${"%.2f".format(java.util.Locale.ROOT, it.refreshHz)}" }
        if (mode == null) return
        if (mode.id != cur.id) playReport.modeSwitches++
        window.attributes = window.attributes.also { it.preferredDisplayModeId = mode.id }
    }

    // ---------------------------------------------------------------- transport

    /** the bar's clock and chapter. Only while the controls show: each setText asks the whole window for a layout pass, and the tick
     *  used to do that twice a second for hidden controls through a whole film (wasted-work audit, 9 Dec 2026). */
    private fun drawVodClock(shown: Long, dur: Long) {
        val e = formatClock(shown)
        if (elapsed.text.toString() != e) elapsed.text = e
        val r = "-${formatClock(max(0L, dur - shown))}"
        if (remaining.text.toString() != r) remaining.text = r
        // the centre of the line under the scrub bar: the chapter being watched (the web bar's .vp-chapter-name)
        val chapter = Chapters.at(spec.chapters, shown / 1000.0)?.name.orEmpty()
        if (quality.text.toString() != chapter) quality.text = chapter
    }

    private fun onTick() {
        val p = player ?: return
        val now = SystemClock.elapsedRealtime()
        if (spec.party && partyLines != null) partyTick(now)
        val pos = p.currentPosition
        val dur = if (isLive) liveWindowMs(p) else if (p.duration > 0) p.duration else (spec.durationSec * 1000).roundToLong()
        if (isLive && dur > 0L) {
            // the window steps a segment at a time: draw it on the smoothed stream clock, not the raw sawtooth (core/Live.kt LiveBarSmoother)
            val po = livePeriodOffsetMs(p)
            val bar = liveSmooth.update(now, po, dur, pos, liveDefaultMs(p))
            liveShown = bar
            scrub.durationMs = bar.windowMs
            scrub.positionMs = bar.positionMs
            scrub.bufferedMs = (p.bufferedPosition - pos + bar.positionMs).coerceIn(0L, bar.windowMs)
        } else {
            liveShown = null
            scrub.durationMs = dur
            scrub.positionMs = pos
            scrub.bufferedMs = p.bufferedPosition
        }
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
        } else if (controls.visibility == View.VISIBLE) drawVodClock(scrubTarget ?: pos, dur)
        if (sleep.due(now)) {
            p.pause()
            Toast.makeText(this, R.string.sleep_paused, Toast.LENGTH_LONG).show()
        }
        val pill = if (controls.visibility == View.VISIBLE) sleep.pill(now, spec.next == null) else ""
        if (sleepPill.text.toString() != pill) sleepPill.text = pill
        sleepPill.visibility = if (pill.isEmpty()) View.GONE else View.VISIBLE
        val seg = Segments.active(spec.segments, pos / 1000.0)
        if (seg != activeSegment) {
            activeSegment = seg
            if (seg == null) {
                skip.visibility = View.GONE
                skipWantsFocus = false
            } else {
                skip.text = Segments.label(seg, spec.next != null)
                skip.visibility = View.VISIBLE
                skipWantsFocus = true
            }
        }
        // Skip intro / the Up Next card take the focus by themselves only on a quiet tick (core SelfFocus): never in the instant after a key
        takeSelfFocus()
        if (clock.due(now, p.isPlaying) && started) emit(PlayerEvents.PROGRESS)
        if (!started || closing) return
        // up next: the countdown card in the credits (core/UpNext.kt)
        if (spec.next != null) {
            // (a sleep timer set to the end of the episode: no countdown, nothing follows)
            val near = !sleep.atEnd && UpNext.nearEnd(pos / 1000.0, dur / 1000.0, creditsAtSec)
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
        // a frozen picture over running sound (core/FrozenPicture.kt): the position moves, so the watchdog above never sees it.
        // Tunneled frames skip the decoder counters, so it stays off there.
        val frames = if (prefs.tunneling && !isLive) null else p.videoDecoderCounters?.let { it.ensureUpdated(); it.renderedOutputBufferCount.toLong() }
        val framesDue = p.isPlaying && p.playbackState == Player.STATE_READY && adRun == null && now - lastSeekAt > 4000
        when (frozenPicture.update(now, frames, pos, framesDue)) {
            FrozenPicture.Step.RESEEK -> {
                lastSeekAt = now
                p.seekTo(pos)
            }
            FrozenPicture.Step.STALL -> if (!retryPending) handleFault(Fault(FaultKind.STALL))
            FrozenPicture.Step.NONE -> Unit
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

    /** the wall time of the live window's first moment (the stream's own clock), or null when the stream carries none */
    private fun liveWindowStartWallMs(p: ExoPlayer): Long? {
        val t = p.currentTimeline
        if (t.isEmpty) return null
        val ws = t.getWindow(p.currentMediaItemIndex, tlWindow).windowStartTimeMs
        return if (ws == C.TIME_UNSET) null else ws
    }

    /** the wall time of the moment on screen (the stream's own clock), else the wall clock: the bar names the show the picture shows */
    private fun pictureWallMs(): Long {
        val p = player ?: return System.currentTimeMillis()
        val ws = liveWindowStartWallMs(p) ?: return System.currentTimeMillis()
        return ws + p.currentPosition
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
        val smooth = liveShown
        // the "−0:42" label follows the smoothed bar too (raw, it flickered between LIVE and a few seconds behind with every refresh)
        val behind = if (scrubTarget == null && smooth != null) LiveShift.behindMs(smooth.defaultPositionMs, smooth.positionMs) else LiveShift.behindMs(def, scrubTarget ?: pos)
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
        liveControls(pos, dur, now)
        updateLiveBar(now)
    }

    /** Start over / Record visibility, and the guide refresh (through the web app: it holds the sign-in) */
    private fun liveControls(pos: Long, dur: Long, now: Long) {
        val live = spec.live ?: return
        val wall = System.currentTimeMillis()
        val np = LiveGuide.nowNext(liveNow, liveNext, pictureWallMs()).first
        syncRecordState(np)
        val recordingStart = startOverId != null && live.ctl && np != null && np.startMs == startOverForMs
        val inWindow = np != null && player?.let { LiveShift.startOver(np.startMs, liveWindowStartWallMs(it), dur, liveDefaultMs(it), pos) } != null
        setShown(btnStartOver, recordingStart || inWindow)
        setShown(btnRecord, live.ctl && np?.id != null)
        val label = getString(if (recording) R.string.stop_recording else R.string.record)
        if (btnRecord.text.toString() != label) btnRecord.text = label
        btnRecord.alpha = if (now < recordBusyUntil) 0.5f else 1f
        if (live.ctl && guideRefresh.due(now, wall, np?.endMs)) {
            guideRefresh.asked(now)
            emit(PlayerEvents.GUIDE, mapOf("channelId" to live.channelId))
        }
    }

    private fun setShown(v: View, on: Boolean) {
        val want = if (on) View.VISIBLE else View.GONE
        if (v.visibility != want) v.visibility = want
    }

    /** a new programme on screen: its recording state replaces the previous one's */
    private fun syncRecordState(np: LiveProgramSpec?) {
        if (np?.id == recordProgramId) return
        recordProgramId = np?.id
        recording = np?.timerId != null
        recordTimerId = np?.timerId
    }

    /** the web app's answers: a fresh guide for this channel, the result of Record */
    private fun onLiveUpdate(json: String) {
        MoreSpec.parse(json)?.let { more = it }
        val live = spec.live ?: return
        when (val u = LiveUpdate.parse(json) ?: return) {
            is LiveUpdate.Guide -> {
                if (u.channelId != live.channelId || tuning || closing || (u.now == null && u.next == null)) return
                liveNow = u.now
                liveNext = u.next
                updateSessionMetadata()
                updateLiveBar(SystemClock.elapsedRealtime())
            }
            is LiveUpdate.FavoriteResult -> {
                if (u.channelId != live.channelId) return
                favBusyUntil = 0L
                if (u.ok) favorite = u.favorite
                showFavorite()
                val msg = u.message ?: if (u.ok) null else getString(R.string.favorite_failed)
                if (msg != null) Toast.makeText(this, msg, Toast.LENGTH_SHORT).show()
            }
            is LiveUpdate.RecordResult -> {
                recordBusyUntil = 0L
                if (u.ok) {
                    recording = u.recording
                    recordTimerId = u.timerId
                    recordProgramId = u.programId
                }
                val msg = u.message ?: if (u.ok) null else getString(R.string.record_failed)
                if (msg != null) Toast.makeText(this, msg, Toast.LENGTH_SHORT).show()
            }
        }
    }

    /** the round star: filled gold = a favourite; the label says what pressing does */
    private fun showFavorite() {
        btnFav.setImageResource(if (favorite) R.drawable.ic_star else R.drawable.ic_star_outline)
        btnFav.contentDescription = getString(if (favorite) R.string.favorite_remove else R.string.favorite_add)
        btnFav.alpha = if (SystemClock.elapsedRealtime() < favBusyUntil) 0.5f else 1f
    }

    /** star / unstar the channel on screen through the web app (it holds the sign-in); the star flips at once and the answer confirms it */
    private fun toggleFavorite() {
        val live = spec.live ?: return
        val now = SystemClock.elapsedRealtime()
        if (!live.ctl || now < favBusyUntil) return
        favBusyUntil = now + 8_000L
        val on = !favorite
        favorite = on
        showFavorite()
        emit(PlayerEvents.FAVORITE, linkedMapOf("channelId" to live.channelId, "name" to live.name, "on" to on))
    }

    private fun toggleRecord() {
        val live = spec.live ?: return
        val now = SystemClock.elapsedRealtime()
        if (!live.ctl || now < recordBusyUntil) return
        val np = LiveGuide.nowNext(liveNow, liveNext, System.currentTimeMillis()).first ?: return
        val id = np.id ?: return
        recordBusyUntil = now + 15_000L
        emit(PlayerEvents.RECORD, linkedMapOf("programId" to id, "title" to np.title, "on" to !recording, "timerId" to recordTimerId))
    }

    /**
     * Start over: the programme's recording when the web app found one (it plays from the beginning, like the web player's button),
     * else the programme's start inside the DVR window the relay serves (or the window's start when the programme began before it).
     */
    private fun startOver() {
        val p = player ?: return
        val live = spec.live ?: return
        val np = LiveGuide.nowNext(liveNow, liveNext, pictureWallMs()).first ?: return
        val id = startOverId
        if (id != null && live.ctl && np.startMs == startOverForMs) return startOverFromRecording(id)
        val window = liveWindowMs(p)
        val so = LiveShift.startOver(np.startMs, liveWindowStartWallMs(p), window, liveDefaultMs(p), p.currentPosition) ?: return
        lastSeekAt = SystemClock.elapsedRealtime()
        p.seekTo(so.targetMs)
        p.play()
        scheduleHide()
    }

    /** leave the live stream for the programme's recording: like a zap, the web app navigates and hands the new session over (onNewIntent) */
    private fun startOverFromRecording(id: String) {
        val p = player ?: return
        ui.removeCallbacks(retryRun)
        endAdNow()
        sendStop()
        emit(PlayerEvents.STARTOVER, mapOf("startOverId" to id))
        tuning = true
        tuningSince = SystemClock.elapsedRealtime()
        tuningTarget = null
        retryPending = false
        liveBarUntil = tuningSince + 4000
        p.stop()
        p.clearMediaItems()
        buffering.visibility = View.VISIBLE
        updateSession()
    }

    private fun logos(): LogoLoader {
        logoLoader?.let { return it }
        val base = prefs.server
        return LogoLoader({ u -> base != null && ServerCheck.sameOrigin(base, u) }, { updateLiveBar(SystemClock.elapsedRealtime()) }).also { logoLoader = it }
    }

    /** the compact channel bar: number, name or logo, LIVE, now (with progress) and next; with the controls, and a few seconds after a zap */
    private fun updateLiveBar(now: Long) {
        val live = spec.live ?: return
        val show = !inPip && adRun == null && (controls.visibility == View.VISIBLE || now < liveBarUntil || tuning || zap?.waiting == true)
        liveBar.visibility = if (show) View.VISIBLE else View.GONE
        if (!show) return
        val target = zap?.highlighted ?: tuningTarget
        if (target != null || tuning) {
            // the channel the presses landed on (its programme is only known once it is tuned); or this one while starting over
            setLine(liveBarNum, target?.number ?: live.number)
            setLine(liveBarName, target?.name ?: live.name)
            livebarLogo.visibility = View.GONE
            liveBarPill.visibility = View.GONE
            setLine(liveBarNow, if (tuning) getString(if (target == null) R.string.starting_over else R.string.tuning) else "")
            setLine(liveBarNext, "")
            return
        }
        val (np, nx) = LiveGuide.nowNext(liveNow, liveNext, pictureWallMs())
        setLine(liveBarNum, live.number)
        // the channel's logo instead of its name once it has loaded (the web bar does the same); the name until then
        val logo = live.logoUrl?.let { u -> logos().also { it.request(u) }.get(u) }
        if (logo != null) {
            if (shownLogo !== logo) {
                livebarLogo.setImageBitmap(logo)
                shownLogo = logo
            }
            livebarLogo.visibility = View.VISIBLE
            liveBarName.visibility = View.GONE
        } else {
            livebarLogo.visibility = View.GONE
            setLine(liveBarName, live.name)
        }
        liveBarPill.visibility = View.VISIBLE
        setLine(liveBarNow, np?.let { "${it.title}  ${LiveGuide.clock(it.startMs)} \u2013 ${LiveGuide.clock(it.endMs)}" } ?: "")
        setLine(liveBarNext, nx?.let { getString(R.string.next_programme, LiveGuide.clock(it.startMs), it.title) } ?: "")
    }

    /** Go live: back to the live position (a few segments behind the newest, like a fresh tune) */
    private fun rejoinLive() {
        val p = player ?: return
        ui.removeCallbacks(commitScrub)
        scrubTarget = null
        steps.rest(-1L)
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
        if (tuning || closing || adRun != null) return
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
        endAdNow()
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
        // only the answer to a zap / Start over (we are waiting for it) is for an open player
        if (next == null || !tuning || closing) return
        setIntent(intent)
        val wasLive = isLive
        spec = next
        resetSession()
        // live -> Start over's recording (or back): the player was built for the other kind (live: 1 s start buffer and a 20 Mbit/s
        // first guess; VOD: the deep buffer). Rebuild it so a recording gets the VOD buffer instead of riding on the live one.
        if (wasLive != isLive && player != null) {
            player?.removeListener(this)
            player?.release()
            player = null
            buildPlayer()
        }
        // the governor starts fresh, so its cap from the last channel goes too (and a slow channel's lowest-rendition start
        // never carries into Start over's recording)
        if (::trackSelector.isInitialized) {
            trackSelector.setParameters(trackSelector.buildUponParameters().setMaxVideoBitrate(Int.MAX_VALUE).setForceLowestBitrate(forceLowest && isLive).build())
        }
        bindSpec()
        updateSessionMetadata()
        initAds()
        // a live channel, or (Start over) the programme's recording from its beginning
        if (isLive) startLive() else start(spec.startSec)
        updateSession()
    }

    // ---------------------------------------------------------------- your own ads (core/AdBreaks.kt, AdCues.kt, AdBox.kt, SportsAds.kt, VodAds.kt)

    /** set the ads up for this session (a zap hands this activity a new one): a live channel gets the planner and the sampler, a film or episode its pre-roll flag and mid-roll clock */
    private fun initAds() {
        ui.removeCallbacks(adTick)
        endAdNow()
        adSampler?.stopRing()
        adSampler?.cancel()
        adSampler = null
        adPlanner = null
        adsCfg = null
        vodBreaks = null
        vodPre = false
        vodPrefetch = null
        adPrefetchedUrl = null
        preHold = false
        adIgnoreAbsStart = Long.MIN_VALUE
        val cfg = spec.ads ?: return
        if (spec.isLive) {
            if (!cfg.any) return
            adsCfg = cfg
            adPlanner = LiveAdPlanner(cfg.overLive)
            val sampler = AdSampler { playerView.videoSurfaceView as? SurfaceView }
            // (the last seconds of the programme are kept, for the marks that stay on top of an ad window)
            sampler.startRing()
            adSampler = sampler
            // (no ad on tune-in and none by the clock: the only ads on a live channel are the covers of the channel's own breaks)
        } else {
            if (!cfg.anyVod) return
            adsCfg = cfg
            val memory = PlayerHub.adMemory
            // one ad before the picture, once per title (a recovery's new session of the same item does not repeat it)
            vodPre = cfg.pre > 0 && memory.claimPreRoll(spec.itemId)
            val plan = VodAds.planBreaks(spec.durationSec, VodAds.everyMinutes(cfg.everyMin, spec.durationSec), spec.chapters, spec.segments)
            if (plan.isNotEmpty()) vodBreaks = VodBreaks(plan, memory.takenFor(spec.itemId))
            vodPrevSec = spec.startSec
            vodPrevAt = SystemClock.elapsedRealtime()
        }
        ui.post(adTick)
    }

    /** the media playlist the player has loaded, and the breaks its tags mark (recomputed only when the playlist changed) */
    private fun refreshAdSpans(p: ExoPlayer) {
        val manifest = p.currentManifest as? HlsManifest ?: return
        val playlist = manifest.mediaPlaylist
        if (playlist === adPlaylist) return
        adPlaylist = playlist
        // a bare-CUE-OUT break whose first segment slid out of the window carries no tag any more: it still runs until its bound
        val carry = if (adRun != null && !adTagFrag) livePeriodOffsetMs(p).let { off -> AdCarry(adTagHardEndAbs - off, adTagStartAbs - off) } else null
        adSpans = AdCues.spans(playlist.tags, carry)
    }

    private fun onAdTick() {
        val cfg = adsCfg ?: return
        val p = player ?: return
        if (closing || tuning) return
        if (spec.isLive) tickLiveAds(cfg, p) else tickVodAds(cfg, p)
        // the tag text and the bar change a few times a second, not 20
        val now = SystemClock.uptimeMillis()
        if (now - adHudAt >= AD_HUD_MS) {
            adHudAt = now
            updateAdHud(p)
        }
    }

    private fun tickLiveAds(cfg: AdsSpec, p: ExoPlayer) {
        val planner = adPlanner ?: return
        if (!started) return
        var span: AdSpan? = null
        if (cfg.overLive) {
            refreshAdSpans(p)
            span = AdCues.at(adSpans, p.currentPosition)
            // a break that gave up (its ads would not play) is not started again while the playhead stays in it
            val s = span
            if (s != null && abs(s.startMs + livePeriodOffsetMs(p) - adIgnoreAbsStart) < 1500L) span = null
        }
        when (planner.tick(adRun != null, span)) {
            AdDecision.START_TAG -> startAdBreak(span)
            AdDecision.STOP_TAG -> endAdBreak()
            AdDecision.NONE -> Unit
        }
    }

    /**
     * A film or episode: the mid-roll clock (web: the 250 ms poll of the playhead against the planned seams). A seam the picture played through
     * starts the break; a seek over one takes it without an ad. A few seconds before the next seam its ad is chosen and loaded.
     */
    private fun tickVodAds(cfg: AdsSpec, p: ExoPlayer) {
        val now = SystemClock.elapsedRealtime()
        if (now - vodPollAt < VOD_POLL_MS) return
        vodPollAt = now
        val posSec = p.currentPosition / 1000.0
        val before = vodPrevSec
        val wallSec = (now - vodPrevAt) / 1000.0
        vodPrevSec = posSec
        vodPrevAt = now
        if (adRun != null || !p.isPlaying) return
        val breaks = vodBreaks ?: return
        if (breaks.tick(before, posSec, wallSec, p.playbackParameters.speed.toDouble()) != null) {
            beginVodBreak(AdKind.MID)
            return
        }
        if (vodPrefetch == null && breaks.prefetchPoint(posSec) != null) prefetchVodAd(cfg)
    }

    /** the next mid-roll's ad is chosen now and loaded (paused) into the ad player, so it starts the moment the picture reaches the seam */
    private fun prefetchVodAd(cfg: AdsSpec) {
        val run = AdRun(cfg.list, PlayerHub.adMemory.lastShown, AdKind.MID, count = cfg.perBreak)
        vodPrefetch = run
        val a = run.current ?: return
        val base = prefs.server
        if (base == null || !ServerCheck.sameOrigin(base, a.url)) return
        val ap = ensureAdPlayer()
        ap.setMediaItem(MediaItem.fromUri(a.url))
        ap.prepare()
        ap.playWhenReady = false
        adPrefetchedUrl = a.url
    }

    /** a film's or episode's ad (before the picture, or at a seam): the picture waits, the ad is skippable after 5 s */
    private fun beginVodBreak(kind: AdKind): Boolean {
        val cfg = adsCfg ?: return false
        val p = player ?: return false
        if (adRun != null || closing) return false
        val ahead = vodPrefetch
        vodPrefetch = null
        val run = if (ahead != null && ahead.kind == kind) ahead else AdRun(cfg.list, PlayerHub.adMemory.lastShown, kind, count = cfg.perBreak)
        if (run.empty()) return false
        adRun = run
        adSpan = null
        // the film waits (web: v.pause()); for a pre-roll it keeps loading behind the ad and the start is reported when the ad is over
        p.playWhenReady = false
        preHold = kind == AdKind.PRE && !started
        hidePanel()
        setControls(false)
        openAdLayer(run, null)
        return true
    }

    /** the playhead is inside a break the channel marked: cover it, with ads back to back until it ends */
    private fun startAdBreak(span: AdSpan?) {
        val cfg = adsCfg ?: return
        val p = player ?: return
        if (adRun != null || closing || tuning) return
        // the time left in the channel's break, when it says how long it runs: only ads that fit are played
        val left = span?.announcedEndMs?.let { (it - p.currentPosition) / 1000.0 }
        val run = AdRun(cfg.list, PlayerHub.adMemory.lastShown, leftSec = left)
        if (run.empty()) {
            // no ad fits a break this short (or the folder is empty): the channel's own break plays as it is, and is not tried again
            if (span != null) adIgnoreAbsStart = span.startMs + livePeriodOffsetMs(p)
            return
        }
        adRun = run
        adSpan = span
        if (span != null) {
            val off = livePeriodOffsetMs(p)
            adTagFrag = span.frag
            adTagStartAbs = span.startMs + off
            adTagHardEndAbs = span.hardEndMs + off
        }
        // the channel keeps playing under the ad, silent (disabled, not just turned down: a passthrough track has no volume)
        muteMain(true)
        hidePanel()
        setControls(false)
        openAdLayer(run, span?.announcedEndMs?.let { (it - p.currentPosition) / 1000.0 })
        // ... then look at the picture again every few seconds for the length of the break and settle into it (ads change, the window does not)
        adSampler?.begin()
        measureAdBox(run, 0)
        updateAdHud(p)
    }

    /** show the ad layer and start the first ad; [announcedSec] = how long the channel says its break lasts (picks the sports formats) */
    private fun openAdLayer(run: AdRun, announcedSec: Double?) {
        adBarShown = -1
        showAdHold(false)
        adKind = run.kind
        // the channel's own ad window and marks: start where they were last time (only a window two measurements agreed on is remembered)
        val geo = if (run.kind == AdKind.LIVE) AdGeo.parse(prefs.adGeo(spec.itemId)) else null
        adBox = geo?.box
        adBugs = geo?.bugs ?: emptyList()
        startSports(announcedSec)
        layoutAdStage()
        adLayer.animate().cancel()
        adLayer.alpha = 0f
        adLayer.visibility = View.VISIBLE
        adLayer.animate().alpha(1f).setDuration(AD_FADE_MS).start()
        playAd(run)
    }

    /** a sports channel's break: the broadcast-style parts over the ads (the foot line moves to the top so it does not sit under the banner) */
    private fun startSports(announcedSec: Double?) {
        val lp = adFoot.layoutParams as? FrameLayout.LayoutParams
        if (spec.live?.sports != true) {
            adDirector = null
            adSportsView.clear()
            adSportsView.visibility = View.GONE
            if (lp != null && lp.gravity != (Gravity.BOTTOM or Gravity.START)) {
                lp.gravity = Gravity.BOTTOM or Gravity.START
                adFoot.layoutParams = lp
            }
            return
        }
        adDirector = SportsAdDirector(announcedSec, !touchUi, PlayerHub.adMemory.lastVariant)
        adSportsView.visibility = View.VISIBLE
        if (lp != null) {
            lp.gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
            adFoot.layoutParams = lp
        }
    }

    private fun sponsorOf(run: AdRun): String = run.current?.name?.takeIf { it.isNotBlank() } ?: "Sponsor"

    /** what the sports parts show for the creative on screen now, or null while the stage has no size */
    private fun sportsFrame(d: SportsAdDirector, durSec: Double?, ms: Long): SportsFrame? {
        if (root.width <= 0 || root.height <= 0) return null
        val vs = player?.videoSize
        val vw = if (vs == null) 0.0 else vs.width * vs.pixelWidthHeightRatio.toDouble()
        val vh = if (vs == null) 0.0 else vs.height.toDouble()
        return d.frame(root.width.toDouble(), root.height.toDouble(), vw, vh, adBox, adBugs, durSec, ms)
    }

    /** a creative starts (the first of a break, the next one, a retry): its layout and banner style are chosen, the stinger wipes over the cut */
    private fun onCreativeStart(run: AdRun) {
        val d = adDirector ?: return
        d.startCreative(root.width.toDouble(), root.height.toDouble(), adBoxed)
        val f = sportsFrame(d, null, 0L) ?: return
        adSportsView.startCreative(sponsorOf(run), f.script.stingerMs)
        adSportsView.apply(f, sponsorOf(run), null)
    }

    private fun measureAdBox(run: AdRun, n: Int) {
        val sampler = adSampler ?: return
        if (n >= AD_MEASURES) return
        sampler.measure { m ->
            if (adRun !== run) return@measure
            when (m) {
                is AdSampler.Measured.Unreadable -> Unit // the picture cannot be read: the ad stays full-picture
                is AdSampler.Measured.Pending -> ui.postDelayed({ measureAdBox(run, n + 1) }, AD_MEASURE_GAP_MS)
                is AdSampler.Measured.Decided -> {
                    adBox = m.box
                    adBugs = m.bugs
                    prefs.setAdGeo(spec.itemId, AdGeo(m.box, m.bugs).toJson())
                    layoutAdStage()
                    ui.postDelayed({ measureAdBox(run, n + 1) }, AD_MEASURE_LONG_MS)
                }
            }
        }
    }

    private fun ensureAdPlayer(): ExoPlayer {
        adPlayer?.let { return it }
        // (no audio focus of its own: taking it would make the channel's player pause)
        val ap = ExoPlayer.Builder(this)
            .setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MOVIE).build(), false)
            .build()
        // ads are mastered far louder than a channel: they play at under half level (web AD_VOLUME)
        ap.volume = AD_VOLUME
        ap.addListener(adListener)
        adView.player = ap
        adPlayer = ap
        return ap
    }

    /**
     * Play the run's current ad. A live break loads the ad AFTER it too (a two-item playlist), so the next ad is already buffered when this one
     * ends and back-to-back ads have no gap; a film's ad that was chosen and loaded ahead of its seam starts from that.
     */
    private fun playAd(run: AdRun) {
        val a = run.current ?: return endAdBreak()
        PlayerHub.adMemory.lastShown = a.id
        val base = prefs.server
        // (an ad comes from the chosen server, like every other stream)
        if (base == null || !ServerCheck.sameOrigin(base, a.url)) return onAdFailed()
        val ap = ensureAdPlayer()
        if (adPrefetchedUrl == a.url && ap.mediaItemCount == 1 && ap.playerError == null) {
            ap.seekTo(0L)
        } else {
            val items = ArrayList<MediaItem>()
            items.add(MediaItem.fromUri(a.url))
            val up = run.upcoming
            if (up != null && ServerCheck.sameOrigin(base, up.url)) items.add(MediaItem.fromUri(up.url))
            ap.setMediaItems(items)
            ap.prepare()
        }
        adPrefetchedUrl = null
        ap.playWhenReady = true
        onCreativeStart(run)
    }

    /** the player moved on to the prefetched ad by itself: the run follows, the one after it is loaded, what played is dropped */
    private fun onAdAdvanced() {
        val run = adRun ?: return
        val ap = adPlayer ?: return
        // (the player already plays the queued ad: it is the current one whatever is left)
        if (run.next(liveLeftSec(), keepAhead = true) != AdRun.Step.PLAY) return endAdBreak()
        run.current?.let { PlayerHub.adMemory.lastShown = it.id }
        val base = prefs.server
        val up = AdPrefetch.missing(ap.mediaItemCount - ap.currentMediaItemIndex - 1, run.upcoming)
        if (up != null && base != null && ServerCheck.sameOrigin(base, up.url)) ap.addMediaItem(MediaItem.fromUri(up.url))
        if (ap.currentMediaItemIndex > 0) ap.removeMediaItems(0, ap.currentMediaItemIndex)
        onCreativeStart(run)
    }

    private fun onAdEnded() {
        val run = adRun ?: return
        when (run.next(liveLeftSec())) {
            AdRun.Step.PLAY -> playAd(run)
            AdRun.Step.HOLD -> showAdHold(true)
            AdRun.Step.DONE -> endAdBreak()
        }
    }

    private fun onAdFailed() {
        val run = adRun ?: return
        when (run.failed(liveLeftSec())) {
            AdRun.Step.PLAY -> playAd(run)
            AdRun.Step.HOLD -> showAdHold(true)
            AdRun.Step.DONE -> endAdBreak()
        }
    }

    /** the time left (s) in the channel's break, when it says how long it runs (null: a film's break, or no length) */
    private fun liveLeftSec(): Double? {
        val p = player ?: return null
        return adSpan?.announcedEndMs?.let { (it - p.currentPosition) / 1000.0 }
    }

    /**
     * The last seconds of a live break that no ad fits: the ad's last frame stays up, dimmed, the tag goes and "Back to live in 0:0x" shows
     * (never the channel's own ad, and nothing is cut); the channel is back the moment its break ends ([endAdBreak]).
     */
    private fun showAdHold(on: Boolean) {
        adView.alpha = if (on) 0.55f else 1f
        adTag.visibility = if (on) View.GONE else View.VISIBLE
        adBar.visibility = if (on) View.INVISIBLE else View.VISIBLE
        if (on) adFoot.visibility = View.VISIBLE
    }

    /** a film's or episode's ad is skipped (OK / Enter / Play after 5 s, or the button) */
    private fun skipAd() {
        val run = adRun ?: return
        if (AdSkip.canSkip(run.kind, run.playedMs)) onAdEnded()
    }

    /** the break is over: the ad fades out over the channel, which has been playing all along (its sound comes back); a film's picture goes on */
    private fun endAdBreak() {
        val run = adRun ?: return
        adRun = null
        adSpan = null
        // a break that gave up must not start again at once while the playhead is still inside the marked span
        if (run.finished && run.kind == AdKind.LIVE) adIgnoreAbsStart = adTagStartAbs
        adSampler?.cancel()
        adSampler?.startRing()
        // the channel is back this very moment (its sound too); the ad is cut and fades out over it
        adPlayer?.pause()
        if (run.kind == AdKind.LIVE) muteMain(false) else resumeAfterFilmAd()
        closeSports()
        adLayer.animate().cancel()
        adLayer.animate().alpha(0f).setDuration(AD_FADE_MS).withEndAction {
            if (adRun == null) {
                adLayer.visibility = View.GONE
                stopAdPlayback()
            }
        }.start()
    }

    /** the ad is over: the film goes on (a pre-roll reports its start now: the picture only starts here) */
    private fun resumeAfterFilmAd() {
        preHold = false
        val p = player ?: return
        if (!started && p.playbackState == Player.STATE_READY && !closing) markStarted()
        p.playWhenReady = true
    }

    /** the sports parts and the channel's redrawn marks go; the banner style is remembered for the next break */
    private fun closeSports() {
        adDirector?.lastVariantUsed?.let { PlayerHub.adMemory.lastVariant = it }
        adDirector = null
        adBugs = emptyList()
        if (::adSportsView.isInitialized) {
            adSportsView.clear()
            adSportsView.visibility = View.GONE
        }
        adMarks?.hide()
        applySqueeze(null)
    }

    /**
     * THE L-BAR HOOK. The only place that would scale the channel's own picture into a corner while a sports ad plays on the rest of the screen
     * (web: `transform: translate() scale()` on the channel's `<video>`). Not used yet: `SportsAds.NATIVE_CAN_SQUEEZE` is false, so no layout
     * ever asks for it, and this only puts the picture back. Whether a Fire TV Stick composes a scaled hardware video plane next to the ad's
     * texture view without a flash or a stall is untested (docs/sports-ads.md section 5). To enable after a Stick test: flip the flag and,
     * when [out] has a `squeezeScale`, set `playerView.pivotX = 0`, `pivotY = 0`, `scaleX = scaleY = squeezeScale`, `translationX = squeezeX`,
     * `translationY = squeezeY` (the layout calculator returns all four, unit-tested), call this again with null at the end of the break
     * (`closeSports`), and punch the hole `out.main` into `ad_stage` (the web uses a `clip-path` evenodd).
     */
    private fun applySqueeze(out: SportsLayoutOut?) {
        if (out == null || !SportsAds.NATIVE_CAN_SQUEEZE) {
            playerView.scaleX = 1f
            playerView.scaleY = 1f
            playerView.translationX = 0f
            playerView.translationY = 0f
        }
    }

    /** tear a break down at once (a zap, a new session, the channel closing): no fade */
    private fun endAdNow() {
        if (!::adLayer.isInitialized) return
        val had = adRun != null
        val kind = adKind
        adRun = null
        adSpan = null
        adSpans = emptyList()
        adPlaylist = null
        adSampler?.cancel()
        adLayer.animate().cancel()
        adLayer.visibility = View.GONE
        adLayer.alpha = 1f
        closeSports()
        stopAdPlayback()
        if (had && kind == AdKind.LIVE) muteMain(false)
    }

    private fun stopAdPlayback() {
        val ap = adPlayer ?: return
        ap.stop()
        ap.clearMediaItems()
        adPrefetchedUrl = null
    }

    private fun releaseAds() {
        adSampler?.stopRing()
        adSampler?.cancel()
        adSampler = null
        adMarks?.hide()
        adPlayer?.let {
            it.removeListener(adListener)
            it.release()
        }
        adPlayer = null
        adRun = null
    }

    /** the channel's sound (and its captions) off while an ad is up, back after it */
    private fun muteMain(on: Boolean) {
        val p = player ?: return
        p.trackSelectionParameters = p.trackSelectionParameters.buildUpon().setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, on).build()
        playerView.subtitleView?.visibility = if (on) View.GONE else View.VISIBLE
    }

    /** the ad fills the screen, or sits in the channel's own ad window (its frame stays the channel's) once that has been found; the channel's marks are drawn back over the window */
    private fun layoutAdStage() {
        val lp = adStage.layoutParams as? FrameLayout.LayoutParams ?: return
        val vs = player?.videoSize
        val vw = if (vs == null) 0.0 else vs.width * vs.pixelWidthHeightRatio.toDouble()
        val vh = if (vs == null) 0.0 else vs.height.toDouble()
        val frame = AdBox.frameRect(root.width.toDouble(), root.height.toDouble(), vw, vh)
        val rect = if (root.width > 0 && root.height > 0) AdBox.placed(adBox, frame) else null
        if (rect == null) {
            lp.width = FrameLayout.LayoutParams.MATCH_PARENT
            lp.height = FrameLayout.LayoutParams.MATCH_PARENT
            lp.leftMargin = 0
            lp.topMargin = 0
            lp.gravity = Gravity.NO_GRAVITY
            adView.resizeMode = AspectRatioFrameLayout.RESIZE_MODE_FIT
        } else {
            lp.width = max(1, rect.w.toInt())
            lp.height = max(1, rect.h.toInt())
            lp.leftMargin = rect.x.toInt()
            lp.topMargin = rect.y.toInt()
            lp.gravity = Gravity.TOP or Gravity.START
            // a window close to the ad's own 16:9 crops it a little to fill it; a very different one (a letterboxed 2.4:1 band, a tall column) shows the whole ad inside it
            val near = abs(rect.w / rect.h / (16.0 / 9.0) - 1.0) < 0.25
            adView.resizeMode = if (near) AspectRatioFrameLayout.RESIZE_MODE_ZOOM else AspectRatioFrameLayout.RESIZE_MODE_FIT
        }
        adBoxed = rect != null
        adStage.layoutParams = lp
        // the channel's own marks stay on top of its window, exactly where they are on air (copied from its picture a few times a second)
        val sv = playerView.videoSurfaceView as? SurfaceView
        val marks = if (rect != null && adBugs.isNotEmpty() && sv != null) MarkPlacement.place(adBugs, frame, sv.width, sv.height) else emptyList()
        adMarks?.show(marks)
    }

    /** the tag ("Ad · 0:06"), the line at the bottom (not in a window), the progress hairline, Skip ad (films), and the sports parts */
    private fun updateAdHud(p: ExoPlayer) {
        val run = adRun ?: return
        if (run.holding) {
            // the channel moved its end later: an ad fits again
            if (run.resume(liveLeftSec()) == AdRun.Step.PLAY) {
                showAdHold(false)
                playAd(run)
            } else {
                val foot = run.footer(adSpan?.announcedEndMs?.let { it - p.currentPosition })
                if (adFoot.text.toString() != foot) adFoot.text = foot
                return
            }
        }
        val ap = adPlayer
        val d = ap?.duration ?: C.TIME_UNSET
        val dur = if (d == C.TIME_UNSET || d <= 0L) 0L else d
        if (ap != null && ap.playbackState == Player.STATE_READY) run.onTime(ap.currentPosition, dur)
        val tagText = run.counter()
        if (adTag.text.toString() != tagText) adTag.text = tagText
        val untilLeft = adSpan?.announcedEndMs?.let { it - p.currentPosition }
        val foot = run.footer(untilLeft)
        if (adFoot.text.toString() != foot) adFoot.text = foot
        val footWant = if (adBoxed) View.GONE else View.VISIBLE
        if (adFoot.visibility != footWant) adFoot.visibility = footWant
        val skipWant = if (AdSkip.canSkip(run.kind, run.playedMs)) View.VISIBLE else View.GONE
        if (adSkip.visibility != skipWant) adSkip.visibility = skipWant
        val width = (adBar.width * run.fraction(dur)).toInt()
        if (width != adBarShown) {
            adBarShown = width
            val lp = adBarFill.layoutParams
            lp.width = width
            adBarFill.layoutParams = lp
        }
        val dir = adDirector
        if (dir != null) {
            val f = sportsFrame(dir, if (dur > 0L) dur / 1000.0 else null, ap?.currentPosition ?: 0L)
            if (f != null) adSportsView.apply(f, sponsorOf(run), null)
        }
    }

    /** keys while an ad is up: the volume keys work, OK / Enter / Play skip a film's ad once it can be skipped, every other key is kept from the player behind it (Back still leaves) */
    private fun adKey(event: KeyEvent): Boolean {
        val k = event.keyCode
        if (k == KeyEvent.KEYCODE_VOLUME_UP || k == KeyEvent.KEYCODE_VOLUME_DOWN || k == KeyEvent.KEYCODE_VOLUME_MUTE) return super.dispatchKeyEvent(event)
        val select = k == KeyEvent.KEYCODE_DPAD_CENTER || k == KeyEvent.KEYCODE_ENTER || k == KeyEvent.KEYCODE_NUMPAD_ENTER ||
            k == KeyEvent.KEYCODE_BUTTON_A || k == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE || k == KeyEvent.KEYCODE_MEDIA_PLAY
        if (select && event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) skipAd()
        return true
    }

    // ---------------------------------------------------------------- up next / still watching

    private fun showUpNext() {
        val n = spec.next ?: return
        upnextTitle.text = n.label
        upnextKicker.text = getString(R.string.next_episode_in, upNext.secondsLeft)
        upnext.visibility = View.VISIBLE
        skip.visibility = View.GONE
        upnextWantsFocus = true
        takeSelfFocus()
    }

    /** the remote's last key (any key): a card that appears right after it does not take the focus that key was meant for */
    private var lastKeyAt = Long.MIN_VALUE / 2
    private var skipWantsFocus = false
    private var upnextWantsFocus = false

    private fun takeSelfFocus() {
        if (!SelfFocus.allowed(SystemClock.uptimeMillis(), lastKeyAt) || panel.visibility == View.VISIBLE) return
        if (upnextWantsFocus) {
            upnextWantsFocus = false
            if (upnext.visibility == View.VISIBLE) upnextPlay.requestFocus()
        } else if (skipWantsFocus) {
            skipWantsFocus = false
            if (skip.visibility == View.VISIBLE && controls.visibility != View.VISIBLE) skip.requestFocus()
        }
    }

    private fun hideUpNext() {
        upnextWantsFocus = false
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

    /** the title is over and only a question is left on screen: Back, or a tap beside it, leaves */
    private var atEnd = false
    private var more: MoreSpec? = null

    /** a film, a show's last episode, or the next one when it does not start by itself: what now, instead of just closing (the web player's end card) */
    private fun showEndCard() {
        val card = spec.endCard ?: return close()
        atEnd = true
        hideUpNext()
        skip.visibility = View.GONE
        setControls(false)
        val items = mutableListOf<Pair<String, () -> Unit>>()
        val next = spec.next
        if (next != null) items += getString(R.string.end_next, next.label) to { advanceToNext(auto = false) }
        else more?.let { m -> items += getString(R.string.end_more, m.title) to { close(mapOf("more" to mapOf("kind" to m.kind, "id" to m.id))) } }
        if (card.film) items += getString(R.string.end_again) to { close(mapOf("again" to true)) }
        items += getString(R.string.end_done) to { close() }
        val title = if (next != null) spec.title else getString(if (card.film) R.string.end_film else R.string.end_show)
        showPanel(title, items, if (next != null) 0 else items.size - 1)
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
            skip.alpha = 1f
            upnext.alpha = 1f
            return
        }
        // the preview needs the room above the bar: Skip and the up-next card step aside while it shows (the web's .peeking)
        skip.alpha = 0f
        upnext.alpha = 0f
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
                    if (adRun == null) player?.pause()
                }
                override fun onStop() = close()
                // Alexa's "rewind 30 seconds" / "restart" arrive as a position; keep it inside the file
                override fun onSeekTo(pos: Long) = seekTo(SessionActions.clampSeek(pos, player?.duration?.takeIf { it > 0L } ?: 0L, isLive))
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
            .putString(MediaMetadata.METADATA_KEY_ARTIST, (if (spec.live != null) liveNow?.title else null) ?: spec.subtitle ?: "")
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
        // what Alexa / the media keys may ask for (core/VoiceLink.kt SessionActions): an ad can only be stopped, live seeks need the DVR window
        val actions = SessionActions.mask(adRun != null, spec.next != null || zap != null, isLive, isLive && liveWindowMs(p) > 0L)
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
        if ((inPip || adRun != null) && visible) return // the small window shows the picture only; an ad is up: no transport
        controls.visibility = if (visible) View.VISIBLE else View.GONE
        if (visible && !isLive) player?.let { p -> drawVodClock(scrubTarget ?: p.currentPosition, if (p.duration > 0) p.duration else (spec.durationSec * 1000).roundToLong()) }
        if (visible) {
            if (currentFocus == null || currentFocus == playerView) scrub.requestFocus()
            prefetchTrick()
            scheduleHide()
        } else {
            commitScrub()
            moreRow.visibility = View.GONE
            if (skip.visibility == View.VISIBLE) skip.requestFocus()
        }
    }

    private fun scheduleHide() {
        ui.removeCallbacks(hide)
        ui.postDelayed(hide, HIDE_AFTER_MS)
    }

    private fun togglePlay() {
        val p = player ?: return
        if (adRun != null) return
        if (scrubTarget != null) return commitScrub()
        // the desired state, not isPlaying: a press while it rebuffers after a resume pauses (it used to call play again, so the
        // viewer had to press twice and saw the icon flip)
        if (PlayIntent.toggleWantsPause(p.playWhenReady, p.playbackState)) p.pause() else resumePlayback()
    }

    private fun seekTo(ms: Long) {
        val p = player ?: return
        if (adRun != null) return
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
        aimSoon()
        if (steps.press(p.currentPosition, t, p.bufferedPosition)) seekTo(t)
        ui.removeCallbacks(commitScrub)
        ui.postDelayed(commitScrub, StepLander.REST_MS)
        scheduleHide()
    }

    /** the bar rests on a spot the player doesn't hold: the server starts reading the film there before the skip lands (core/SeekAim.kt) */
    private val aim = Runnable {
        val p = player ?: return@Runnable
        val t = scrubTarget ?: return@Runnable
        if (isLive || spec.offlineId != null || !SeekAim.needed(t, aimedMs, p.currentPosition, p.bufferedPosition)) return@Runnable
        val url = SeekAim.url(spec.url, t) ?: return@Runnable
        aimedMs = t
        Thread {
            try {
                val c = java.net.URL(url).openConnection() as java.net.HttpURLConnection
                c.connectTimeout = 3000
                c.readTimeout = 3000
                c.responseCode
                c.disconnect()
            } catch (_: Exception) {
                // a head start only: the skip works without it
            }
        }.apply { isDaemon = true }.start()
    }
    private var aimedMs: Long? = null

    private fun aimSoon() {
        ui.removeCallbacks(aim)
        ui.postDelayed(aim, SeekAim.REST_MS)
    }

    private fun commitScrub() {
        ui.removeCallbacks(commitScrub)
        ui.removeCallbacks(aim)
        aimedMs = null
        val t = scrubTarget ?: return
        scrubTarget = null
        scrub.scrubMs = null
        updateTrick(null)
        if (steps.rest(t)) seekTo(t)
    }

    private fun skipSegment() {
        val seg = activeSegment ?: return
        val next = spec.next
        if (seg.type == "Outro" && next != null) return advanceToNext(auto = false)
        seekTo((seg.endSec * 1000).roundToLong())
    }

    // ---------------------------------------------------------------- panels (resume, subtitles, audio, info)

    // ---------------------------------------------------------------- watch party (core/Party.kt)

    private fun startParty() {
        val d = resources.displayMetrics.density
        val ink = getColor(R.color.ink)
        val lines = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            // top left, across from the party pill (top right): small glass notes in the corner, never over the middle of the picture
            layoutParams = FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.TOP or Gravity.START).also {
                it.marginStart = (40 * d).toInt()
                it.topMargin = (28 * d).toInt()
            }
        }
        val pill = TextView(this).apply {
            setTextColor(ink)
            textSize = 15f
            setBackgroundResource(R.drawable.glass_panel)
            setPadding((14 * d).toInt(), (6 * d).toInt(), (14 * d).toInt(), (6 * d).toInt())
            layoutParams = FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.TOP or Gravity.END).also {
                it.topMargin = (28 * d).toInt()
                it.marginEnd = (40 * d).toInt()
            }
            visibility = View.GONE
        }
        root.addView(lines)
        root.addView(pill)
        partyLines = lines
        partyPill = pill
        btnParty.visibility = View.VISIBLE
        PlayerHub.party = { onPartyCommand(it) }
    }

    private fun emitParty(act: String, emoji: String? = null) {
        partyPosAt = SystemClock.elapsedRealtime()
        PlayerHub.emit(PartyEvents.json(spec.playSessionId, act, positionSec(), player?.playWhenReady == true, emoji))
    }

    private fun partyTick(now: Long) {
        if (started && now - partyPosAt >= PartyEvents.POS_EVERY_MS) emitParty(PartyEvents.POS)
        // lines fade out after a while: redraw only when the visible set changed
        if ((partyLines?.childCount ?: 0) != partyFeed.visible(now).size) renderPartyLines(now)
    }

    /** the party's commands; each change it causes is noted so that it is not reported back as the viewer's own */
    private fun onPartyCommand(json: String) {
        val p = player ?: return
        if (closing || adRun != null) return
        val now = SystemClock.elapsedRealtime()
        when (val c = PartyCommand.parse(json) ?: return) {
            is PartyCommand.Play -> {
                partySeek(c.sec, now)
                if (!p.playWhenReady) {
                    partyEcho.applied(PartyEvents.PLAY, null, now)
                    resumePlayback()
                }
            }
            is PartyCommand.Pause -> {
                if (p.playWhenReady) {
                    partyEcho.applied(PartyEvents.PAUSE, null, now)
                    p.pause()
                }
                partySeek(c.sec, now)
            }
            is PartyCommand.Seek -> partySeek(c.sec, now)
            is PartyCommand.Line -> {
                partyFeed.add(c, now)
                renderPartyLines(now)
            }
            is PartyCommand.Status -> {
                partyPill?.text = c.text
                partyPill?.visibility = if (c.text.isEmpty()) View.GONE else View.VISIBLE
            }
            PartyCommand.End -> {
                partyFeed.clear()
                renderPartyLines(now)
                partyPill?.visibility = View.GONE
                btnParty.visibility = View.GONE
            }
        }
    }

    private fun partySeek(sec: Double?, now: Long) {
        if (sec == null || Math.abs(positionSec() - sec) <= 1.0) return
        partyEcho.applied(PartyEvents.SEEK, sec, now)
        seekTo((sec * 1000).roundToLong())
    }

    /** plain TextViews: chat text is never read as markup */
    private fun renderPartyLines(now: Long) {
        val box = partyLines ?: return
        box.removeAllViews()
        val d = resources.displayMetrics.density
        val ink = getColor(R.color.ink)
        for (l in partyFeed.visible(now)) {
            // each note is its own small glass box, the same material as the party pill
            box.addView(TextView(this).apply {
                text = if (l.sys) l.text else "${l.name}   ${l.text}"
                setTextColor(ink)
                textSize = 16f
                maxWidth = (520 * d).toInt()
                setBackgroundResource(R.drawable.glass_panel)
                setPadding((16 * d).toInt(), (8 * d).toInt(), (16 * d).toInt(), (8 * d).toInt())
                layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).also { it.bottomMargin = (8 * d).toInt() }
            })
        }
    }

    private fun showReactions() {
        showPanel(getString(R.string.party_react), PartyEvents.REACTIONS.map { e ->
            e to {
                hidePanel()
                emitParty(PartyEvents.REACT, e)
            }
        })
    }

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
        // past either end of the list (or sideways) the ring stays where it is instead of looking for the bar behind the open panel. Back
        // closes the panel
        views.forEach { v ->
            v.id = View.generateViewId()
            v.nextFocusLeftId = v.id
            v.nextFocusRightId = v.id
        }
        views.firstOrNull()?.let { it.nextFocusUpId = it.id }
        views.lastOrNull()?.let { it.nextFocusDownId = it.id }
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

    /** Language: audio and subtitles in one place (the web bar's Language button) */
    private fun showLanguagePanel() {
        if (isLive) return showCaptionsPanel()
        showPanel(getString(R.string.language), listOf(getString(R.string.audio) to { showAudioPanel() }, getString(R.string.subtitles) to { showSubtitlePanel() }))
    }

    /** More: the second row of labelled buttons (chapters, speed, sleep, mini player, info), as the web bar */
    private fun toggleMore() {
        val open = moreRow.visibility != View.VISIBLE
        moreRow.visibility = if (open) View.VISIBLE else View.GONE
        if (open) (0 until moreRow.childCount).map { moreRow.getChildAt(it) }.firstOrNull { it.visibility == View.VISIBLE }?.requestFocus()
        else findViewById<View>(R.id.btn_more).requestFocus()
        scheduleHide()
    }

    /** a list's name, and under it what this copy lacks in the viewer's language */
    private fun listTitle(name: Int, note: String?): String = listOfNotNull(getString(name), note).joinToString("\n")

    private fun showSubtitlePanel(others: Boolean = false) {
        if (isLive) return showCaptionsPanel()
        // only what this stream can actually show (no entry that answers "unavailable"); before the tracks are known, the BFF's list
        // (a picture track that needs burning in elsewhere is drawn here when it is inside the file itself)
        val now = player?.currentTracks ?: Tracks.EMPTY
        val known = now.groups.any { it.type == C.TRACK_TYPE_TEXT }
        val tracks = spec.subtitleTracks.filter { !it.dup && (if (known) it.cues != null || subtitleGroupFor(it.index, now) != null else it.format != "burn-in") }
        val lists = SubtitleMenu.split(tracks)
        val open = others || lists.others.any { it.index == subtitleIndex }
        val rows = lists.main + if (open) lists.others else emptyList()
        val items = mutableListOf<Pair<String, () -> Unit>>(getString(R.string.subtitles_off) to { pickSubtitle(-1) })
        lists.main.forEach { t -> items += SubtitleMenu.name(t) to { pickSubtitle(t.index) } }
        if (open) lists.others.forEach { t -> items += t.label.ifEmpty { t.language } to { pickSubtitle(t.index) } }
        else if (lists.others.isNotEmpty()) items += getString(R.string.subtitle_others) to { showSubtitlePanel(others = true) }
        // (an older web build doesn't save the choices: it keeps the size alone)
        items += if (spec.prefs.subtitleMode != null) getString(R.string.subtitle_options) to { showSubtitleOptions() } else subtitleSizeItem { showSubtitlePanel(others) }
        val on = rows.indexOfFirst { it.index == subtitleIndex }
        showPanel(listTitle(R.string.subtitles, spec.subtitleNote), items, if (others && on < lists.main.size) 1 + lists.main.size else 1 + on)
    }

    private fun pickSubtitle(index: Int) {
        if (applySubtitle(index)) emit(PlayerEvents.SUBTITLE, mapOf("subtitleIndex" to index))
        else Toast.makeText(this, R.string.subtitle_unavailable, Toast.LENGTH_SHORT).show()
        hidePanel()
    }

    /** when subtitles show by themselves, their size and their look: each opens its list, and a pick shows on the picture at once */
    private fun showSubtitleOptions(at: Int = 0) {
        val modes = listOf("needed" to R.string.subtitle_mode_needed, "always" to R.string.subtitle_mode_always, "off" to R.string.subtitles_off)
        val sizes = listOf("small" to R.string.size_small, "medium" to R.string.size_medium, "large" to R.string.size_large)
        val looks = listOf("plain" to R.string.look_plain, "shadow" to R.string.look_shadow, "box" to R.string.look_box)
        fun row(i: Int, name: Int, key: String, now: String, list: List<Pair<String, Int>>, set: (String) -> Unit): Pair<String, () -> Unit> {
            val label = getString(list.firstOrNull { it.first == now }?.second ?: list[1].second)
            return "${getString(name)}: $label" to {
                showPanel(
                    getString(name),
                    list.map { (value, text) ->
                        getString(text) to {
                            set(value)
                            applySubtitleLook()
                            emit(PlayerEvents.SETTING, mapOf("key" to key, "value" to value))
                            showSubtitleOptions(i)
                        }
                    },
                    list.indexOfFirst { it.first == now }.coerceAtLeast(0),
                )
            }
        }
        showPanel(
            getString(R.string.subtitle_options),
            listOf(
                row(0, R.string.subtitle_mode, "subtitleMode", modePick ?: spec.prefs.subtitleMode ?: "needed", modes) { modePick = it },
                row(1, R.string.subtitle_size_name, "subtitleSize", subtitleSize() ?: "medium", sizes) {
                    sizePick = it
                    prefs.subtitleSize = null // the profile holds it now
                },
                row(2, R.string.subtitle_look, "subtitleStyle", stylePick ?: spec.prefs.subtitleStyle ?: "shadow", looks) { stylePick = it },
                getString(R.string.subtitles) to { showSubtitlePanel() },
            ),
            at,
        )
    }

    /**
     * Another audio track of the playing file, in place. The new track's samples start where the extractor has read to (up to the
     * whole forward buffer ahead), so on its own the switch left seconds of silence, and with tunneling or passthrough (a new sink
     * format) the sound could come back out of step with the picture (9 Dec, Spider-Verse on the Fire TV). Seeking to the current
     * position right after the reselection flushes both renderers and restarts them together on the new track: a short rebuffer
     * from the cache, then picture and sound in sync. An HLS session's languages are separate renditions: there the picture keeps
     * playing and only the sound changes (core AudioSwitch; 10 Dec, the seek cost Spider-Man ~1 s of stopped picture per switch).
     */
    private fun switchAudioTrack(p: ExoPlayer, g: Tracks.Group) {
        val at = p.currentPosition
        // the web app remembers the pick for this title, as it does for a pick in its own player
        val file = fileTracks(p.currentTracks)
        val picked = TrackMatch.indexOf(spec.audioTracks + spec.subtitleTracks, file.indexOfFirst { it.first.mediaTrackGroup == g.mediaTrackGroup }, file.map { it.second })
        if (!spec.isHls && !isLive) picked?.let { emit(PlayerEvents.AUDIO, mapOf("audioIndex" to it)) }
        val f = g.getTrackFormat(0)
        notePick("audio: $picked track ${f.id} ${f.language} ${f.sampleMimeType}")
        switchLoad?.switchedAtMs = SystemClock.elapsedRealtime()
        p.trackSelectionParameters = p.trackSelectionParameters.buildUpon().setOverrideForType(TrackSelectionOverride(g.mediaTrackGroup, 0)).build()
        if (AudioSwitch.seekAfter(spec.isHls, prefs.tunneling && !isLive)) p.seekTo(at)
    }

    /**
     * A transcode / remux carries only the audio track the server was asked for, so the other languages of the file are not in the
     * stream: picking one asks the web app for a new session with that track at this position (handed straight back here). Same as
     * the web player's audio switch on a single-audio stream. Null when the stream itself carries every language.
     */
    private fun sessionAudioItems(streamGroups: Int): List<Pair<String, () -> Unit>>? {
        if (!spec.isHls || isLive) return null
        val offer = spec.audioTracks.filter { !it.dup }
        if (offer.size < 2 || streamGroups >= offer.size) return null
        val playing = spec.audioIndex
        return offer.map { t ->
            val label = if (t.index == playing) "✓ ${t.label}" else t.label
            label to {
                hidePanel()
                if (t.index != playing && !closing) {
                    // not a fault: the web app starts the new session at this spot with this track and hands it back
                    emit(PlayerEvents.ERROR, linkedMapOf("message" to "audio switch", "code" to "AUDIO_SWITCH", "recover" to "resession", "audioIndex" to t.index))
                    close()
                }
            }
        }
    }

    /** the server's own sidecar session: start the other languages at the playhead while the panel is open (core/AudioWarm.kt) */
    private fun warmOtherAudio(p: ExoPlayer, groups: List<Tracks.Group>) {
        if (!spec.isHls || isLive) return
        val offer = spec.audioTracks.filter { !it.dup }
        val on = groups.firstOrNull { it.isSelected }?.getTrackFormat(0)
        val playing = on?.let { f ->
            offer.singleOrNull { !f.label.isNullOrEmpty() && it.label == f.label }?.index
                ?: offer.filter { !f.language.isNullOrEmpty() && it.language.equals(f.language, ignoreCase = true) }.singleOrNull()?.index
        }
        val urls = AudioWarm.urls(spec.url, offer.map { it.index }, playing, p.currentPosition)
        if (urls.isEmpty()) return
        // one thread per language: start it on the server, then keep its playlist, init and next pieces in memory (AudioPreload),
        // so a pick reads them here instead of asking the network one after another
        for (u in urls) Thread {
            try {
                val c = java.net.URL(u).openConnection() as java.net.HttpURLConnection
                c.connectTimeout = 3000
                c.readTimeout = 15000
                c.inputStream.use { it.skip(Long.MAX_VALUE) }
                c.disconnect()
                for (a in AudioWarm.aheadUrls(u)) {
                    if (closing) break
                    if (AudioPreload.has(a)) continue
                    val r = java.net.URL(a).openConnection() as java.net.HttpURLConnection
                    r.connectTimeout = 3000
                    r.readTimeout = 15000
                    try {
                        // 204: the server has no warm job for it (no free slot): Media3 fetches it as before
                        if (r.responseCode != 200) break
                        AudioPreload.put(a, r.inputStream.use { it.readBytes() })
                    } finally {
                        r.disconnect()
                    }
                }
            } catch (_: Exception) {
                // a warm-up only: the switch itself still works without it
            }
        }.apply { isDaemon = true }.start()
    }

    private fun showAudioPanel() {
        val p = player ?: return
        // only tracks this device can play (decode or pass through to the soundbar): a DTS / TrueHD track the sink can't take is left out
        val playable = p.currentTracks.groups.filter { it.type == C.TRACK_TYPE_AUDIO && it.isSupported }
        val file = if (spec.isHls) emptyList() else fileTracks(p.currentTracks)
        val shown = playable.map { g -> TrackMatch.indexOf(spec.audioTracks + spec.subtitleTracks, file.indexOfFirst { it.first == g }, file.map { it.second }) to g.getTrackFormat(0).label }
        val groups = AudioOrder.menu(spec.audioTracks, shown).map { playable[it] }
        warmOtherAudio(p, groups)
        sessionAudioItems(groups.size)?.let { items ->
            showPanel(listTitle(R.string.audio, spec.audioNote), items, spec.audioTracks.filter { !it.dup }.indexOfFirst { it.index == spec.audioIndex }.coerceAtLeast(0))
            return
        }
        val items = groups.map { g ->
            val f = g.getTrackFormat(0)
            val label = listOfNotNull(f.label, f.language?.uppercase(), AudioPick.codecName(f.sampleMimeType), AudioPick.channelLabel(f.channelCount)).distinct().joinToString(" · ")
            label to {
                if (!g.isSelected) switchAudioTrack(p, g)
                hidePanel()
            }
        }
        if (items.isEmpty()) return
        val all = items.toMutableList()
        if (Build.VERSION.SDK_INT >= 28) {
            // the web's Sound panel: Enhance Dialogue / Reduce Loud Sounds (decoded audio only)
            val av = AudioFx.availability(Build.VERSION.SDK_INT, isPassthrough())
            fun fxItem(nameRes: Int, on: Boolean, flip: () -> Unit) {
                all += "${getString(nameRes)}: ${getString(if (on) R.string.on else R.string.off)}" to {
                    if (av.ok) {
                        flip()
                        applyFx()
                        showAudioPanel()
                    } else Toast.makeText(this, av.reason ?: "", Toast.LENGTH_LONG).show()
                }
            }
            fxItem(R.string.fx_dialogue, prefs.fxDialogue) { prefs.fxDialogue = !prefs.fxDialogue }
            fxItem(R.string.fx_night, prefs.fxNight) { prefs.fxNight = !prefs.fxNight }
        }
        showPanel(listTitle(R.string.audio, spec.audioNote), all, groups.indexOfFirst { it.isSelected }.coerceAtLeast(0))
    }

    /**
     * The renderers for the Soundbar audio choice. Best: Media3 follows the HDMI sink's real capabilities (EDID, updated
     * on hot-plug). Dolby Digital: the sink may only take AC-3 (and only if the soundbar does), so a DD+ / TrueHD track
     * picked in the player can't sneak through either. PCM: no bitstream at all; this device decodes.
     */
    @Suppress("DEPRECATION") // the fixed-capabilities sink (no Context) is exactly what's wanted here
    private fun soundRenderers(out: SoundOutput): DefaultRenderersFactory {
        val ev = DeviceProbe.passthroughEvidence(this, prefs.refusedPassthrough)
        sinkFormats = PassthroughResolver.fixedList(ev, out)
        if (out != SoundOutput.BEST) checkBoxSound(false)
        if (out == SoundOutput.BEST) {
            // Media3 alone misses lossless formats on some Android 10-12 boxes (the Zidoo: TrueHD, DTS-HD MA); when the
            // stricter check in core/PassthroughEvidence.kt adds any, the sink takes the same list the server was told.
            // Everywhere else (nothing added) Media3 keeps following the HDMI sink live, as before.
            val r = PassthroughResolver.resolve(ev)
            playReport.bareSink = r.bare
            checkBoxSound(r.bare)
            if (r.added.isEmpty() && !r.bare) return object : DefaultRenderersFactory(this) {
                // Media3's own sink and stream provider, with the lead-in in between (LeadInOutput.kt)
                override fun buildAudioSink(context: Context, enableFloatOutput: Boolean, enableAudioOutputPlaybackParams: Boolean): AudioSink {
                    val streams = AudioTrackAudioOutputProvider.Builder(context).build()
                    leadInPossible = !isLive
                    return SyncedSink(
                        DefaultAudioSink.Builder(context)
                            .setAudioOutputProvider(LeadInProvider(streams, { leadInMs }) { streamLeadMs = it })
                            .setEnableFloatOutput(enableFloatOutput)
                            .setEnableAudioOutputPlaybackParameters(enableAudioOutputPlaybackParams)
                            .build(),
                    ) { streams.audioCapabilities }
                }
            }
            val enc = DeviceProbe.ENCODINGS.filterValues { it in r.formats }.keys
            return fixedSink(AudioCapabilities((enc + C.ENCODING_PCM_16BIT).toIntArray(), r.maxChannels))
        }
        val real = AudioCapabilities.getCapabilities(this, AudioAttributes.DEFAULT, null, emptyList())
        val fixed = when (out) {
            SoundOutput.DOLBY_DIGITAL ->
                AudioCapabilities(if (real.supportsEncoding(C.ENCODING_AC3)) intArrayOf(C.ENCODING_PCM_16BIT, C.ENCODING_AC3) else intArrayOf(C.ENCODING_PCM_16BIT), minOf(real.maxChannelCount, 6))
            else -> AudioCapabilities.DEFAULT_AUDIO_CAPABILITIES
        }
        return fixedSink(fixed)
    }

    /**
     * What the box itself does with the sound: a plug other than HDMI plays in silence (core/BoxSoundPlug.kt), decoding or folding it
     * there loses Atmos or the rear speakers (core/BoxSoundSettings.kt). Say which setting. Boxes without that service answer nothing.
     */
    private fun checkBoxSound(bare: Boolean) {
        val bitstream = prefs.effectiveSoundOutput != SoundOutput.PCM
        Thread {
            val plug = BoxSoundPlug.selected(boxAnswer(BoxSoundPlug.URL))
            val box = if (plug != null) BoxSoundSettings.parse(boxAnswer(BoxSoundSettings.URL)) else null
            runOnUiThread {
                playReport.soundPlug = plug
                playReport.boxSound = box?.line()
                if (isFinishing || isDestroyed) return@runOnUiThread
                val fault = box?.fault?.takeIf { bitstream && plug == "HDMI" && !boxFaultTold }
                when {
                    BoxSoundPlug.silentOverHdmi(plug) -> Toast.makeText(this, R.string.sound_plug, Toast.LENGTH_LONG).show()
                    fault != null -> {
                        boxFaultTold = true
                        Toast.makeText(this, if (fault == BoxSoundSettings.Fault.NOT_RAW) R.string.sound_not_raw else R.string.sound_downmix, Toast.LENGTH_LONG).show()
                    }
                    else -> tellBareSink(bare)
                }
            }
        }.start()
    }

    private fun boxAnswer(url: String): String? = try {
        val c = java.net.URL(url).openConnection() as java.net.HttpURLConnection
        c.connectTimeout = 1500; c.readTimeout = 3000
        try { if (c.responseCode == 200) c.inputStream.bufferedReader().use { it.readText() } else null } finally { c.disconnect() }
    } catch (_: Exception) { null }

    /** The soundbar's list shrank to plain Dolby Digital on a box that has seen a better one: say how to get it back (once per app start) */
    private fun tellBareSink(bare: Boolean) {
        if (!bare) {
            if (PassthroughResolver.resolve(DeviceProbe.passthroughEvidence(this, emptySet())).formats.size > 1) prefs.richSinkSeen = true
            return
        }
        if (!prefs.richSinkSeen || bareSinkTold) return
        bareSinkTold = true
        Toast.makeText(this, R.string.bare_sink, Toast.LENGTH_LONG).show()
    }

    @Suppress("DEPRECATION")
    private fun fixedSink(fixed: AudioCapabilities): DefaultRenderersFactory {
        return object : DefaultRenderersFactory(this) {
            override fun buildAudioSink(context: Context, enableFloatOutput: Boolean, enableAudioOutputPlaybackParams: Boolean): AudioSink =
                SyncedSink(
                    DefaultAudioSink.Builder()
                        .setAudioCapabilities(fixed)
                        .setEnableFloatOutput(enableFloatOutput)
                        .setEnableAudioOutputPlaybackParameters(enableAudioOutputPlaybackParams)
                        .build(),
                )
        }
    }

    /** the lip-sync offset in µs, read by the playback thread on every clock read (Prefs.audioSyncMs, changed live in the info panel) */
    @Volatile private var syncUs = 0L

    /** silence ahead of the sound after a start or skip, ms (Prefs.leadInMs, core/LeadIn.kt), read when a new sound stream opens */
    @Volatile private var leadInMs = 0
    /** what the stream now open really began with (0 = nothing: off, or not Dolby) */
    @Volatile private var streamLeadMs = 0
    private var leadInPossible = false

    /**
     * Lip sync (Edison, 20 Dec 2026: "there is audio delays"): the audio clock the video follows is moved by [syncUs], so with a
     * positive offset every frame is shown that much later (the picture waits for a soundbar that decodes Atmos / TrueHD late),
     * negative shows it earlier. Works the same for decoded sound and bitstreams (the clock, not the samples, moves).
     */
    private inner class SyncedSink(sink: AudioSink, private val caps: (() -> AudioCapabilities?)? = null) : androidx.media3.exoplayer.audio.ForwardingAudioSink(sink) {
        // the sink only knows its capabilities from Media3's own stream provider, not from a wrapped one
        override fun getAudioCapabilities(): AudioCapabilities? = if (caps != null) caps.invoke() else super.getAudioCapabilities()

        override fun getCurrentPositionUs(sourceEnded: Boolean): Long {
            val p = super.getCurrentPositionUs(sourceEnded)
            return if (p == AudioSink.CURRENT_POSITION_NOT_SET) p else (p - syncUs).coerceAtLeast(0L)
        }
    }

    private fun syncLabel(): String = prefs.audioSyncMs.let { ms ->
        when {
            ms == 0 -> getString(R.string.audio_sync_off)
            ms > 0 -> getString(R.string.audio_sync_later, ms)
            else -> getString(R.string.audio_sync_earlier, -ms)
        }
    }

    /** the formats this player's sound output was opened with (soundRenderers), null = Media3's live list */
    private var sinkFormats: Set<Passthrough>? = null

    /** what the current audio track goes out as, or null when it's decoded here: by the output this player really has, not by what the box could do */
    private fun passthroughFormat(): Passthrough? {
        val a = player?.audioFormat ?: return null
        val encoding = a.sampleMimeType?.let { MimeTypes.getEncoding(it, a.codecs) } ?: return null
        val format = DeviceProbe.ENCODINGS[encoding] ?: return null
        val sink = sinkFormats ?: AudioCapabilities.getCapabilities(this, AudioAttributes.DEFAULT, null, emptyList()).let { ac ->
            DeviceProbe.ENCODINGS.filterKeys { ac.supportsEncoding(it) }.values.toSet()
        }
        return PassthroughResolver.reaches(format, sink)
    }

    private fun onAudioUnderrun() {
        // only the automatic mode steps down; an explicit choice in the info panel is left alone
        if (prefs.soundOutput != "auto" || prefs.audioFallback) return
        if (!audioHealth.underrun(AudioHealth.heavy(passthroughFormat()))) return
        prefs.audioFallback = true
        Toast.makeText(this, R.string.sound_fallback, Toast.LENGTH_LONG).show()
    }

    private fun soundLabel(): String = getString(
        when (prefs.soundOutput) {
            "best" -> R.string.sound_best
            "dd" -> R.string.sound_dd
            "pcm" -> R.string.sound_pcm
            else -> if (prefs.audioFallback) R.string.sound_auto_dd else R.string.sound_auto
        },
    )

    /** does the current audio track reach the TV / soundbar as a bitstream? (decoded on this device otherwise) */
    private fun isPassthrough(): Boolean = passthroughFormat() != null

    /** put the sound adjustments (Prefs) on the player's current audio session; nothing on passthrough or below Android 9 */
    private fun applyFx() {
        if (Build.VERSION.SDK_INT < 28) return
        val p = player ?: return
        val wanted = AudioFx.plan(prefs.fxDialogue, prefs.fxNight, AudioFx.liveBoostDb(isLive, !touchUi))
        if (wanted == null && fx == null) return
        val plan = if (AudioFx.availability(Build.VERSION.SDK_INT, isPassthrough()).ok) wanted else null
        (fx ?: FxEngine().also { fx = it }).configure(p.audioSessionId, plan, p.audioFormat?.channelCount?.takeIf { it > 0 } ?: 2)
    }

    // ---------------------------------------------------------------- sleep timer (the web's Sleep panel)

    private fun showSleepPanel() {
        val items = mutableListOf<Pair<String, () -> Unit>>()
        items += getString(R.string.sleep_off) to {
            sleep.off()
            hidePanel()
        }
        if (!isLive) {
            items += getString(if (spec.next != null) R.string.sleep_end_episode else R.string.sleep_end_movie) to {
                sitting.sleepAtEnd(spec.itemId)
                hidePanel()
            }
        }
        SleepTimer.MINUTES.forEach { m ->
            items += getString(R.string.sleep_minutes, m) to {
                sleep.startTimer(SystemClock.elapsedRealtime(), m)
                hidePanel()
            }
        }
        val selected = when (sleep.kind) {
            SleepTimer.Kind.OFF -> 0
            SleepTimer.Kind.END -> 1
            SleepTimer.Kind.TIMER -> (if (isLive) 1 else 2) + SleepTimer.MINUTES.indexOf(sleep.minutes).coerceAtLeast(0)
        }
        showPanel(getString(R.string.sleep_timer), items, selected)
    }

    private fun audioName(f: Format): String? = AudioPick.codecName(f.sampleMimeType)

    /** What is really reaching the TV and soundbar (for the Fire TV test plan: Atmos, HDR, frame rate). */
    /** [fromEnd]: which switch keeps the focus when the panel is redrawn (4 = frame rate ... 1 = audio sync, 0 = after a skip) */
    private fun showInfoPanel(fromEnd: Int = 4) {
        val p = player ?: return
        val v = p.videoFormat
        val a = p.audioFormat
        val pass = isPassthrough()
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
            showInfoPanel(4)
        }
        items += "${getString(R.string.tunneling)}: ${getString(if (prefs.tunneling) R.string.on else R.string.off)}" to {
            prefs.tunneling = !prefs.tunneling
            Toast.makeText(this, R.string.tunneling_body, Toast.LENGTH_SHORT).show()
            showInfoPanel(3)
        }
        // Soundbar audio: Auto → Best → Dolby Digital 5.1 → PCM → Auto. Picking one clears the automatic step-down.
        items += "${getString(R.string.sound_output)}: ${soundLabel()}" to {
            prefs.soundOutput = when (prefs.soundOutput) {
                "auto" -> "best"
                "best" -> "dd"
                "dd" -> "pcm"
                else -> "auto"
            }
            prefs.audioFallback = false
            prefs.refusedPassthrough = emptySet()
            Toast.makeText(this, R.string.sound_output_body, Toast.LENGTH_SHORT).show()
            showInfoPanel(2)
        }
        // Audio sync (lip sync): steps of 40 ms (one 25 fps frame), live while the panel is open
        items += "${getString(R.string.audio_sync)}: ${syncLabel()}" to {
            val i = SYNC_STEPS.indexOf(prefs.audioSyncMs)
            prefs.audioSyncMs = SYNC_STEPS[(i + 1).mod(SYNC_STEPS.size)]
            syncUs = prefs.audioSyncMs * 1000L
            showInfoPanel(1)
        }
        // After a skip or pause: the soundbar gets silence first and the picture waits for it; heard from the next skip on
        if (leadInPossible) items += "${getString(R.string.lead_in)}: ${if (prefs.leadInMs == 0) getString(R.string.lead_in_off) else getString(R.string.lead_in_on, prefs.leadInMs)}" to {
            prefs.leadInMs = LeadIn.next(prefs.leadInMs)
            leadInMs = prefs.leadInMs
            showInfoPanel(0)
        }
        showPanel(getString(R.string.info), items, items.size - fromEnd - (if (leadInPossible) 1 else 0))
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
                // phones: a vertical drag on the left half = brightness, on the right half = volume
                if (touchUi && !downOnChrome && !inPip && panel.visibility != View.VISIBLE && ev.pointerCount == 1) {
                    if (!swiping && SwipeAdjust.axis(ev.x - downX, ev.y - downY, slop.toFloat()) == SwipeAdjust.Axis.VERTICAL) beginSwipe()
                    if (swiping) {
                        updateSwipe(ev.y - downY)
                        return true
                    }
                }
            }
            MotionEvent.ACTION_UP -> {
                if (swiping) endSwipe() else if (!downOnChrome && !moved) onScreenTap(ev.x)
            }
            MotionEvent.ACTION_CANCEL -> if (swiping) endSwipe()
        }
        return super.dispatchTouchEvent(ev)
    }

    private fun onScreenTap(x: Float) {
        // a tap outside an open list is "Back" for it (not for the resume question: that one needs an answer)
        if (panel.visibility == View.VISIBLE) {
            if (atEnd) return close()
            if (started || player?.playbackState != Player.STATE_IDLE) hidePanel()
            return
        }
        if (tuning || closing || adRun != null) return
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

    private fun currentBrightness(): Float {
        val b = window.attributes.screenBrightness
        if (b >= 0f) return b
        return try {
            Settings.System.getInt(contentResolver, Settings.System.SCREEN_BRIGHTNESS) / 255f
        } catch (_: Exception) {
            0.5f
        }
    }

    private fun audioManager(): AudioManager = getSystemService(AUDIO_SERVICE) as AudioManager

    private fun beginSwipe() {
        val side = SwipeAdjust.side(downX, root.width.toFloat())
        val start = if (side == SwipeAdjust.Side.LEFT) currentBrightness() else {
            val am = audioManager()
            // a box with fixed (HDMI) volume has nothing to move
            val max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
            if (am.isVolumeFixed || max <= 0) return
            am.getStreamVolume(AudioManager.STREAM_MUSIC).toFloat() / max
        }
        swiping = true
        swipeSide = side
        swipeStart = start
        ui.removeCallbacks(hideSwipeHud)
    }

    private fun updateSwipe(dy: Float) {
        val level = SwipeAdjust.level(swipeStart, dy, root.height.toFloat())
        if (swipeSide == SwipeAdjust.Side.LEFT) {
            window.attributes = window.attributes.also { it.screenBrightness = SwipeAdjust.brightness(level) }
            swipeHud.text = getString(R.string.brightness_pct, SwipeAdjust.percent(level))
        } else {
            val am = audioManager()
            am.setStreamVolume(AudioManager.STREAM_MUSIC, SwipeAdjust.volumeStep(level, am.getStreamMaxVolume(AudioManager.STREAM_MUSIC)), 0)
            swipeHud.text = getString(R.string.volume_pct, SwipeAdjust.percent(level))
        }
        swipeHud.visibility = View.VISIBLE
    }

    private fun endSwipe() {
        swiping = false
        ui.removeCallbacks(hideSwipeHud)
        ui.postDelayed(hideSwipeHud, 700L)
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
        steps.rest(-1L)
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
        aimSoon()
        if (done) {
            commitScrub()
            scheduleHide()
        }
    }

    // ---------------------------------------------------------------- picture-in-picture, portrait, cutouts (phones; TVs unaffected)

    private fun enterPip() {
        if (Build.VERSION.SDK_INT < 26) return
        if (!pipSupported || closing) return
        val v = player?.videoSize
        val (n, d) = Pip.aspect(v?.width ?: 0, v?.height ?: 0, v?.pixelWidthHeightRatio ?: 1f)
        try {
            enterPictureInPictureMode(PictureInPictureParams.Builder().setAspectRatio(Rational(n, d)).build())
        } catch (_: Exception) {
            // not allowed right now (e.g. the system refused): stay full screen
        }
    }

    /** Home on a phone / tablet while playing: keep the picture in a small window instead of stopping */
    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        if (Pip.shouldEnter(pipSupported, touchUi, player?.isPlaying == true, tuning, closing)) enterPip()
    }

    override fun onPictureInPictureModeChanged(isInPictureInPictureMode: Boolean, newConfig: Configuration) {
        if (Build.VERSION.SDK_INT >= 26) super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
        inPip = isInPictureInPictureMode
        if (inPip) {
            hidePanel()
            setControls(false)
            seekHint.visibility = View.GONE
            swipeHud.visibility = View.GONE
            sleepPill.visibility = View.GONE
            liveBar.visibility = View.GONE
        } else {
            setControls(true)
        }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        applyOrientationLayout()
    }

    /**
     * Portrait on a phone: the one-row landscape transport does not fit, so the button groups (live actions + the right-hand icons)
     * move into a second, horizontally scrolling row under the play cluster; the panel spans the width. Landscape and TVs: untouched.
     */
    private fun applyOrientationLayout() {
        val port = touchUi && resources.configuration.orientation == Configuration.ORIENTATION_PORTRAIT
        if (port == portrait) return
        portrait = port
        val dp = resources.displayMetrics.density
        val side = if (port) (12 * dp).toInt() else resources.getDimension(R.dimen.gutter).toInt()
        // a long chapter name ends in "…" instead of squeezing out the times beside it
        quality.maxWidth = ((if (port) 170 else 520) * dp).toInt()
        (transportBar.layoutParams as FrameLayout.LayoutParams).also {
            it.marginStart = side
            it.marginEnd = side
            transportBar.layoutParams = it
        }
        for (v in listOf(skip, upnext)) {
            (v.layoutParams as FrameLayout.LayoutParams).also {
                it.marginEnd = side
                v.layoutParams = it
            }
        }
        (panel.layoutParams as FrameLayout.LayoutParams).also {
            it.width = if (port) FrameLayout.LayoutParams.MATCH_PARENT else (360 * dp).toInt()
            it.marginStart = if (port) side else 0
            it.marginEnd = side
            panel.layoutParams = it
        }
        if (port) {
            val row = portraitRow ?: LinearLayout(this).also {
                it.orientation = LinearLayout.HORIZONTAL
                it.gravity = Gravity.CENTER_VERTICAL
                portraitRow = it
            }
            val scroll = rightScroll ?: HorizontalScrollView(this).also {
                it.isHorizontalScrollBarEnabled = false
                it.isFillViewport = true
                it.addView(row, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT))
                rightScroll = it
            }
            transportRow.removeView(liveActions)
            transportRow.removeView(rightGroup)
            row.addView(liveActions, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT))
            row.addView(rightGroup, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).also { it.marginStart = (12 * dp).toInt() })
            transportRow.minimumHeight = (112 * dp).toInt()
            (centerGroup.layoutParams as FrameLayout.LayoutParams).also {
                it.gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
                centerGroup.layoutParams = it
            }
            transportRow.addView(scroll, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM))
        } else {
            val scroll = rightScroll
            val row = portraitRow
            if (scroll != null && row != null) {
                row.removeView(liveActions)
                row.removeView(rightGroup)
                transportRow.removeView(scroll)
                transportRow.addView(liveActions, FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER_VERTICAL or Gravity.START))
                transportRow.addView(rightGroup, FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER_VERTICAL or Gravity.END))
            }
            transportRow.minimumHeight = 0
            (centerGroup.layoutParams as FrameLayout.LayoutParams).also {
                it.gravity = Gravity.CENTER_VERTICAL or Gravity.START
                centerGroup.layoutParams = it
            }
        }
        transportBar.requestLayout()
    }

    /** the display cutout (notch): controls keep inside the safe area, the picture keeps filling the whole screen */
    private fun applyInsets(insets: WindowInsets) {
        var l = 0
        var t = 0
        var r = 0
        var b = 0
        if (Build.VERSION.SDK_INT >= 28) {
            insets.displayCutout?.let {
                l = it.safeInsetLeft
                t = it.safeInsetTop
                r = it.safeInsetRight
                b = it.safeInsetBottom
            }
        }
        if (root.paddingLeft == l && root.paddingTop == t && root.paddingRight == r && root.paddingBottom == b) return
        root.clipToPadding = false
        root.setPadding(l, t, r, b)
        (playerView.layoutParams as FrameLayout.LayoutParams).also {
            it.setMargins(-l, -t, -r, -b)
            playerView.layoutParams = it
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
        if (event.action == KeyEvent.ACTION_DOWN) {
            lastKeyAt = SystemClock.uptimeMillis()
            // the viewer is driving: a card waiting to take the focus leaves it where the keys put it
            skipWantsFocus = false
            upnextWantsFocus = false
        }
        if (event.keyCode == KeyEvent.KEYCODE_BACK) return super.dispatchKeyEvent(event)
        // an ad is up (a channel's own break): the remote waits, like the web player's ad overlay
        if (adRun != null) return adKey(event)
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
            adRun != null || atEnd -> close()
            // still loading (or asking where to start): one Back always leaves, whatever is drawn over the picture
            !started && !isLive -> close()
            upnext.visibility == View.VISIBLE -> dismissUpNext()
            panel.visibility == View.VISIBLE -> hidePanel()
            scrubTarget != null -> {
                ui.removeCallbacks(commitScrub)
                scrubTarget = null
                steps.rest(-1L)
                scrub.scrubMs = null
                updateTrick(null)
            }
            // an open More row closes before the bar it belongs to, as in the web player
            controls.visibility == View.VISIBLE && moreRow.visibility == View.VISIBLE -> toggleMore()
            // a visible bar always goes first (paused or rebuffering too): Back hides it, the next Back leaves
            controls.visibility == View.VISIBLE -> {
                ui.removeCallbacks(hide)
                setControls(false)
            }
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
        showWindowed(null)
        if (::spec.isInitialized) {
            sendStop()
            if (!closing) emit(PlayerEvents.CLOSED, reportExtra())
        }
        if (Build.VERSION.SDK_INT >= 31 && ::playerView.isInitialized) {
            (playerView.videoSurfaceView as? SurfaceView)?.holder?.surface?.takeIf { it.isValid }?.setFrameRate(0f, Surface.FRAME_RATE_COMPATIBILITY_DEFAULT, Surface.CHANGE_FRAME_RATE_ONLY_IF_SEAMLESS)
        }
        // only this player's own hooks: a newer player that opened before this one finished closing keeps its own
        val mine = PlayerHub.owner === hubToken
        if (mine) {
            PlayerHub.closeQuietly = null
            PlayerHub.liveUpdate = null
            PlayerHub.party = null
        }
        releaseAds()
        trickLoader?.close()
        logoLoader?.close()
        if (Build.VERSION.SDK_INT >= 28) fx?.release()
        fx = null
        mediaSession?.let {
            it.isActive = false
            it.release()
        }
        mediaSession = null
        player?.removeListener(this)
        player?.release()
        player = null
        PlayerHub.sound.gone(hubToken)
        if (mine) {
            PlayerHub.playing = false
            PlayerHub.owner = null
        }
        super.onDestroy()
    }
}

/** VOD buffer (see the load control in PlayerActivity): durations in ms, and the byte budget from the app's heap ceiling */
internal const val VOD_MIN_BUFFER_MS = 60_000
internal const val VOD_MAX_BUFFER_MS = 150_000

/** played video kept for an in-memory seek to the playhead (audio switch, short skip back); from the keyframe before it */
internal const val VOD_BACK_BUFFER_MS = 8_000
internal const val VOD_START_MS = 2_500
internal const val VOD_AFTER_REBUFFER_MS = 6_000
internal fun vodBufferBytes(maxHeap: Long): Int = (maxHeap / 2).coerceIn(64L shl 20, 400L shl 20).toInt()
