package com.evsiu.cinema.tv

import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.KeyEvent
import android.view.Surface
import android.view.SurfaceView
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.ProgressBar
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
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.audio.AudioCapabilities
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector
import androidx.media3.ui.CaptionStyleCompat
import androidx.media3.ui.PlayerView
import androidx.media3.ui.SubtitleView
import com.evsiu.cinema.core.FrameRateMatcher
import com.evsiu.cinema.core.KeyMap
import com.evsiu.cinema.core.PlaySpec
import com.evsiu.cinema.core.PlayerAction
import com.evsiu.cinema.core.PlayerEvents
import com.evsiu.cinema.core.ProgressClock
import com.evsiu.cinema.core.SegmentSpec
import com.evsiu.cinema.core.Segments
import com.evsiu.cinema.core.SubtitlePick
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
 *  - optional tunneled playback, SRT/ASS/PGS subtitles, remote media keys.
 * Progress goes back to the web app as events (PlayerHub), which reports to the BFF like its own player.
 */
@OptIn(UnstableApi::class)
class PlayerActivity : TvActivity(), Player.Listener {
    companion object {
        const val EXTRA_SPEC = "spec"
        private const val HIDE_AFTER_MS = 5000L
        private const val SCRUB_COMMIT_MS = 700L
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
        subtitleIndex = spec.subtitleIndex
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        setContentView(R.layout.activity_player)
        bindViews()
        buildPlayer()
        if (spec.resumePrompt && spec.startSec > 5) showResumePanel() else start(spec.startSec)
        ui.post(tick)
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
        findViewById<TextView>(R.id.title).text = spec.title
        findViewById<TextView>(R.id.subtitle).text = spec.subtitle ?: ""
        quality.text = spec.qualityLine ?: spec.quality
        playBtn.setOnClickListener { togglePlay() }
        findViewById<ImageButton>(R.id.btn_back10).setOnClickListener { seekBy(-10_000) }
        findViewById<ImageButton>(R.id.btn_fwd10).setOnClickListener { seekBy(10_000) }
        findViewById<ImageButton>(R.id.btn_subs).setOnClickListener { showSubtitlePanel() }
        findViewById<ImageButton>(R.id.btn_audio).setOnClickListener { showAudioPanel() }
        findViewById<ImageButton>(R.id.btn_info).setOnClickListener { showInfoPanel() }
        val nextTo = spec.next
        if (nextTo != null) {
            val nextBtn = findViewById<ImageButton>(R.id.btn_next)
            nextBtn.visibility = View.VISIBLE
            nextBtn.setOnClickListener { close(mapOf("next" to mapOf("titleId" to nextTo.titleId, "episodeId" to nextTo.episodeId))) }
        }
        val speeds = floatArrayOf(1f, 1.25f, 1.5f, 2f, 0.75f)
        var speedAt = 0
        findViewById<ImageButton>(R.id.btn_speed).setOnClickListener {
            speedAt = (speedAt + 1) % speeds.size
            player?.setPlaybackSpeed(speeds[speedAt])
            android.widget.Toast.makeText(this, if (speeds[speedAt] == 1f) "Normal speed" else "${speeds[speedAt]}× speed", android.widget.Toast.LENGTH_SHORT).show()
        }
        // the list panel (subtitles / audio / info / resume) sits exactly on top of the transport bar, right edges aligned
        val transportBar = findViewById<View>(R.id.transport)
        val dp = resources.displayMetrics.density
        transportBar.addOnLayoutChangeListener { v, _, _, _, _, _, _, _, _ ->
            val lp = panel.layoutParams as? android.view.ViewGroup.MarginLayoutParams ?: return@addOnLayoutChangeListener
            val want = v.height + (16 * dp).toInt() + (8 * dp).toInt()
            if (lp.bottomMargin != want) {
                lp.bottomMargin = want
                panel.layoutParams = lp
            }
        }
        skip.setOnClickListener { skipSegment() }
        scrub.durationMs = (spec.durationSec * 1000).roundToLong()
    }

    private fun buildPlayer() {
        trackSelector = DefaultTrackSelector(this)
        trackSelector.setParameters(
            trackSelector.buildUponParameters()
                .setTunnelingEnabled(prefs.tunneling)
                // an AVR / soundbar switched on mid-film: re-select so E-AC-3 starts passing through
                .setAllowInvalidateSelectionsOnRendererCapabilitiesChange(true)
                .build(),
        )
        val renderers = DefaultRenderersFactory(this).setEnableDecoderFallback(true)
        val p = ExoPlayer.Builder(this, renderers)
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
        playerView.subtitleView?.apply {
            setStyle(captionStyle())
            setFractionalTextSize(SubtitleView.DEFAULT_TEXT_SIZE_FRACTION * 1.1f)
            setApplyEmbeddedStyles(true)
        }
        player = p
    }

    private fun captionStyle(): CaptionStyleCompat {
        val face: Typeface = if (Build.VERSION.SDK_INT >= 26) resources.getFont(R.font.ibm_plex_sans_semibold) else Typeface.DEFAULT_BOLD
        return CaptionStyleCompat(getColor(R.color.ink), 0x00000000, 0x00000000, CaptionStyleCompat.EDGE_TYPE_DROP_SHADOW, 0xCC000000.toInt(), face)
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

    override fun onPlaybackStateChanged(playbackState: Int) {
        buffering.visibility = if (playbackState == Player.STATE_BUFFERING) View.VISIBLE else View.GONE
        if (playbackState == Player.STATE_READY && !started) {
            started = true
            emit(PlayerEvents.START)
            clock.reset(SystemClock.elapsedRealtime())
        }
        if (playbackState == Player.STATE_ENDED) {
            val end = max(positionSec(), spec.durationSec)
            if (started && !stopSent) {
                stopSent = true
                emit(PlayerEvents.STOP, at = end)
            }
            val next = spec.next
            emit(PlayerEvents.ENDED, if (next != null) mapOf("next" to mapOf("titleId" to next.titleId, "episodeId" to next.episodeId)) else emptyMap(), at = end)
            close()
        }
    }

    override fun onIsPlayingChanged(isPlaying: Boolean) {
        playBtn.setImageResource(if (isPlaying) R.drawable.ic_pause else R.drawable.ic_play)
        playBtn.contentDescription = getString(if (isPlaying) R.string.pause else R.string.play)
        val p = player ?: return
        if (!isPlaying && started && !closing && p.playbackState == Player.STATE_READY && !p.playWhenReady) emit(PlayerEvents.PAUSE)
        if (isPlaying) scheduleHide() else setControls(true)
    }

    override fun onPlayerError(error: PlaybackException) {
        Toast.makeText(this, getString(R.string.playback_error, error.errorCodeName), Toast.LENGTH_LONG).show()
        emit(PlayerEvents.ERROR, mapOf("message" to (error.message ?: error.errorCodeName), "code" to error.errorCodeName))
        close()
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
        val wanted = spec.audioIndex ?: return
        if (spec.isHls) return // a transcode/remux carries exactly the track the BFF asked Jellyfin for
        val ordered = spec.audioTracks.sortedBy { it.index }
        val n = ordered.indexOfFirst { it.index == wanted }
        val groups = tracks.groups.filter { it.type == C.TRACK_TYPE_AUDIO }
        if (n < 0 || groups.size < 2 || n >= groups.size) return
        val p = player ?: return
        p.trackSelectionParameters = p.trackSelectionParameters.buildUpon()
            .setOverrideForType(TrackSelectionOverride(groups[n].mediaTrackGroup, 0))
            .build()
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
        val pos = p.currentPosition
        val dur = if (p.duration > 0) p.duration else (spec.durationSec * 1000).roundToLong()
        scrub.durationMs = dur
        scrub.positionMs = pos
        scrub.bufferedMs = p.bufferedPosition
        val shown = scrubTarget ?: pos
        elapsed.text = formatClock(shown)
        remaining.text = "-${formatClock(max(0L, dur - shown))}"
        val seg = Segments.active(spec.segments, pos / 1000.0)
        if (seg != activeSegment) {
            activeSegment = seg
            if (seg == null) skip.visibility = View.GONE else {
                skip.text = Segments.label(seg, spec.next != null)
                skip.visibility = View.VISIBLE
                if (controls.visibility != View.VISIBLE && panel.visibility != View.VISIBLE) skip.requestFocus()
            }
        }
        if (clock.due(SystemClock.elapsedRealtime(), p.isPlaying) && started) emit(PlayerEvents.PROGRESS)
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
        if (p.isPlaying) p.pause() else p.play()
    }

    private fun seekBy(deltaMs: Long) {
        val p = player ?: return
        p.seekTo(max(0L, p.currentPosition + deltaMs))
        scheduleHide()
    }

    private fun scrubBy(deltaMs: Long) {
        val p = player ?: return
        val dur = if (p.duration > 0) p.duration else Long.MAX_VALUE
        val t = ((scrubTarget ?: p.currentPosition) + deltaMs).coerceIn(0L, dur)
        scrubTarget = t
        scrub.scrubMs = t
        elapsed.text = formatClock(t)
        ui.removeCallbacks(commitScrub)
        ui.postDelayed(commitScrub, SCRUB_COMMIT_MS)
        scheduleHide()
    }

    private fun commitScrub() {
        ui.removeCallbacks(commitScrub)
        val t = scrubTarget ?: return
        scrubTarget = null
        scrub.scrubMs = null
        player?.seekTo(t)
    }

    private fun skipSegment() {
        val seg = activeSegment ?: return
        val next = spec.next
        if (seg.type == "Outro" && next != null) {
            sendStop()
            return close(mapOf("next" to mapOf("titleId" to next.titleId, "episodeId" to next.episodeId)))
        }
        player?.seekTo((seg.endSec * 1000).roundToLong())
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
        showPanel(getString(R.string.subtitles), items, 1 + tracks.indexOfFirst { it.index == subtitleIndex }.coerceAtLeast(-1))
    }

    private fun showAudioPanel() {
        val p = player ?: return
        val groups = p.currentTracks.groups.filter { it.type == C.TRACK_TYPE_AUDIO }
        val items = groups.map { g ->
            val f = g.getTrackFormat(0)
            val label = listOfNotNull(f.label, f.language?.uppercase(), audioName(f), if (f.channelCount > 0) "${f.channelCount}ch" else null).distinct().joinToString(" · ")
            label to {
                p.trackSelectionParameters = p.trackSelectionParameters.buildUpon().setOverrideForType(TrackSelectionOverride(g.mediaTrackGroup, 0)).build()
                hidePanel()
            }
        }
        if (items.isEmpty()) return
        showPanel(getString(R.string.audio), items, groups.indexOfFirst { it.isSelected }.coerceAtLeast(0))
    }

    private fun audioName(f: Format): String? = when (f.sampleMimeType) {
        MimeTypes.AUDIO_E_AC3_JOC -> "Dolby Digital Plus Atmos"
        MimeTypes.AUDIO_E_AC3 -> "Dolby Digital Plus"
        MimeTypes.AUDIO_AC3 -> "Dolby Digital"
        MimeTypes.AUDIO_TRUEHD -> "Dolby TrueHD"
        MimeTypes.AUDIO_DTS -> "DTS"
        MimeTypes.AUDIO_DTS_HD -> "DTS-HD"
        MimeTypes.AUDIO_DTS_UHD_P2 -> "DTS:X"
        MimeTypes.AUDIO_AAC -> "AAC"
        MimeTypes.AUDIO_FLAC -> "FLAC"
        MimeTypes.AUDIO_OPUS -> "Opus"
        else -> f.sampleMimeType
    }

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

    // ---------------------------------------------------------------- keys

    // Back is handled through OnBackInvokedCallback on API 33+ (TvActivity); this key path only serves Fire OS 7/8 (API 28–30).
    @android.annotation.SuppressLint("GestureBackNavigation")
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.keyCode == KeyEvent.KEYCODE_BACK) return super.dispatchKeyEvent(event)
        if (event.action != KeyEvent.ACTION_DOWN) return super.dispatchKeyEvent(event)
        if (panel.visibility == View.VISIBLE) return super.dispatchKeyEvent(event)
        val controlsVisible = controls.visibility == View.VISIBLE
        val focus = currentFocus
        val inButtons = controlsVisible && focus != null && focus != scrub && focus != playerView
        val skipFocused = focus == skip && skip.visibility == View.VISIBLE
        val action = KeyMap.action(event.keyCode, inButtons || skipFocused)
        if (!controlsVisible && action != PlayerAction.NONE && action != PlayerAction.BACK && !skipFocused) setControls(true)
        when (action) {
            PlayerAction.PLAY_PAUSE -> togglePlay()
            PlayerAction.PLAY -> player?.play()
            PlayerAction.PAUSE -> player?.pause()
            PlayerAction.STOP -> close()
            PlayerAction.SEEK_BACK -> scrubBy(-KeyMap.seekStepSec(event.repeatCount) * 1000L)
            PlayerAction.SEEK_FORWARD -> scrubBy(KeyMap.seekStepSec(event.repeatCount) * 1000L)
            PlayerAction.SKIP_BACK_BIG -> scrubBy(-600_000)
            PlayerAction.SKIP_FORWARD_BIG -> scrubBy(600_000)
            PlayerAction.NEXT -> spec.next?.let { n -> close(mapOf("next" to mapOf("titleId" to n.titleId, "episodeId" to n.episodeId))) }
            PlayerAction.PREVIOUS -> player?.seekTo(0)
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
            panel.visibility == View.VISIBLE -> {
                hidePanel()
                // Back on the resume question means "not now"
                if (!started && player?.playbackState == Player.STATE_IDLE) close()
            }
            scrubTarget != null -> {
                ui.removeCallbacks(commitScrub)
                scrubTarget = null
                scrub.scrubMs = null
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
        player?.removeListener(this)
        player?.release()
        player = null
        PlayerHub.playing = false
        super.onDestroy()
    }
}
