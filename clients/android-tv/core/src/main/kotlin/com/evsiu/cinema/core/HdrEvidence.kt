package com.evsiu.cinema.core

/**
 * What the TV at the end of the HDMI cable really shows, from the box's own HDMI driver, next to what Android reports.
 *
 * Why: the Zidoo Z9X 8K (Amlogic, Android 11) tells Android "Dolby Vision" even when the TV can't show it (the Samsung S95C
 * has no Dolby Vision): its Dolby Vision engine (VS10) converts on the box. Media3 then decodes DV P8.1 on the Dolby Vision
 * decoder and the box converts it, and the TV got no HDR badge (19 Dec 2026, Spider-Man BND). Decoding the same file's
 * HEVC base layer instead keeps the HDR10 picture AND its HDR10+ scene metadata, which the S95C does show: the best
 * picture that TV can get.
 *
 * Amlogic's HDMI driver lists the TV's real abilities (from its EDID) in /sys/class/amhdmitx/amhdmitx0/dv_cap and
 * hdr_cap. Those files are only evidence when they can be read; null = unknown, and then Android's list stands.
 */
data class SinkHdr(val dv: Boolean?, val hdr10: Boolean?, val hdr10plus: Boolean?, val hlg: Boolean?) {
    companion object {
        val UNKNOWN = SinkHdr(null, null, null, null)

        /**
         * dv_cap: "The Rx don't support DolbyVision" when the TV has none; else a "DolbyVision RX support list" with modes.
         * hdr_cap: lines such as "HDR10Plus Supported: 1", "SMPTE ST 2084: 1", "Hybrid Log-Gamma: 1".
         */
        fun parse(dvCap: String?, hdrCap: String?): SinkHdr {
            val dv = dvCap?.trim()?.takeIf { it.isNotEmpty() }?.let { s ->
                val l = s.lowercase()
                when {
                    l.contains("don't support") || l.contains("not support") || l.contains("no dolby") -> false
                    l.contains("dolbyvision") || l.contains("dolby vision") -> true
                    else -> null
                }
            }
            fun flag(name: String): Boolean? {
                val m = Regex("${Regex.escape(name)}\\s*:\\s*(\\d)", RegexOption.IGNORE_CASE).find(hdrCap ?: return null) ?: return null
                return m.groupValues[1] != "0"
            }
            return SinkHdr(dv = dv, hdr10 = flag("SMPTE ST 2084"), hdr10plus = flag("HDR10Plus Supported"), hlg = flag("Hybrid Log-Gamma"))
        }
    }
}

object HdrResolver {
    /**
     * Android's list, corrected by the HDMI driver where it knows better. Only a definite "no" removes a type, and HDR10+
     * is added only where the TV lists it AND Android already shows HDR10 (the decoder side then carries the metadata).
     */
    fun resolve(android: Set<HdrType>, sink: SinkHdr): Set<HdrType> {
        val out = android.toMutableSet()
        if (sink.dv == false) out -= HdrType.DOLBY_VISION
        if (sink.hdr10 == false) { out -= HdrType.HDR10; out -= HdrType.HDR10_PLUS }
        if (sink.hlg == false) out -= HdrType.HLG
        if (sink.hdr10plus == false) out -= HdrType.HDR10_PLUS
        if (sink.hdr10plus == true && HdrType.HDR10 in out) out += HdrType.HDR10_PLUS
        return out
    }
}
