package com.evsiu.cinema.core

import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToLong

/**
 * What one HLS segment's tags say about an ad break (port of web/src/player/ads.ts `cueFromTags`): `out` = a break starts (`outSec` = its
 * announced length), `inn` = it ends, `cont` = still inside one, `ad` = the relay tagged this segment as a stitched-in ad
 * (`#EXT-X-EVSIU-AD[:OFFSET=<s>][,END=<s>]`). `startOffsetSec` / `endOffsetSec` are the splice-accurate positions inside the segment.
 */
data class AdCue(
    val out: Boolean = false,
    val outSec: Double? = null,
    val inn: Boolean = false,
    val cont: Boolean = false,
    val ad: Boolean = false,
    val startOffsetSec: Double? = null,
    val endOffsetSec: Double? = null,
    /** CUE-OUT-CONT (`ElapsedTime=40.04,Duration=120` or `40.04/120`): how far into the break this segment lies, and the break's announced length */
    val elapsedSec: Double? = null,
    val totalSec: Double? = null,
) {
    val inAd: Boolean get() = out || cont || ad
}

/**
 * One ad break inside the media playlist the player has loaded, in window milliseconds (0 = the start of the first segment, which is where
 * Media3's live window starts). `endMs` is the end the tags give, or the safety bound when none came yet. `frag` = the break is made of
 * tagged segments (ends at the first untagged one); false = CUE-OUT ... CUE-IN. `hardEndMs` = announced length (default 300 s) + 4 s.
 */
data class AdSpan(val startMs: Long, val endMs: Long, val hardEndMs: Long, val announcedEndMs: Long?, val frag: Boolean)

/**
 * A tag-mode break (CUE-OUT ... CUE-IN, no tag on the segments between) in progress, for when its CUE-OUT slid out of the window. Only used
 * when [startMs] lies BEFORE the playlist's first segment (or is unknown): a CUE-OUT still in the window is read again, with its length
 * (web shared/ad-spans.ts AdCarry; carrying it over that lost the announced length and with it the "Back to live in" time).
 */
data class AdCarry(val hardEndMs: Long, val startMs: Long? = null, val announcedEndMs: Long? = null)

object AdCues {
    private const val DEFAULT_SEC = 300.0
    private const val SLACK_SEC = 4.0
    private const val MAX_LEAD_SEC = 30.0

    private fun floatOf(re: Regex, v: String): Double? {
        val s = re.find(v)?.groupValues?.get(1) ?: return null
        val d = s.toDoubleOrNull() ?: return null
        return if (d.isNaN() || d.isInfinite()) null else d
    }

    /** JS `Number.parseFloat`: the leading number of the text, tolerating what follows it */
    private fun leadingFloat(s: String): Double? = floatOf(Regex("^\\s*([0-9]*\\.?[0-9]+)"), s)

    private val DURATION = Regex("DURATION=([\\d.]+)", RegexOption.IGNORE_CASE)
    private val ELAPSED = Regex("ElapsedTime=([\\d.]+)", RegexOption.IGNORE_CASE)
    private val CONT_DURATION = Regex("Duration=([\\d.]+)", RegexOption.IGNORE_CASE)
    private val CONT_SLASH = Regex("^\\s*([\\d.]+)\\s*/\\s*([\\d.]+)")
    private val OFFSET = Regex("OFFSET=([\\d.]+)", RegexOption.IGNORE_CASE)
    private val END = Regex("END=([\\d.]+)", RegexOption.IGNORE_CASE)
    private val START_DATE = Regex("START-DATE=\"([^\"]+)\"", RegexOption.IGNORE_CASE)

    private fun nameOf(line: String): String = line.removePrefix("#").substringBefore(':').trim().uppercase()
    private fun valueOf(line: String): String = if (line.contains(':')) line.substringAfter(':') else ""

    /** the cue in one segment's tag lines (lines keep their leading `#`) */
    fun fromTags(tags: List<String>): AdCue {
        var out = false
        var outSec: Double? = null
        var inn = false
        var cont = false
        var ad = false
        var startOffset: Double? = null
        var endOffset: Double? = null
        var elapsed: Double? = null
        var total: Double? = null
        for (line in tags) {
            val name = nameOf(line)
            val value = valueOf(line)
            when (name) {
                "EXT-X-CUE-OUT" -> {
                    out = true
                    val d = floatOf(DURATION, value) ?: leadingFloat(value)
                    outSec = if (d != null && d > 0) d else null
                }
                "EXT-X-CUE-OUT-CONT" -> {
                    cont = true
                    // a player that joins (or a playlist that slides) mid-break still learns how much of it is left
                    val slash = CONT_SLASH.find(value)
                    val el = floatOf(ELAPSED, value) ?: slash?.groupValues?.get(1)?.toDoubleOrNull()
                    val du = floatOf(CONT_DURATION, value) ?: slash?.groupValues?.get(2)?.toDoubleOrNull()
                    if (el != null && du != null && du > 0) {
                        elapsed = el
                        total = du
                    }
                }
                "EXT-X-EVSIU-AD" -> {
                    ad = true
                    val o = floatOf(OFFSET, value)
                    val e = floatOf(END, value)
                    if (o != null && o > 0) startOffset = o
                    if (e != null && e > 0) endOffset = e
                }
                "EXT-X-CUE-IN" -> inn = true
                "EXT-X-DATERANGE" -> {
                    if (value.contains("SCTE35-OUT=", ignoreCase = true)) {
                        out = true
                        val d = floatOf(Regex("(?:PLANNED-)?DURATION=([\\d.]+)", RegexOption.IGNORE_CASE), value)
                        outSec = if (d != null && d > 0) d else null
                        // START-DATE against the segment's PROGRAM-DATE-TIME: the splice may lie inside the segment the tag is attached to
                        val sd = isoMs(START_DATE.find(value)?.groupValues?.get(1))
                        val pdt = pdtOf(tags)
                        if (sd != null && pdt != null) {
                            val off = (sd - pdt) / 1000.0
                            if (off > 0.05 && off < 60) startOffset = off
                        }
                    } else if (value.contains("SCTE35-IN=", ignoreCase = true)) inn = true
                }
            }
        }
        return AdCue(out, outSec, inn, cont, ad, startOffset, endOffset, elapsed, total)
    }

    private fun pdtOf(tags: List<String>): Long? {
        for (line in tags) if (nameOf(line) == "EXT-X-PROGRAM-DATE-TIME") return isoMs(valueOf(line).trim())
        return null
    }

    private val ISO = Regex("^(\\d{4})-(\\d{2})-(\\d{2})T(\\d{2}):(\\d{2}):(\\d{2})(\\.\\d+)?(Z|[+-]\\d{2}:?\\d{2})?$")

    /** an ISO-8601 date-time as epoch milliseconds (no java.time: API 25 has none); null when it is not one */
    fun isoMs(text: String?): Long? {
        val m = ISO.find(text?.trim() ?: return null) ?: return null
        val g = m.groupValues
        val y = g[1].toInt()
        val mo = g[2].toInt()
        val d = g[3].toInt()
        // days since 1970-01-01 (civil-from-days, Howard Hinnant)
        val yy = if (mo <= 2) y - 1 else y
        val era = (if (yy >= 0) yy else yy - 399) / 400
        val yoe = yy - era * 400
        val doy = (153 * (mo + (if (mo > 2) -3 else 9)) + 2) / 5 + d - 1
        val doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
        val days = era.toLong() * 146097L + doe - 719468L
        val frac = if (g[7].isEmpty()) 0L else ("0" + g[7]).toDouble().times(1000.0).roundToLong()
        var ms = ((days * 24 + g[4].toInt()) * 60 + g[5].toInt()) * 60_000L + g[6].toInt() * 1000L + frac
        val z = g[8]
        if (z.isNotEmpty() && z != "Z") {
            val sign = if (z[0] == '-') -1 else 1
            val digits = z.substring(1).replace(":", "")
            ms -= sign * (digits.substring(0, 2).toLong() * 60 + digits.substring(2, 4).toLong()) * 60_000L
        }
        return ms
    }

    private class Seg(val startMs: Long, val cue: AdCue)

    /** the playlist's segments (start in ms from the first one) with the cue each carries; `tags` is every `#EXT...` line in order (Media3: `HlsPlaylist.tags`) */
    private fun segments(tags: List<String>): List<Seg> {
        val out = ArrayList<Seg>()
        var pending = ArrayList<String>()
        var t = 0.0
        for (line in tags) {
            if (line.startsWith("#EXTINF")) {
                out.add(Seg(t.roundToLong(), fromTags(pending)))
                t += (leadingFloat(valueOf(line)) ?: 0.0) * 1000.0
                pending = ArrayList()
            } else {
                pending.add(line)
            }
        }
        return out
    }

    /**
     * Every ad break in a media playlist, in window milliseconds. Mirrors Player.tsx `onCue`: a break starts at the first segment that is a
     * CUE-OUT / CUE-OUT-CONT / relay-tagged ad (the cover waits `OFFSET` into it when the splice lies inside the segment); with tagged
     * segments it ends at the first one that is not (or at `END`), with a bare CUE-OUT at the CUE-IN; either way no later than the announced
     * length (300 s when none) + 4 s. [carry] = a bare-CUE-OUT break that began before this playlist's first segment (it slid out of the window).
     */
    fun spans(tags: List<String>, carry: AdCarry? = null): List<AdSpan> {
        val segs = segments(tags)
        val out = ArrayList<AdSpan>()
        var open = false
        var frag = false
        var start = 0L
        var hardEnd = 0L
        var announcedEnd: Long? = null
        var announcedKnown = false
        if (carry != null && segs.isNotEmpty() && (carry.startMs == null || carry.startMs < segs[0].startMs - 500)) {
            open = true
            start = segs[0].startMs
            hardEnd = carry.hardEndMs
            if (carry.announcedEndMs != null) {
                announcedEnd = carry.announcedEndMs
                announcedKnown = true
            }
        }
        fun close(at: Long) {
            out.add(AdSpan(start, max(start, min(at, hardEnd)), hardEnd, announcedEnd, frag))
            open = false
            announcedEnd = null
            announcedKnown = false
        }
        // a CUE-OUT-CONT says how long is left from THIS segment's start: that is the freshest end there is
        fun remainder(segStart: Long, c: AdCue) {
            val el = c.elapsedSec ?: return
            val total = c.totalSec ?: return
            if (announcedKnown) return
            val end = segStart + (max(0.0, total - el) * 1000.0).roundToLong()
            announcedEnd = end
            hardEnd = end + (SLACK_SEC * 1000.0).roundToLong()
        }
        for (s in segs) {
            val c = s.cue
            if (open && s.startMs >= hardEnd) close(hardEnd)
            if (!open) {
                if (!c.inAd) continue
                open = true
                frag = c.ad || c.cont
                val lead = (min(c.startOffsetSec ?: 0.0, MAX_LEAD_SEC) * 1000.0).roundToLong()
                start = s.startMs + lead
                val announced = c.outSec
                hardEnd = start + (((announced ?: DEFAULT_SEC) + SLACK_SEC) * 1000.0).roundToLong()
                announcedEnd = if (announced != null) start + (announced * 1000.0).roundToLong() else null
                announcedKnown = announced != null
                if (announced == null) remainder(s.startMs, c)
                val e = c.endOffsetSec
                if (e != null) close(s.startMs + (e * 1000.0).roundToLong())
                continue
            }
            if (c.ad || c.cont) frag = true
            if (c.cont) remainder(s.startMs, c)
            val e = c.endOffsetSec
            if (e != null && c.inAd) {
                close(s.startMs + (e * 1000.0).roundToLong())
                continue
            }
            if (c.inn || (frag && !c.inAd)) {
                close(s.startMs)
                // (a CUE-IN segment that is itself an ad again starts the next break on the next pass)
                if (c.inAd) {
                    open = true
                    frag = c.ad || c.cont
                    start = s.startMs
                    hardEnd = start + ((DEFAULT_SEC + SLACK_SEC) * 1000.0).roundToLong()
                    announcedEnd = null
                    announcedKnown = false
                }
            }
        }
        if (open) close(hardEnd)
        return out
    }

    /** the break the playhead (window milliseconds) is inside, if any */
    fun at(spans: List<AdSpan>, positionMs: Long): AdSpan? = spans.firstOrNull { positionMs >= it.startMs && positionMs < it.endMs }
}
