package com.evsiu.cinema.tv

import android.app.UiModeManager
import android.content.Context
import android.content.IntentFilter
import android.content.res.Configuration
import android.hardware.display.DisplayManager
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import android.view.Display
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.audio.AudioCapabilities
import com.evsiu.cinema.core.AdbProbe
import com.evsiu.cinema.core.CapabilityMapper
import com.evsiu.cinema.core.CodecLevels
import com.evsiu.cinema.core.DeviceReport
import com.evsiu.cinema.core.DisplayMode
import com.evsiu.cinema.core.HdrResolver
import com.evsiu.cinema.core.HdrType
import com.evsiu.cinema.core.MediaCaps
import com.evsiu.cinema.core.Passthrough
import com.evsiu.cinema.core.PassthroughEvidence
import com.evsiu.cinema.core.PassthroughResolver
import com.evsiu.cinema.core.SinkHdr
import com.evsiu.cinema.core.VideoDecoder

/**
 * Reads what this box + the connected TV/soundbar can do (MediaCodecList, Display HDR types and modes, Media3
 * AudioCapabilities for HDMI passthrough) into a [DeviceReport]; [CapabilityMapper] (plain Kotlin, unit-tested) turns
 * it into the web app's MediaCaps.
 */
object DeviceProbe {
    private val VIDEO_MIMES = setOf(CapabilityMapper.MIME_AVC, CapabilityMapper.MIME_HEVC, CapabilityMapper.MIME_VP9, CapabilityMapper.MIME_AV1, CapabilityMapper.MIME_DV)
    private val AUDIO_MIMES = setOf("audio/ac3", "audio/eac3", "audio/eac3-joc", "audio/ac4", "audio/vnd.dts", "audio/vnd.dts.hd", "audio/opus", "audio/flac", "audio/true-hd")

    fun isFireTv(context: Context): Boolean = context.packageManager.hasSystemFeature("amazon.hardware.fire_tv")

    fun display(context: Context): Display? =
        (context.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager).getDisplay(Display.DEFAULT_DISPLAY)

    fun modes(display: Display?): List<DisplayMode> =
        display?.supportedModes?.map { DisplayMode(it.modeId, it.physicalWidth, it.physicalHeight, it.refreshRate) } ?: emptyList()

    fun currentMode(display: Display?): DisplayMode? =
        display?.mode?.let { DisplayMode(it.modeId, it.physicalWidth, it.physicalHeight, it.refreshRate) }

    @Suppress("DEPRECATION") // Display.getHdrCapabilities is deprecated on API 34 in favour of Mode.getSupportedHdrTypes
    private fun hdrTypes(display: Display?): Set<HdrType> {
        val types = HashSet<Int>()
        if (display != null) {
            display.hdrCapabilities?.supportedHdrTypes?.forEach { types += it }
            if (Build.VERSION.SDK_INT >= 34) display.mode.supportedHdrTypes.forEach { types += it }
        }
        // Display.HdrCapabilities.HDR_TYPE_*: 1 Dolby Vision, 2 HDR10, 3 HLG, 4 HDR10+ (API 29)
        return types.mapNotNull {
            when (it) {
                1 -> HdrType.DOLBY_VISION
                2 -> HdrType.HDR10
                3 -> HdrType.HLG
                4 -> HdrType.HDR10_PLUS
                else -> null
            }
        }.toSet()
    }

    /** the last debugging-check answer (core/AdbProbe.kt): "off", "pending", "closed", "silent", "AUTH", "CNXN"... */
    @Volatile
    private var adbLocal: String = "pending"
    @Volatile
    private var adbStarted = false

    /** the answer so far, for the play report (the caps were sent before the check finished) */
    fun adbLocalNow(): String? = if (adbStarted) adbLocal else null

    /** Edison's Zidoo only, when switched on: a hello to the box's own debugging service from the box itself, once per launch */
    fun adbLocal(context: Context, prefs: Prefs): String? {
        if (!CapabilityMapper.isZidoo(Build.MANUFACTURER ?: "", Build.MODEL ?: "")) return null
        if (!prefs.debugProbe) return "off"
        if (!adbStarted) {
            adbStarted = true
            Thread {
                adbLocal = try {
                    java.net.Socket().use { s ->
                        s.connect(java.net.InetSocketAddress("127.0.0.1", 5555), 800)
                        s.soTimeout = 2000
                        s.getOutputStream().apply { write(AdbProbe.hello()); flush() }
                        val buf = ByteArray(4)
                        val n = try { s.getInputStream().read(buf) } catch (_: java.net.SocketTimeoutException) { -1 }
                        AdbProbe.describe(true, if (n >= 4) buf else null)
                    }
                } catch (_: java.net.ConnectException) {
                    AdbProbe.describe(false, null)
                } catch (_: Throwable) {
                    "error"
                }
            }.apply { isDaemon = true; name = "evsiu-adb-check" }.start()
        }
        return adbLocal
    }

    /** Amlogic's HDMI driver: what the TV itself lists (EDID). Unreadable (other SoCs, SELinux) = unknown. */
    private fun sysText(path: String): String? = try {
        java.io.File(path).takeIf { it.canRead() }?.readText()?.take(4000)
    } catch (_: Throwable) { null }

    fun sinkHdr(): SinkHdr = SinkHdr.parse(
        sysText("/sys/class/amhdmitx/amhdmitx0/dv_cap"),
        sysText("/sys/class/amhdmitx/amhdmitx0/hdr_cap"),
    )

    /** Android's HDR list, corrected by the HDMI driver where it can be read (core/HdrEvidence.kt) */
    fun resolvedHdrTypes(display: Display?): Set<HdrType> = HdrResolver.resolve(hdrTypes(display), sinkHdr())

    /**
     * Android claims Dolby Vision but the TV has none (the Zidoo with VS10 on the Samsung S95C): the player keeps the Dolby
     * Vision decoder out, so Media3 decodes DV 8.x on the HEVC decoder (HDR10 + HDR10+ metadata, which the TV shows).
     */
    fun dvDecoderBlocked(context: Context): Boolean {
        if (Prefs(context).dvDecoder == Prefs.DV_VS10) return false // the A/B test: let the box's Dolby decoder (VS10) map DV to HDR10
        val d = display(context)
        return HdrType.DOLBY_VISION in hdrTypes(d) && HdrType.DOLBY_VISION !in resolvedHdrTypes(d)
    }

    private fun isHardware(info: MediaCodecInfo): Boolean {
        if (Build.VERSION.SDK_INT >= 29) return info.isHardwareAccelerated
        val n = info.name.lowercase()
        return !(n.startsWith("omx.google.") || n.startsWith("c2.android.") || n.contains(".sw.") || n.endsWith(".sw"))
    }

    private fun decoders(): Pair<List<VideoDecoder>, Set<String>> {
        val video = ArrayList<VideoDecoder>()
        val audio = HashSet<String>()
        for (info in MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos) {
            if (info.isEncoder) continue
            for (type in info.supportedTypes) {
                val mime = type.lowercase()
                if (mime in AUDIO_MIMES) audio += mime
                if (mime !in VIDEO_MIMES) continue
                val caps = try {
                    info.getCapabilitiesForType(type)
                } catch (_: IllegalArgumentException) {
                    continue
                }
                val vc = caps.videoCapabilities
                video += VideoDecoder(
                    mime = mime,
                    hardware = isHardware(info),
                    maxWidth = vc?.supportedWidths?.upper ?: 1920,
                    maxHeight = vc?.supportedHeights?.upper ?: 1080,
                    profiles = caps.profileLevels.mapNotNull { CodecLevels.profileName(mime, it.profile) }.toSet(),
                    maxLevel = CodecLevels.maxLevel(mime, caps.profileLevels.map { it.level }),
                )
            }
        }
        return video to audio
    }

    /** Media3's encodings (also the player's fixed sink, [PlayerActivity.soundRenderers]) */
    val ENCODINGS: Map<Int, Passthrough> = linkedMapOf(
        C.ENCODING_AC3 to Passthrough.AC3,
        C.ENCODING_E_AC3 to Passthrough.EAC3,
        C.ENCODING_E_AC3_JOC to Passthrough.EAC3_JOC,
        C.ENCODING_AC4 to Passthrough.AC4,
        C.ENCODING_DTS to Passthrough.DTS,
        C.ENCODING_DTS_HD to Passthrough.DTS_HD,
        C.ENCODING_DTS_UHD_P2 to Passthrough.DTS_UHD,
        C.ENCODING_DOLBY_TRUEHD to Passthrough.TRUEHD,
    )

    /** what an HDMI sink lists beyond those: Dolby MAT carries TrueHD over HDMI (AudioFormat.ENCODING_DOLBY_MAT, API 30),
     *  DTS-HD MA (ENCODING_DTS_HD_MA, API 34) is DTS-HD */
    private val SINK_ALIASES: Map<Int, Passthrough> = mapOf(19 to Passthrough.TRUEHD, 29 to Passthrough.DTS_HD)

    /**
     * Every source Android has on what passes through (core/PassthroughEvidence.kt says why Media3's alone is not enough on
     * Android 10-12 boxes like the Zidoo); [refused] = formats whose AudioTrack failed to open here before (Prefs).
     */
    @OptIn(UnstableApi::class)
    fun passthroughEvidence(context: Context, refused: Set<Passthrough>): PassthroughEvidence {
        val ac = AudioCapabilities.getCapabilities(context, AudioAttributes.DEFAULT, null, emptyList())
        val media3 = ENCODINGS.filterKeys { ac.supportsEncoding(it) }.values.toSet()
        return PassthroughEvidence(media3, ac.maxChannelCount, directChannels(), hdmiSink(context), refused)
    }

    /** AudioTrack.isDirectPlaybackSupported at 48 kHz (a film track's rate) with 7.1, 5.1, stereo: the most channels that open */
    @OptIn(UnstableApi::class)
    private fun directChannels(): Map<Passthrough, Int> {
        if (Build.VERSION.SDK_INT < 29) return emptyMap()
        val attrs = AudioAttributes.DEFAULT.platformAudioAttributes
        val layouts = listOf(8 to AudioFormat.CHANNEL_OUT_7POINT1_SURROUND, 6 to AudioFormat.CHANNEL_OUT_5POINT1, 2 to AudioFormat.CHANNEL_OUT_STEREO)
        val out = LinkedHashMap<Passthrough, Int>()
        for ((enc, p) in ENCODINGS) {
            for ((ch, mask) in layouts) {
                val ok = try {
                    AudioTrack.isDirectPlaybackSupported(AudioFormat.Builder().setEncoding(enc).setSampleRate(48_000).setChannelMask(mask).build(), attrs)
                } catch (_: Throwable) {
                    false // an encoding this Android version doesn't know
                }
                if (ok) {
                    out[p] = ch
                    break
                }
            }
        }
        return out
    }

    /** what the HDMI sink (TV / soundbar / AVR) accepts: its output devices' encodings and the HDMI plug broadcast (EDID) */
    private fun hdmiSink(context: Context): Set<Passthrough> {
        val out = HashSet<Passthrough>()
        fun add(enc: Int) {
            (ENCODINGS[enc] ?: SINK_ALIASES[enc])?.let { out += it }
        }
        try {
            val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            val hdmi = setOf(AudioDeviceInfo.TYPE_HDMI, AudioDeviceInfo.TYPE_HDMI_ARC, 29 /* TYPE_HDMI_EARC, API 31 */)
            for (d in am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) if (d.type in hdmi) d.encodings.forEach(::add)
        } catch (_: Throwable) {
        }
        try {
            val plug = context.registerReceiver(null, IntentFilter(AudioManager.ACTION_HDMI_AUDIO_PLUG))
            if (plug?.getIntExtra(AudioManager.EXTRA_AUDIO_PLUG_STATE, 0) == 1) plug.getIntArrayExtra(AudioManager.EXTRA_ENCODINGS)?.forEach(::add)
        } catch (_: Throwable) {
        }
        return out
    }

    private fun isTvUi(context: Context): Boolean =
        (context.getSystemService(Context.UI_MODE_SERVICE) as UiModeManager).currentModeType == Configuration.UI_MODE_TYPE_TELEVISION

    private fun ethernet(context: Context): Boolean {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val n = cm.activeNetwork ?: return false
        return cm.getNetworkCapabilities(n)?.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) == true
    }

    /** the web view the system uses (Chromium version matters: the app needs 85+) */
    fun webViewVersion(): String? = webViewPackage()?.versionName

    private fun webView(): String? = webViewPackage()?.let { "${it.packageName} ${it.versionName}" }

    private fun webViewPackage(): android.content.pm.PackageInfo? = if (Build.VERSION.SDK_INT >= 26) {
        try {
            android.webkit.WebView.getCurrentWebViewPackage()
        } catch (_: Throwable) {
            null
        }
    } else null

    /** every video/audio decoder by name with its types (Dolby Vision: profiles), for diagnostics */
    private fun decoderNames(): List<String> {
        val out = ArrayList<String>()
        for (info in MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos) {
            if (info.isEncoder) continue
            val types = info.supportedTypes.map { it.lowercase() }.filter { it in VIDEO_MIMES || it in AUDIO_MIMES }
            if (types.isEmpty()) continue
            val dv = if (CapabilityMapper.MIME_DV in types) try {
                info.getCapabilitiesForType(CapabilityMapper.MIME_DV).profileLevels.mapNotNull { CodecLevels.profileName(CapabilityMapper.MIME_DV, it.profile) }.toSortedSet().joinToString("+")
            } catch (_: IllegalArgumentException) {
                ""
            } else ""
            out += "${info.name}${if (isHardware(info)) "" else "(sw)"}:${types.joinToString("|")}${if (dv.isNotEmpty()) "[$dv]" else ""}"
        }
        return out
    }

    /**
     * Raw measurements behind the caps, sent with them as `native.detail` and logged once by the server ("[device-caps]"): a new box
     * (the Zidoo Z9X 8K, whose firmware blocks debugging) is read from one play. Cheap (one codec list walk); never decides anything.
     */
    private fun detail(context: Context, d: Display?, pt: Set<Passthrough>, ch: Int, modes: List<DisplayMode>, ev: PassthroughEvidence, added: Set<Passthrough>): Map<String, Any?> = linkedMapOf(
        "brand" to Build.BRAND,
        "device" to Build.DEVICE,
        "hardware" to Build.HARDWARE,
        "board" to Build.BOARD,
        "firmware" to Build.DISPLAY,
        "abis" to Build.SUPPORTED_ABIS.toList(),
        "webView" to webView(),
        "hdrTypes" to hdrTypes(d).map { it.name },
        // the TV's own list from the HDMI driver (Amlogic) and what the app uses after it: DV claimed by the box but not the TV
        "hdrSink" to sinkHdr().let { listOf("dv=${it.dv}", "hdr10=${it.hdr10}", "hdr10plus=${it.hdr10plus}", "hlg=${it.hlg}") },
        "hdrUsed" to resolvedHdrTypes(d).map { it.name },
        "passthrough" to pt.map { it.name },
        "maxChannels" to ch,
        // where the passthrough list came from: Media3 / AudioTrack direct check (most channels) / HDMI sink (EDID) / added / refused
        "ptMedia3" to ev.media3.map { it.name },
        "ptDirect" to ev.direct.map { (p, c) -> "${p.name}:$c" },
        "ptHdmi" to ev.hdmi.map { it.name }.sorted(),
        "ptAdded" to added.map { it.name },
        "ptRefused" to ev.refused.map { it.name },
        "ptBareSink" to PassthroughResolver.resolve(ev).bare,
        "ptUnheard" to PassthroughResolver.resolve(ev).unheard.map { it.name },
        "tvUi" to isTvUi(context),
        "currentMode" to currentMode(d)?.let { "${it.width}x${it.height}@${"%.3f".format(java.util.Locale.ROOT, it.refreshHz)}" },
        "modes" to modes.map { "${it.width}x${it.height}@${"%.3f".format(java.util.Locale.ROOT, it.refreshHz)}" }.distinct(),
        "decoders" to decoderNames(),
        "fireTv" to isFireTv(context),
        "adbLocal" to adbLocal(context, Prefs(context)),
    )

    fun report(context: Context, prefs: Prefs): DeviceReport {
        val d = display(context)
        val (video, audio) = decoders()
        val ev = passthroughEvidence(context, prefs.refusedPassthrough)
        val pr = PassthroughResolver.resolve(ev)
        val pt = pr.formats
        val ch = pr.maxChannels
        val modes = modes(d)
        return DeviceReport(
            manufacturer = Build.MANUFACTURER ?: "",
            model = Build.MODEL ?: "",
            sdkInt = Build.VERSION.SDK_INT,
            fireTv = isFireTv(context),
            appVersion = BuildConfig.VERSION_NAME,
            displayMaxWidth = modes.maxOfOrNull { it.width } ?: 1920,
            displayMaxHeight = modes.maxOfOrNull { it.height } ?: 1080,
            hdrTypes = resolvedHdrTypes(d),
            videoDecoders = video,
            passthrough = pt,
            maxChannels = ch,
            audioDecoders = pr.decoders(audio),
            ethernet = ethernet(context),
            tunneling = prefs.tunneling,
            soundOutput = prefs.effectiveSoundOutput,
            frameRateMatching = when {
                !prefs.frameRateMatching -> "off"
                Build.VERSION.SDK_INT >= 31 -> "surface"
                else -> "display-mode"
            },
            detail = detail(context, d, pt, ch, modes, ev, pr.added),
        )
    }

    fun caps(context: Context, prefs: Prefs): MediaCaps = CapabilityMapper.map(report(context, prefs))
}
