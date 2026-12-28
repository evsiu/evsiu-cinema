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
 *    the film's lossless track played in silence. The server converts to Dolby Digital until the full list is back;
 *  - AC-4 and DTS:X's own stream (DTS_UHD) are only believed when a sink that lists its formats lists them: the Zidoo claims
 *    AC-4, the Vizio soundbar behind it doesn't, and such a track would play in silence (28 Dec 2026). Not for TrueHD: the
 *    Zidoo's list leaves it out on some starts although the soundbar plays it.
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

data class PassthroughResult(val formats: Set<Passthrough>, val maxChannels: Int, val added: Set<Passthrough>, val bare: Boolean = false, /** claimed by the box, not by the soundbar */ val unheard: Set<Passthrough> = emptySet()) {
    /** the decoders to tell the server about: the player sends a format on whenever the box claims it, decoder or not */
    fun decoders(all: Set<String>): Set<String> = if (Passthrough.AC4 in unheard) all - "audio/ac4" else all
}

object PassthroughResolver {
    /** the fewest channels a film track of this format has: what the direct check must open */
    private const val FILM_CHANNELS = 6

    private val SINK_MUST_LIST = setOf(Passthrough.AC4, Passthrough.DTS_UHD)

    fun resolve(e: PassthroughEvidence): PassthroughResult {
        val added = e.direct
            .filter { (f, ch) -> ch >= FILM_CHANNELS && f in e.hdmi && f !in e.media3 }
            .keys - e.refused
        val bare = bare(e.hdmi) && e.media3.any { it !in e.hdmi }
        val unheard = if (e.hdmi.isEmpty()) emptySet() else (e.media3 intersect SINK_MUST_LIST) - e.hdmi
        val formats = (if (bare) e.media3 intersect e.hdmi else e.media3 + added) - e.refused - unheard
        val maxCh = maxOf(e.media3MaxChannels, added.maxOfOrNull { e.direct[it] ?: 0 } ?: 0)
        return PassthroughResult(formats, maxCh, added, bare, unheard)
    }

    /** the fixed list the player's sound output gets for [out], or null when it follows Media3's live one */
    fun fixedList(e: PassthroughEvidence, out: SoundOutput): Set<Passthrough>? = when (out) {
        SoundOutput.BEST -> resolve(e).let { if (it.added.isEmpty() && !it.bare) null else it.formats }
        SoundOutput.DOLBY_DIGITAL -> e.media3 intersect setOf(Passthrough.AC3)
        SoundOutput.PCM -> emptySet()
    }

    /** what a track of [format] goes out as when the output takes [sink]: itself, the part of it an older receiver knows, or null (decoded here) */
    fun reaches(format: Passthrough, sink: Set<Passthrough>): Passthrough? = when {
        format in sink -> format
        format == Passthrough.EAC3_JOC && Passthrough.EAC3 in sink -> Passthrough.EAC3
        format == Passthrough.DTS_HD && Passthrough.DTS in sink -> Passthrough.DTS
        else -> null
    }

    /** an HDMI list with Dolby Digital alone (an empty list = this Android says nothing about its sink: never a reason to doubt it) */
    fun bare(hdmi: Set<Passthrough>): Boolean = hdmi == setOf(Passthrough.AC3)

    /** prefs storage of [PassthroughEvidence.refused]: "TRUEHD,DTS_HD" */
    fun parseRefused(s: String?): Set<Passthrough> =
        s.orEmpty().split(',').mapNotNull { n -> Passthrough.entries.firstOrNull { it.name == n.trim() } }.toSet()

    fun formatRefused(set: Set<Passthrough>): String = set.map { it.name }.sorted().joinToString(",")
}
