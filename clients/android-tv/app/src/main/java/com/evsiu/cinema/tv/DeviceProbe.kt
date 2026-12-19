package com.evsiu.cinema.tv

import android.content.Context
import android.hardware.display.DisplayManager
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
import com.evsiu.cinema.core.CapabilityMapper
import com.evsiu.cinema.core.CodecLevels
import com.evsiu.cinema.core.DeviceReport
import com.evsiu.cinema.core.DisplayMode
import com.evsiu.cinema.core.HdrType
import com.evsiu.cinema.core.MediaCaps
import com.evsiu.cinema.core.Passthrough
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

    @OptIn(UnstableApi::class)
    private fun passthrough(context: Context): Pair<Set<Passthrough>, Int> {
        val ac = AudioCapabilities.getCapabilities(context, AudioAttributes.DEFAULT, null, emptyList())
        val map = mapOf(
            C.ENCODING_AC3 to Passthrough.AC3,
            C.ENCODING_E_AC3 to Passthrough.EAC3,
            C.ENCODING_E_AC3_JOC to Passthrough.EAC3_JOC,
            C.ENCODING_AC4 to Passthrough.AC4,
            C.ENCODING_DTS to Passthrough.DTS,
            C.ENCODING_DTS_HD to Passthrough.DTS_HD,
            C.ENCODING_DTS_UHD_P2 to Passthrough.DTS_UHD,
            C.ENCODING_DOLBY_TRUEHD to Passthrough.TRUEHD,
        )
        return map.filterKeys { ac.supportsEncoding(it) }.values.toSet() to ac.maxChannelCount
    }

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
    private fun detail(context: Context, d: Display?, pt: Set<Passthrough>, ch: Int, modes: List<DisplayMode>): Map<String, Any?> = linkedMapOf(
        "brand" to Build.BRAND,
        "device" to Build.DEVICE,
        "hardware" to Build.HARDWARE,
        "board" to Build.BOARD,
        "firmware" to Build.DISPLAY,
        "webView" to webView(),
        "hdrTypes" to hdrTypes(d).map { it.name },
        "passthrough" to pt.map { it.name },
        "maxChannels" to ch,
        "currentMode" to currentMode(d)?.let { "${it.width}x${it.height}@${"%.3f".format(java.util.Locale.ROOT, it.refreshHz)}" },
        "modes" to modes.map { "${it.width}x${it.height}@${"%.3f".format(java.util.Locale.ROOT, it.refreshHz)}" }.distinct(),
        "decoders" to decoderNames(),
        "fireTv" to isFireTv(context),
    )

    fun report(context: Context, prefs: Prefs): DeviceReport {
        val d = display(context)
        val (video, audio) = decoders()
        val (pt, ch) = passthrough(context)
        val modes = modes(d)
        return DeviceReport(
            manufacturer = Build.MANUFACTURER ?: "",
            model = Build.MODEL ?: "",
            sdkInt = Build.VERSION.SDK_INT,
            fireTv = isFireTv(context),
            appVersion = BuildConfig.VERSION_NAME,
            displayMaxWidth = modes.maxOfOrNull { it.width } ?: 1920,
            displayMaxHeight = modes.maxOfOrNull { it.height } ?: 1080,
            hdrTypes = hdrTypes(d),
            videoDecoders = video,
            passthrough = pt,
            maxChannels = ch,
            audioDecoders = audio,
            ethernet = ethernet(context),
            tunneling = prefs.tunneling,
            soundOutput = prefs.effectiveSoundOutput,
            frameRateMatching = when {
                !prefs.frameRateMatching -> "off"
                Build.VERSION.SDK_INT >= 31 -> "surface"
                else -> "display-mode"
            },
            detail = detail(context, d, pt, ch, modes),
        )
    }

    fun caps(context: Context, prefs: Prefs): MediaCaps = CapabilityMapper.map(report(context, prefs))
}
