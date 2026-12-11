package com.evsiu.cinema.tv

import android.net.Uri
import android.os.SystemClock
import androidx.annotation.OptIn
import androidx.media3.common.Timeline
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.ByteArrayDataSource
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.TransferListener
import androidx.media3.exoplayer.LoadControl
import androidx.media3.exoplayer.analytics.PlayerId
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.TrackGroupArray
import androidx.media3.exoplayer.trackselection.ExoTrackSelection
import androidx.media3.exoplayer.upstream.Allocator
import com.evsiu.cinema.core.AudioResume
import com.evsiu.cinema.core.AudioWarm
import java.util.concurrent.ConcurrentHashMap

/**
 * The other languages' next pieces, fetched while the Audio panel is open (11 Dec 2026: Spider-Man BND on the Fire TV, the
 * server had the new language ready in ~30 ms, yet Media3 asked for its playlist, init and pieces one after another over the
 * stick's Wi-Fi and the picture held ~2 s). Media3 reads them from here through [PreloadDataSource]; anything else goes to the
 * network as before. Small (a few AAC pieces per language), short-lived, and only for the playing session.
 */
object AudioPreload {
    private const val TTL_MS = 90_000L
    private const val MAX_BYTES = 16 * 1024 * 1024

    private class Entry(val bytes: ByteArray, val at: Long)

    private val store = ConcurrentHashMap<String, Entry>()

    fun put(url: String, bytes: ByteArray) {
        prune()
        if (bytes.isEmpty() || store.values.sumOf { it.bytes.size } + bytes.size > MAX_BYTES) return
        store[AudioWarm.key(url)] = Entry(bytes, SystemClock.elapsedRealtime())
    }

    fun has(url: String): Boolean = get(url) != null

    fun get(url: String): ByteArray? {
        val e = store[AudioWarm.key(url)] ?: return null
        if (SystemClock.elapsedRealtime() - e.at > TTL_MS) {
            store.remove(AudioWarm.key(url))
            return null
        }
        return e.bytes
    }

    fun clear() = store.clear()

    private fun prune() {
        val now = SystemClock.elapsedRealtime()
        store.entries.removeIf { now - it.value.at > TTL_MS }
    }
}

/** Serves a piece from [AudioPreload] when it is there (same bytes the server would send), else reads [upstream]. */
@OptIn(UnstableApi::class)
class PreloadDataSource(private val upstream: DataSource) : DataSource {
    private var active: DataSource? = null

    override fun addTransferListener(transferListener: TransferListener) = upstream.addTransferListener(transferListener)

    override fun open(dataSpec: DataSpec): Long {
        val bytes = if (dataSpec.httpMethod == DataSpec.HTTP_METHOD_GET) AudioPreload.get(dataSpec.uri.toString()) else null
        val src = if (bytes != null) ByteArrayDataSource(bytes) else upstream
        active = src
        return src.open(dataSpec)
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int = active!!.read(buffer, offset, length)

    override fun getUri(): Uri? = active?.uri

    override fun getResponseHeaders(): Map<String, List<String>> = if (active === upstream) upstream.responseHeaders else emptyMap()

    override fun close() {
        val a = active
        active = null
        a?.close()
    }

    class Factory(private val upstream: DataSource.Factory) : DataSource.Factory {
        override fun createDataSource(): DataSource = PreloadDataSource(upstream.createDataSource())
    }
}

/**
 * The app's load control with one exception (core AudioResume): right after an in-place audio switch the picture goes on as
 * soon as 1 s of the new sound is buffered, instead of waiting for 6 s of it as after any other stall.
 */
@OptIn(UnstableApi::class)
class SwitchAwareLoadControl(private val d: LoadControl) : LoadControl {
    @Volatile var switchedAtMs = 0L

    override fun shouldStartPlayback(parameters: LoadControl.Parameters): Boolean =
        AudioResume.startNow(SystemClock.elapsedRealtime(), switchedAtMs, parameters.bufferedDurationUs) || d.shouldStartPlayback(parameters)

    override fun onPrepared(playerId: PlayerId) = d.onPrepared(playerId)
    override fun onTracksSelected(parameters: LoadControl.Parameters, trackGroups: TrackGroupArray, trackSelections: Array<out ExoTrackSelection?>) =
        d.onTracksSelected(parameters, trackGroups, trackSelections)
    override fun onStopped(playerId: PlayerId) = d.onStopped(playerId)
    override fun onReleased(playerId: PlayerId) = d.onReleased(playerId)
    override fun getAllocator(playerId: PlayerId): Allocator = d.getAllocator(playerId)
    override fun getBackBufferDurationUs(playerId: PlayerId): Long = d.getBackBufferDurationUs(playerId)
    override fun retainBackBufferFromKeyframe(playerId: PlayerId): Boolean = d.retainBackBufferFromKeyframe(playerId)
    override fun shouldContinueLoading(parameters: LoadControl.Parameters): Boolean = d.shouldContinueLoading(parameters)
    override fun shouldContinuePreloading(playerId: PlayerId, timeline: Timeline, mediaPeriodId: MediaSource.MediaPeriodId, bufferedDurationUs: Long): Boolean =
        d.shouldContinuePreloading(playerId, timeline, mediaPeriodId, bufferedDurationUs)
}
