package com.evsiu.cinema.core

/**
 * Which bitstreams this box can really send to the TV / soundbar, from every source Android has, not Media3's alone.
 *
 * Why: on Android 10-12 TV boxes Media3's AudioCapabilities asks AudioTrack.isDirectPlaybackSupported once per format
 * at 48 kHz STEREO. Lossless formats (TrueHD, DTS-HD MA) never travel as stereo, so a box whose HDMI path takes them
 * at 5.1 / 7.1 (the Zidoo Z9X 8K: its HDMI audio caps list MAT and DTS-HD, decode set to RAW) was reported as unable,
 * and the server converted TrueHD Atmos to Dolby Digital Plus: a quality loss nobody asked for.
 *
 * Rule (strict, so nothing is ever claimed on a guess):
 *  - everything Media3 already reports stays;
 *  - a format is ADDED only when the AudioTrack opens it at a real film layout (48 kHz, at least 5.1: [direct]) AND the
 *    HDMI sink lists it ([hdmi]: AudioDeviceInfo.getEncodings / the HDMI plug broadcast, i.e. the soundbar's EDID);
 *  - a format whose AudioTrack failed to open on this box before ([refused], remembered by the player) is never claimed
 *    again, Media3's own or added. The server then converts it, as before;
 *  - a sink that lists plain Dolby Digital and nothing else ([bare]) is believed over the box's own claims. The Zidoo started
 *    while its soundbar was on another input (22 Dec 2026): it had only that stand-in list, still opened every format, and
 *    the film's lossless track played in silence. The server converts to Dolby Digital until the full list is back.
 */
data class PassthroughEvidence(
    /** Media3 AudioCapabilities.supportsEncoding */
    val media3: Set<Passthrough>,
    val media3MaxChannels: Int,
    /** AudioTrack.isDirectPlaybackSupported at 48 kHz: the most channels that opened per format (absent = none) */
    val direct: Map<Passthrough, Int>,
    /** what the HDMI sink (TV / soundbar / AVR) says it accepts */
    val hdmi: Set<Passthrough>,
    /** formats whose AudioTrack failed to open on this box */
    val refused: Set<Passthrough> = emptySet(),
)

data class PassthroughResult(val formats: Set<Passthrough>, val maxChannels: Int, val added: Set<Passthrough>, val bare: Boolean = false)

object PassthroughResolver {
    /** the fewest channels a film track of this format has: what the direct check must open */
    private const val FILM_CHANNELS = 6

    fun resolve(e: PassthroughEvidence): PassthroughResult {
        val added = e.direct
            .filter { (f, ch) -> ch >= FILM_CHANNELS && f in e.hdmi && f !in e.media3 }
            .keys - e.refused
        val bare = bare(e.hdmi) && e.media3.any { it !in e.hdmi }
        val formats = (if (bare) e.media3 intersect e.hdmi else e.media3 + added) - e.refused
        val maxCh = maxOf(e.media3MaxChannels, added.maxOfOrNull { e.direct[it] ?: 0 } ?: 0)
        return PassthroughResult(formats, maxCh, added, bare)
    }

    /** an HDMI list with Dolby Digital alone (an empty list = this Android says nothing about its sink: never a reason to doubt it) */
    fun bare(hdmi: Set<Passthrough>): Boolean = hdmi == setOf(Passthrough.AC3)

    /** prefs storage of [PassthroughEvidence.refused]: "TRUEHD,DTS_HD" */
    fun parseRefused(s: String?): Set<Passthrough> =
        s.orEmpty().split(',').mapNotNull { n -> Passthrough.entries.firstOrNull { it.name == n.trim() } }.toSet()

    fun formatRefused(set: Set<Passthrough>): String = set.map { it.name }.sorted().joinToString(",")
}
