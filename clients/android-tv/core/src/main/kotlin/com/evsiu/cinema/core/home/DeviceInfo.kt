package com.evsiu.cinema.core.home

import com.evsiu.cinema.core.AppUpdate
import com.evsiu.cinema.core.DeviceReport
import com.evsiu.cinema.core.HdrType
import com.evsiu.cinema.core.Passthrough

/**
 * The home screen's Device info page: what this box and the TV / soundbar behind it really support, measured (DeviceProbe), in plain
 * words. Read-only; it is the same report the server logs as [device-caps].
 */
object DeviceInfo {
    fun lines(r: DeviceReport): List<Pair<String, String>> {
        val d = r.detail
        fun s(k: String) = d[k]?.toString()?.takeIf { it.isNotBlank() && it != "null" }
        val out = ArrayList<Pair<String, String>>()
        out += "Box" to listOfNotNull("${r.manufacturer} ${r.model}".trim(), s("firmware"), "Android API ${r.sdkInt}").joinToString(" · ")
        out += "App" to listOfNotNull(AppUpdate.shownVersion(r.appVersion).ifEmpty { r.appVersion }, s("engine"), s("abis")?.let { "engines $it" }).joinToString(" · ")
        s("webView")?.let { out += "Web view" to it }
        val hdr = r.hdrTypes.map { hdrName(it) }.sorted()
        out += "Picture" to listOfNotNull(s("currentMode")?.let { "now $it" }, "best ${r.displayMaxWidth}×${r.displayMaxHeight}", if (hdr.isEmpty()) "SDR only" else hdr.joinToString(", ")).joinToString(" · ")
        s("hdrSink")?.let { out += "TV reports" to it }
        out += "Sound to the soundbar" to (if (r.passthrough.isEmpty()) "decoded here (PCM)" else r.passthrough.map { ptName(it) }.sorted().joinToString(", ")) + " · up to ${r.maxChannels} channels"
        out += "Frame rate" to when (r.frameRateMatching) { "off" -> "not matched"; else -> "matched to each film" }
        out += "Network" to if (r.ethernet) "Ethernet" else "Wi-Fi"
        s("adbLocal")?.let { out += "Debugging (port 5555)" to it }
        return out
    }

    fun hdrName(t: HdrType): String = when (t) {
        HdrType.DOLBY_VISION -> "Dolby Vision"
        HdrType.HDR10 -> "HDR10"
        HdrType.HDR10_PLUS -> "HDR10+"
        HdrType.HLG -> "HLG"
    }

    fun ptName(p: Passthrough): String = when (p) {
        Passthrough.AC3 -> "Dolby Digital"
        Passthrough.EAC3 -> "Dolby Digital Plus"
        Passthrough.EAC3_JOC -> "Dolby Atmos (DD+)"
        Passthrough.AC4 -> "Dolby AC-4"
        Passthrough.TRUEHD -> "Dolby TrueHD / Atmos"
        Passthrough.DTS -> "DTS"
        Passthrough.DTS_HD -> "DTS-HD MA / DTS:X"
        Passthrough.DTS_UHD -> "DTS:X Pro"
    }
}
