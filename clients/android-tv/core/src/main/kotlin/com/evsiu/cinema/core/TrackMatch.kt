package com.evsiu.cinema.core

/** a track group of the playing file as the player reports it: its id (the file's own track number), language and codec (mime) */
data class FileTrack(val id: String?, val language: String?, val mime: String?)

/**
 * Which track of the playing file is the server's track N. The server counts the file's streams (with separate subtitle files
 * counted first), the player knows them by the file's own track numbers, so the two differ by a constant. It is found by
 * lining the lists up on language and codec. Positions alone are not enough: the server's list can leave a track out, come in
 * another order, or hold a track the player skipped, and then the n-th entry is another language.
 */
object TrackMatch {
    /** the number at the end of a player track id ("3", "1:3" when subtitle files are merged in); null for a side-loaded "ext-3" */
    fun number(id: String?): Int? = id?.takeIf { !it.contains("ext-") }?.substringAfterLast(':')?.toIntOrNull()

    /** the codec family of a server codec name or a player mime; null when unknown */
    fun family(codec: String?): String? {
        val c = codec?.lowercase()?.takeIf { it.isNotEmpty() } ?: return null
        return when {
            c.contains("truehd") || c.contains("true-hd") -> "truehd"
            c.contains("eac3") -> "eac3"
            c.contains("ac3") -> "ac3"
            c.contains("dts") || c == "dca" -> "dts"
            c.contains("aac") || c.contains("mp4a") -> "aac"
            c.contains("flac") -> "flac"
            c.contains("opus") -> "opus"
            c.contains("vorbis") -> "vorbis"
            c.contains("pgs") -> "pgs"
            c.contains("subrip") || c == "srt" -> "srt"
            c.contains("ssa") || c == "ass" -> "ass"
            c.contains("dvbsub") || c.contains("dvb_sub") -> "dvb"
            c.contains("vobsub") || c.contains("dvd_sub") -> "vobsub"
            else -> null
        }
    }

    /** null = can't tell (a language or codec one side does not name), else whether they agree */
    private fun agree(t: TrackSpec, f: FileTrack): Boolean? {
        val la = SubtitlePick.norm(t.language)
        val lb = SubtitlePick.norm(f.language)
        val ca = family(t.codec)
        val cb = family(f.mime)
        if (la != null && lb != null && la != lb) return false
        if (ca != null && cb != null && ca != cb) return false
        return if ((la != null && lb != null) || (ca != null && cb != null)) true else null
    }

    /** the position in [file] of the server's track [index], or -1 when it is not in the file (or can't be told) */
    fun find(tracks: List<TrackSpec>, index: Int, file: List<FileTrack>): Int {
        val want = tracks.firstOrNull { it.index == index } ?: return -1
        val numbers = file.map { number(it.id) }
        val at = numbers.withIndex().filter { it.value != null }.associate { it.value!! to it.index }
        // each way of lining the two lists up, judged by how many tracks then agree and how many don't
        val shifts = tracks.flatMap { t -> at.keys.map { it - t.index } }.toSet()
        var best: Int? = null
        var bestScore = 0
        var tie = false
        for (s in shifts.sorted()) {
            var score = 0
            for (t in tracks) when (at[t.index + s]?.let { agree(t, file[it]) }) {
                true -> score += 2
                false -> score -= 3
                null -> Unit
            }
            if (score > bestScore) {
                best = s
                bestScore = score
                tie = false
            } else if (score == bestScore && best != null) tie = true
        }
        if (best != null && !tie) {
            val i = at[want.index + best]
            if (i != null && agree(want, file[i]) != false) return i
            // lined up, and nothing there: a separate file, or a track this player skipped
            return -1
        }
        // no telling by number: the n-th track of the same language and codec, when both sides have as many
        val ours = tracks.filter { SubtitlePick.norm(it.language) == SubtitlePick.norm(want.language) && family(it.codec) == family(want.codec) }.sortedBy { it.index }
        val theirs = file.indices.filter { SubtitlePick.norm(file[it].language) == SubtitlePick.norm(want.language) && (family(want.codec) == null || family(file[it].mime) == family(want.codec)) }
        if (ours.size == theirs.size) return theirs[ours.indexOf(want)]
        return if (tracks.size == file.size) tracks.sortedBy { it.index }.indexOf(want).takeIf { agree(want, file[it]) != false } ?: -1 else -1
    }

    /** the server's index of the track at [position] in the file, or null (a [position] below 0 is "not in the file") */
    fun indexOf(tracks: List<TrackSpec>, position: Int, file: List<FileTrack>): Int? =
        if (position < 0) null else tracks.firstOrNull { find(tracks, it.index, file) == position }?.index
}
