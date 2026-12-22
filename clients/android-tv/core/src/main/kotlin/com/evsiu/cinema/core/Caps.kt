package com.evsiu.cinema.core

import kotlin.math.roundToInt

/**
 * Mirror of shared/quality/caps.ts `MediaCaps` (the web app's capability record). The Android app reports one of these
 * to the web UI through `window.evsiuNative.capabilities()`; the web app sends it with every /api/play and the BFF builds
 * the Jellyfin DeviceProfile from it with the existing builder (shared/quality/profile.ts).
 *
 * Client class: shared/quality/caps.ts has `'tizen' | 'apple' | 'chromium' | 'generic'`. Android TV maps to `generic` —
 * the same class `shieldCaps()` uses for an NVIDIA Shield — because every class-specific rule in profile.ts is either
 * Tizen-only (TS segments, DOVIWith* base-layer ranges), Apple-only (MinSegments 2) or Chrome-only (Opus in HLS), and
 * none of them fits ExoPlayer. With `generic` + `nativeHls: true` the profile is: every container ExoPlayer extracts as
 * direct play, fMP4 HLS for transcodes with keyframe-aligned segments, E-AC-3 5.1 as the conversion target whenever
 * E-AC-3 passes through (else AAC 5.1), and only the HDR ranges the display really shows. The extra `native` block says
 * which app/device produced it (ignored by the profile builder, shown in diagnostics).
 */
data class VideoCaps(
    val h264: Boolean,
    val hevc: Boolean,
    val hevcMain10: Boolean,
    val av1: Boolean,
    val vp9: Boolean,
    val maxWidth: Int,
    val h264Level: Int,
    val hevcLevel: Int,
)

/** @param baseLayer the player shows a Dolby Vision stream's HDR10 / HDR10+ / HLG / SDR base layer when it can't show Dolby
 *  Vision (Media3 decodes DV profile 8.x on the HEVC decoder), so the server may send DV 8.x files as they are */
data class HdrCaps(val hdr10: Boolean, val hdr10plus: Boolean, val hlg: Boolean, val dv: Boolean, val dvRequiresFallback: Boolean, val baseLayer: Boolean = true)

data class AudioCaps(
    val aac: Boolean,
    val opus: Boolean,
    val flac: Boolean,
    val ac3: Boolean,
    val eac3: Boolean,
    val eac3Atmos: Boolean,
    val truehd: Boolean,
    val dts: Boolean,
    val maxChannels: Int,
    val ac4: Boolean,
    val lpcm: Boolean,
    val dtsHd: Boolean,
)

data class NativeInfo(
    val platform: String,
    val appVersion: String,
    val manufacturer: String,
    val model: String,
    val sdkInt: Int,
    val fireTv: Boolean,
    val deviceClass: String,
    val tunneling: Boolean,
    val frameRateMatching: String,
    val soundOutput: String = "best",
    /** the raw measurements behind the caps (firmware, decoders, HDMI formats, display modes, web view): diagnostics only, the
     *  server logs it once per distinct report ("[device-caps]") so a new box can be read without a debugging connection */
    val detail: Map<String, Any?>? = null,
)

data class MediaCaps(
    val cls: String,
    val video: VideoCaps,
    val hdr: HdrCaps,
    val audio: AudioCaps,
    val passthrough: Boolean,
    val losslessBitstream: Boolean,
    val nativeHls: Boolean,
    val containers: List<String>,
    val networkCapMbps: Int? = null,
    val native: NativeInfo? = null,
) {
    fun toMap(): Map<String, Any?> {
        val m = LinkedHashMap<String, Any?>()
        m["cls"] = cls
        m["video"] = linkedMapOf(
            "h264" to video.h264, "hevc" to video.hevc, "hevcMain10" to video.hevcMain10, "av1" to video.av1, "vp9" to video.vp9,
            "maxWidth" to video.maxWidth, "h264Level" to video.h264Level, "hevcLevel" to video.hevcLevel,
        )
        m["hdr"] = linkedMapOf("hdr10" to hdr.hdr10, "hdr10plus" to hdr.hdr10plus, "hlg" to hdr.hlg, "dv" to hdr.dv, "dvRequiresFallback" to hdr.dvRequiresFallback, "baseLayer" to hdr.baseLayer)
        m["audio"] = linkedMapOf(
            "aac" to audio.aac, "opus" to audio.opus, "flac" to audio.flac, "ac3" to audio.ac3, "eac3" to audio.eac3, "eac3Atmos" to audio.eac3Atmos,
            "truehd" to audio.truehd, "dts" to audio.dts, "maxChannels" to audio.maxChannels, "ac4" to audio.ac4, "lpcm" to audio.lpcm, "dtsHd" to audio.dtsHd,
        )
        m["passthrough"] = passthrough
        m["losslessBitstream"] = losslessBitstream
        m["nativeHls"] = nativeHls
        m["containers"] = containers
        if (networkCapMbps != null) m["networkCapMbps"] = networkCapMbps
        if (native != null) {
            m["native"] = linkedMapOf<String, Any?>(
                "platform" to native.platform, "appVersion" to native.appVersion, "manufacturer" to native.manufacturer, "model" to native.model,
                "sdkInt" to native.sdkInt, "fireTv" to native.fireTv, "deviceClass" to native.deviceClass, "tunneling" to native.tunneling,
                "frameRateMatching" to native.frameRateMatching, "soundOutput" to native.soundOutput,
            ).also { n -> if (native.detail != null) n["detail"] = native.detail }
        }
        return m
    }

    fun toJson(): String = Json.stringify(toMap())

    companion object {
        const val WIDTH_4K = 3840
        const val WIDTH_8K = 7680
    }
}

/** Compressed audio formats the HDMI sink accepts as a bitstream (Media3 AudioCapabilities.supportsEncoding). */
enum class Passthrough { AC3, EAC3, EAC3_JOC, AC4, DTS, DTS_HD, DTS_UHD, TRUEHD }

/**
 * What the app sends to the TV / soundbar (player info panel → Soundbar audio).
 *  - BEST: every format the HDMI sink says it accepts (Atmos, TrueHD, DTS-HD ...), as measured from the EDID.
 *  - DOLBY_DIGITAL: Dolby Digital 5.1 (AC-3, 640 kbit/s) only. Some soundbars accept DD+ / Atmos over HDMI but their
 *    wireless link to the rear speakers crackles with it; plain DD 5.1 keeps the surround and is the lightest bitstream.
 *    The NAS converts everything else to AC-3 5.1 (the video is still copied).
 *  - PCM: nothing passes through; this device decodes and sends PCM (stereo over plain ARC, more over HDMI/eARC).
 */
enum class SoundOutput(val pref: String) {
    BEST("best"), DOLBY_DIGITAL("dd"), PCM("pcm");

    companion object {
        fun fromPref(v: String?): SoundOutput = entries.firstOrNull { it.pref == v } ?: BEST
    }
}

/** Display.HdrCapabilities / Display.Mode.getSupportedHdrTypes. */
enum class HdrType { DOLBY_VISION, HDR10, HLG, HDR10_PLUS }

/**
 * One MediaCodec video decoder as the app sees it, reduced to what matters.
 * @param profiles normalised names: avc → "high"; hevc → "main", "main10"; vp9 → "p0", "p2";
 *                 av1 → "main8", "main10"; dolby-vision → "p5", "p8", "p7" (dvheStn, dvheSt, dvheDtb)
 * @param maxLevel codec level as a number: H.264 5.1 → 5.1, HEVC 5.1 → 5.1, 6.1 → 6.1
 */
data class VideoDecoder(
    val mime: String,
    val hardware: Boolean,
    val maxWidth: Int,
    val maxHeight: Int,
    val profiles: Set<String> = emptySet(),
    val maxLevel: Double? = null,
)

/** Everything the Android side measured; the mapping below is pure. */
data class DeviceReport(
    val manufacturer: String,
    val model: String,
    val sdkInt: Int,
    val fireTv: Boolean,
    val appVersion: String = "dev",
    /** largest physical display mode (Display.getSupportedModes) */
    val displayMaxWidth: Int,
    val displayMaxHeight: Int,
    val hdrTypes: Set<HdrType>,
    val videoDecoders: List<VideoDecoder>,
    val passthrough: Set<Passthrough>,
    /** AudioCapabilities.maxChannelCount (HDMI sink / speakers) */
    val maxChannels: Int,
    /** audio mimes the platform can DECODE to PCM (MediaCodecList), e.g. "audio/ac3", "audio/eac3", "audio/flac" */
    val audioDecoders: Set<String>,
    val ethernet: Boolean = false,
    val tunneling: Boolean = false,
    val frameRateMatching: String = "off",
    /** the Soundbar audio choice (or the automatic fallback); filters [passthrough] and [audioDecoders] in the mapper */
    val soundOutput: SoundOutput = SoundOutput.BEST,
    /** raw measurements for diagnostics (see [NativeInfo.detail]); empty = not sent */
    val detail: Map<String, Any?> = emptyMap(),
)

object CapabilityMapper {
    const val MIME_AVC = "video/avc"
    const val MIME_HEVC = "video/hevc"
    const val MIME_VP9 = "video/x-vnd.on2.vp9"
    const val MIME_AV1 = "video/av01"
    const val MIME_DV = "video/dolby-vision"

    /** everything Media3's extractors read (Matroska, MP4/MOV, MPEG-TS, WebM) */
    val CONTAINERS = listOf("mkv", "mp4", "m4v", "ts", "mov", "webm")

    /** Zidoo model names: Z9X 8K, Z9X Pro, Z10 Pro, Z2000 Pro, UHD3000/5000/8000 (lower-cased). */
    private val ZIDOO_MODEL = Regex("^(z\\d+x?|uhd\\d{4})( |$)")

    fun isZidoo(manufacturer: String, model: String): Boolean {
        val m = model.lowercase()
        return manufacturer.lowercase().contains("zidoo") || m.startsWith("zidoo") || ZIDOO_MODEL.containsMatchIn(m)
    }

    /** Device class name used in docs, logs and the `native` block (not the profile class). */
    fun deviceClass(r: DeviceReport): String {
        val m = r.model.lowercase()
        val mf = r.manufacturer.lowercase()
        return when {
            mf.contains("nvidia") || m.startsWith("shield") -> "shield"
            // Zidoo players (Z9X 8K: Amlogic S928X, Android 11): named for diagnostics; every decision still comes from what was measured.
            // The Z9X 8K reports manufacturer/brand "Droidlogic" (Amlogic's reference name), so the model name is what identifies it.
            isZidoo(r.manufacturer, r.model) -> "zidoo"
            // Cube: AFTA (1st gen), AFTR (2nd), AFTGAZL (3rd); sticks are AFTMM, AFTKA, AFTKM, AFTKRT, ...
            r.fireTv && (m == "afta" || m.startsWith("aftr") || m.startsWith("aftga")) -> "firetv-cube"
            r.fireTv -> "firetv-stick"
            mf.contains("google") || m.contains("chromecast") -> "google-tv"
            else -> "android-tv"
        }
    }

    /** audio decoders that would let the server send DD+ / AC-4 / DTS in Dolby Digital mode (decoded locally they'd still be fine,
     *  but the player passes a format through whenever the sink takes it, so they must not reach the player at all) */
    private val NOT_DD = setOf("audio/eac3", "audio/eac3-joc", "audio/ac4", "audio/vnd.dts", "audio/vnd.dts.hd", "audio/true-hd")

    /** passthrough formats and decoders as the chosen [SoundOutput] allows them */
    fun soundFilter(r: DeviceReport): Pair<Set<Passthrough>, Set<String>> = when (r.soundOutput) {
        SoundOutput.BEST -> r.passthrough to r.audioDecoders
        SoundOutput.DOLBY_DIGITAL -> r.passthrough.filter { it == Passthrough.AC3 }.toSet() to (r.audioDecoders - NOT_DD)
        SoundOutput.PCM -> emptySet<Passthrough>() to r.audioDecoders
    }

    private fun hw(r: DeviceReport, mime: String): List<VideoDecoder> = r.videoDecoders.filter { it.mime == mime && it.hardware }

    fun map(r: DeviceReport): MediaCaps {
        val avc = r.videoDecoders.filter { it.mime == MIME_AVC }
        val hevc = hw(r, MIME_HEVC)
        val vp9 = hw(r, MIME_VP9)
        // software AV1 (libgav1 / dav1d in the platform) can't keep up with 4K on a TV SoC: hardware only
        val av1 = hw(r, MIME_AV1)
        val dv = hw(r, MIME_DV)

        val hevcMain10 = hevc.any { "main10" in it.profiles }
        val h264Level = avc.mapNotNull { it.maxLevel }.maxOrNull()?.let { (it * 10).roundToInt() }?.coerceIn(30, 62) ?: 41
        // Jellyfin's HEVC level number is level × 30 (L5.1 = 153, L6.1 = 183)
        val hevcLevel = hevc.mapNotNull { it.maxLevel }.maxOrNull()?.let { (it * 30).roundToInt() }?.coerceIn(90, 186) ?: if (hevc.isEmpty()) 120 else 153

        // Width: what the best decoder decodes, not what the panel shows. Downscaling 4K → 1080p on the device is better
        // than a full video transcode on the NAS. 8K only when both the decoder and a connected 8K display support it.
        val bestDecoderWidth = (hevc + avc + av1 + vp9).maxOfOrNull { it.maxWidth } ?: 1920
        val maxWidth = when {
            bestDecoderWidth >= MediaCaps.WIDTH_8K && r.displayMaxWidth >= MediaCaps.WIDTH_8K -> MediaCaps.WIDTH_8K
            bestDecoderWidth >= MediaCaps.WIDTH_4K -> MediaCaps.WIDTH_4K
            else -> 1920
        }

        // HDR only when the connected display shows it (Display.HdrCapabilities); otherwise the NAS tone-maps to SDR,
        // which looks right, instead of the device sending PQ to an SDR TV
        val tenBit = hevcMain10 || vp9.any { "p2" in it.profiles } || av1.any { "main10" in it.profiles }
        val hdr10 = HdrType.HDR10 in r.hdrTypes && tenBit
        val hdr10plus = hdr10 && HdrType.HDR10_PLUS in r.hdrTypes
        val hlg = HdrType.HLG in r.hdrTypes && tenBit
        // Dolby Vision needs a DV decoder (the Fire TV Stick 4K, Cube and Shield have one) AND a DV display.
        // Profile 5 (no base layer) only when the decoder lists dvheStn; else only 8.x with a compatible base layer.
        val dvOk = HdrType.DOLBY_VISION in r.hdrTypes && dv.isNotEmpty()
        val dvP5 = dv.any { "p5" in it.profiles }

        val (pt, dec) = soundFilter(r)
        val ac3 = Passthrough.AC3 in pt || "audio/ac3" in dec
        val eac3 = Passthrough.EAC3 in pt || Passthrough.EAC3_JOC in pt || "audio/eac3" in dec
        val dts = Passthrough.DTS in pt || Passthrough.DTS_HD in pt || "audio/vnd.dts" in dec
        val dtsHd = Passthrough.DTS_HD in pt || Passthrough.DTS_UHD in pt
        val truehd = Passthrough.TRUEHD in pt
        val passthrough = pt.any { it == Passthrough.AC3 || it == Passthrough.EAC3 || it == Passthrough.EAC3_JOC || it == Passthrough.DTS || it == Passthrough.DTS_HD || it == Passthrough.TRUEHD }

        val cls = deviceClass(r)
        return MediaCaps(
            cls = "generic",
            video = VideoCaps(
                h264 = true, // every Android TV device decodes H.264 (CDD requirement)
                hevc = hevc.isNotEmpty(),
                hevcMain10 = hevcMain10,
                av1 = av1.isNotEmpty(),
                vp9 = vp9.isNotEmpty(),
                maxWidth = maxWidth,
                h264Level = h264Level,
                hevcLevel = hevcLevel,
            ),
            hdr = HdrCaps(hdr10 = hdr10, hdr10plus = hdr10plus, hlg = hlg, dv = dvOk, dvRequiresFallback = dvOk && !dvP5),
            audio = AudioCaps(
                aac = true,
                // the platform ships Opus (API 21+) and FLAC (API 27+, Media3 also extracts it) decoders
                opus = "audio/opus" in dec || r.sdkInt >= 21,
                flac = "audio/flac" in dec || r.sdkInt >= 27,
                ac3 = ac3,
                eac3 = eac3,
                // DD+ Atmos is only Atmos when the JOC stream reaches the soundbar untouched; decoding gives the 5.1 bed
                eac3Atmos = Passthrough.EAC3_JOC in pt,
                truehd = truehd,
                dts = dts,
                maxChannels = r.maxChannels.coerceIn(2, if (r.soundOutput == SoundOutput.DOLBY_DIGITAL) 6 else 8),
                ac4 = Passthrough.AC4 in pt || "audio/ac4" in dec,
                lpcm = true,
                dtsHd = dtsHd,
            ),
            passthrough = passthrough,
            losslessBitstream = truehd || dtsHd,
            nativeHls = true,
            containers = CONTAINERS,
            // Fire TV's Ethernet (Cube 3rd gen port, Amazon Ethernet Adapter for the sticks) is 10/100: ~94 Mbps goodput
            networkCapMbps = if (r.fireTv && r.ethernet) 94 else null,
            native = NativeInfo(
                platform = "android-tv", appVersion = r.appVersion, manufacturer = r.manufacturer, model = r.model, sdkInt = r.sdkInt,
                fireTv = r.fireTv, deviceClass = cls, tunneling = r.tunneling, frameRateMatching = r.frameRateMatching,
                soundOutput = r.soundOutput.pref, detail = r.detail.ifEmpty { null },
            ),
        )
    }
}
