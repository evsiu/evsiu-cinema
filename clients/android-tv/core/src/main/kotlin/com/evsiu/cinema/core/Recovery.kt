package com.evsiu.cinema.core

/**
 * Playback recovery, ported from shared/player-recovery.ts so the native player makes the same decisions as the web
 * player: retry in place with backoff, then ask for a new session (new play token / new transcode), and give up after
 * `maxResessions` without `healthyMs` of good playback in between. The web side owns what "new session" means: the
 * native player reports `error` with `recover = "resession"` and closes; the web app starts a session again and hands
 * it back (or plays it in the web player when the native one keeps failing, see web/src/native/bridge.ts).
 */
enum class FaultKind { NETWORK, MEDIA, AUTH, GONE, STALL, LONG_PAUSE, DECODE, UNSUPPORTED, OFFLINE, NO_SOUND, NO_PICTURE }

data class Fault(val kind: FaultKind, val status: Int? = null)

/**
 * REMUX: a direct-played file that already played well hit a parse / decode error at one spot (a damaged stretch in the file:
 * ExoPlayer's Matroska extractor stops where ffmpeg resyncs). A new session through Jellyfin (remux to HLS, video and audio
 * still copied) carries on past it, in this same player; the web player can't do better, and plays far less (no DD+, no HEVC).
 */
enum class RecoveryStep { IGNORE, RETRY, RESESSION, REMUX, WEB_FALLBACK, GIVE_UP }

data class RecoveryAction(val step: RecoveryStep, val delayMs: Long, val reason: String)

data class RecoveryOptions(
    val maxNetworkRetries: Int = 3,
    val maxResessions: Int = 6,
    /** playback that ran this long resets every counter */
    val healthyMs: Long = 15_000,
    /** no progress while wanting to play this long = a stall */
    val stallMs: Long = 20_000,
    val longPauseHlsMs: Long = 30 * 60_000L,
    val longPauseDirectMs: Long = 4 * 3600_000L,
    /** decode/format faults: retried in place once (decoder fallback), then the web player takes over */
    val maxDecodeRetries: Int = 1,
)

object Backoff {
    private val STEPS = longArrayOf(500, 1000, 2000, 4000, 8000, 15000)
    fun ms(n: Int): Long = STEPS[n.coerceIn(0, STEPS.size - 1)]
}

class RecoveryPolicy(val hls: Boolean, private val opts: RecoveryOptions = RecoveryOptions()) {
    private var network = 0
    private var media = 0
    private var stalls = 0
    private var resessions = 0

    /** the stream started and played (set once the first frame is up); a fault after that is the file's, not the device's */
    var played = false

    /** playback has been fine for `healthyMs`: start counting from zero again */
    fun healthy() {
        network = 0
        media = 0
        stalls = 0
        resessions = 0
    }

    private fun resession(reason: String): RecoveryAction {
        if (resessions >= opts.maxResessions) return RecoveryAction(RecoveryStep.GIVE_UP, 0, "$reason; gave up after $resessions new sessions")
        val d = Backoff.ms(resessions)
        resessions++
        return RecoveryAction(RecoveryStep.RESESSION, d, reason)
    }

    fun decide(f: Fault): RecoveryAction {
        val kind = when (f.status) {
            401, 403 -> FaultKind.AUTH
            404, 410 -> FaultKind.GONE
            else -> f.kind
        }
        return when (kind) {
            FaultKind.AUTH -> resession("stream link refused (${f.status ?: "auth"})")
            FaultKind.GONE -> resession("stream gone upstream (${f.status ?: 404})")
            FaultKind.LONG_PAUSE -> resession("resumed after a long pause")
            FaultKind.NETWORK, FaultKind.OFFLINE ->
                if (network < opts.maxNetworkRetries) {
                    val d = Backoff.ms(network)
                    network++
                    RecoveryAction(RecoveryStep.RETRY, d, "network error, retry $network/${opts.maxNetworkRetries}")
                } else resession("network kept failing")
            FaultKind.MEDIA, FaultKind.DECODE, FaultKind.UNSUPPORTED -> {
                media++
                if (media <= opts.maxDecodeRetries) RecoveryAction(RecoveryStep.RETRY, 0, "playback error, retry")
                else if (!hls && played && kind != FaultKind.UNSUPPORTED) {
                    val r = resession("damaged spot in the file (${kind.name.lowercase()}); remuxing through the server")
                    if (r.step == RecoveryStep.RESESSION) r.copy(step = RecoveryStep.REMUX) else r
                } else RecoveryAction(RecoveryStep.WEB_FALLBACK, 0, "this device could not decode it (${kind.name.lowercase()}); H.264-only session in the web player")
            }
            // the box can't play any of the file's sound: the server converts it and the picture stays as it is, in this same player
            FaultKind.NO_SOUND ->
                if (hls) RecoveryAction(RecoveryStep.WEB_FALLBACK, 0, "no playable sound in the converted stream")
                else resession("this device plays none of the file's sound; converting it on the server").let { if (it.step == RecoveryStep.RESESSION) it.copy(step = RecoveryStep.REMUX) else it }
            FaultKind.NO_PICTURE -> RecoveryAction(RecoveryStep.WEB_FALLBACK, 0, "this device can't show the picture; H.264-only session in the web player")
            FaultKind.STALL -> {
                stalls++
                if (stalls == 1) RecoveryAction(RecoveryStep.RETRY, 0, "stalled") else resession("stalled again")
            }
        }
    }

    fun longPause(pausedMs: Long): Boolean = pausedMs >= (if (hls) opts.longPauseHlsMs else opts.longPauseDirectMs)
}

/**
 * ExoPlayer reports no error for a file whose picture or sound it has no decoder for: it plays the rest, over a black screen or in
 * silence. The player asks this once the tracks are known.
 */
object Unplayable {
    /** @param video one entry per picture track of the file, [audio] one per sound track: can this device play it (true also when it only exceeds what the decoder lists) */
    fun fault(video: List<Boolean>, audio: List<Boolean>): Fault? = when {
        video.isNotEmpty() && video.none { it } -> Fault(FaultKind.NO_PICTURE)
        audio.isNotEmpty() && audio.none { it } -> Fault(FaultKind.NO_SOUND)
        else -> null
    }
}

/** No progress while the viewer wants to play for `stallMs` = a stall (a watchdog on top of ExoPlayer's own error callback). */
class StallWatch(private val stallMs: Long = RecoveryOptions().stallMs) {
    private var pos = Long.MIN_VALUE
    private var since = 0L

    fun update(nowMs: Long, wantsToPlay: Boolean, positionMs: Long): Boolean {
        if (!wantsToPlay || positionMs != pos) {
            pos = positionMs
            since = nowMs
            return false
        }
        if (nowMs - since >= stallMs) {
            since = nowMs
            return true
        }
        return false
    }
}

/** Media3 `PlaybackException.ERROR_CODE_*` (public, stable numbers) → fault. */
object ExoFault {
    const val BEHIND_LIVE_WINDOW = 1002
    const val TIMEOUT = 1003
    const val IO_UNSPECIFIED = 2000
    const val IO_NETWORK_CONNECTION_FAILED = 2001
    const val IO_NETWORK_CONNECTION_TIMEOUT = 2002
    const val IO_INVALID_HTTP_CONTENT_TYPE = 2003
    const val IO_BAD_HTTP_STATUS = 2004
    const val IO_FILE_NOT_FOUND = 2005
    const val IO_READ_POSITION_OUT_OF_RANGE = 2008
    const val PARSING_CONTAINER_MALFORMED = 3001
    const val PARSING_MANIFEST_MALFORMED = 3002
    const val DECODER_INIT_FAILED = 4001
    const val DECODER_QUERY_FAILED = 4002
    const val DECODING_FAILED = 4003
    const val DECODING_FORMAT_EXCEEDS_CAPABILITIES = 4004
    const val DECODING_FORMAT_UNSUPPORTED = 4005
    const val AUDIO_TRACK_INIT_FAILED = 5001
    const val AUDIO_TRACK_WRITE_FAILED = 5002

    /** @param httpStatus the response code when the cause chain holds an HTTP error (HttpDataSource.InvalidResponseCodeException) */
    fun fault(errorCode: Int, httpStatus: Int?): Fault = when (errorCode) {
        IO_BAD_HTTP_STATUS, IO_FILE_NOT_FOUND ->
            when (httpStatus) {
                401, 403 -> Fault(FaultKind.AUTH, httpStatus)
                404, 410 -> Fault(FaultKind.GONE, httpStatus)
                null -> if (errorCode == IO_FILE_NOT_FOUND) Fault(FaultKind.GONE, 404) else Fault(FaultKind.NETWORK)
                else -> Fault(FaultKind.NETWORK, httpStatus)
            }
        IO_NETWORK_CONNECTION_FAILED, IO_NETWORK_CONNECTION_TIMEOUT, IO_UNSPECIFIED, IO_INVALID_HTTP_CONTENT_TYPE, TIMEOUT, IO_READ_POSITION_OUT_OF_RANGE ->
            Fault(FaultKind.NETWORK)
        BEHIND_LIVE_WINDOW -> Fault(FaultKind.MEDIA)
        PARSING_CONTAINER_MALFORMED, PARSING_MANIFEST_MALFORMED -> Fault(FaultKind.MEDIA)
        DECODER_INIT_FAILED, DECODER_QUERY_FAILED, DECODING_FAILED, AUDIO_TRACK_INIT_FAILED, AUDIO_TRACK_WRITE_FAILED -> Fault(FaultKind.DECODE)
        DECODING_FORMAT_EXCEEDS_CAPABILITIES, DECODING_FORMAT_UNSUPPORTED -> Fault(FaultKind.UNSUPPORTED)
        else -> Fault(FaultKind.MEDIA)
    }
}

/**
 * Live loads (playlist polls and pieces) while the server restarts under a playing channel (a deploy, a friend's auto-update): for a few
 * seconds nothing answers (connection refused) or the proxy in front says 502/504. Media3's default gave up after 3 errors (about 3 s,
 * then our in-place retry re-prepared the player, then a new session), which froze the picture long after the server was back. Those
 * answers are retried at most [MAX_DELAY_MS] apart for about a minute instead, so the buffered seconds carry the picture over the gap.
 * A refusal (401/403: the link is not valid any more) ends at once and goes to [RecoveryPolicy] (a new session); anything else, a 404 included,
 * keeps Media3's own retry spacing and its old count of [OTHER_ERRORS]. The web player does the same (web/src/player/liveStart.ts LIVE_LOAD_POLICIES).
 */
object LiveRetry {
    /** Media3's minimum loadable retry count for a live play (the "no server" answers below use it all) */
    const val MAX_ERRORS = 30
    const val MAX_DELAY_MS = 2_000L
    /** Media3's default for everything else */
    const val OTHER_ERRORS = 3
    /** returned for "don't retry" (the app maps it to C.TIME_UNSET) */
    const val NO_RETRY = -1L

    /**
     * @param errorCount this load's errors so far, this one included (Media3 LoadErrorInfo.errorCount, from 1)
     * @param httpStatus the response code when the server answered with an error, else null
     * @param noServer the connection itself failed (refused / reset / timed out opening): nothing answered
     * @param mediaDefault what Media3's default policy would wait (ms, or [NO_RETRY])
     */
    fun delayMs(errorCount: Int, httpStatus: Int?, noServer: Boolean, mediaDefault: Long): Long = when {
        httpStatus == 401 || httpStatus == 403 -> NO_RETRY
        noServer || httpStatus == 502 || httpStatus == 504 ->
            if (errorCount > MAX_ERRORS) NO_RETRY else minOf(500L * errorCount, MAX_DELAY_MS)
        errorCount > OTHER_ERRORS -> NO_RETRY
        else -> mediaDefault
    }
}
