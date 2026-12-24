package com.evsiu.cinema.tv

import android.content.Context
import android.net.Uri
import android.os.StatFs
import androidx.annotation.OptIn
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.NoOpCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import androidx.media3.exoplayer.offline.DefaultDownloadIndex
import androidx.media3.exoplayer.offline.DefaultDownloaderFactory
import androidx.media3.exoplayer.offline.Download
import androidx.media3.exoplayer.offline.DownloadManager
import androidx.media3.exoplayer.offline.DownloadRequest
import androidx.media3.exoplayer.offline.DownloaderFactory
import com.evsiu.cinema.core.Json
import com.evsiu.cinema.core.Offline
import com.evsiu.cinema.core.OfflineCopy
import com.evsiu.cinema.core.OfflineSub
import com.evsiu.cinema.core.bool
import com.evsiu.cinema.core.list
import com.evsiu.cinema.core.num
import com.evsiu.cinema.core.obj
import com.evsiu.cinema.core.str
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Offline downloads in the TV app (window.evsiuNative.dl*, feature "dl:1"). The web app's Download controls work here as in a
 * browser, but the bytes go into Media3's own download cache in the app's private storage (the WebView has no service worker
 * on the LAN address, and the native player could not read one anyway), and they play in the native player with no network.
 *
 * - One download at a time; Media3 keeps its own index, so a download the app was closed in the middle of carries on (whole
 *   segments only: a part-saved copy is never played).
 * - Free space is the disk's real free space (StatFs). A download that runs out of room fails with `space` and keeps what it saved;
 *   starting it again carries on.
 * - Bytes are filed by copy and piece ("dlk:1", core Offline.pieceKey), so a fresh stream carries on where a dead one stopped.
 * - A copy is either HLS (cut on the server) or the file itself, read by byte range, with every track it has.
 * - The bookkeeping (title, end time, first play, resume spot, subtitles) is core/Offline.kt, saved as one JSON file next to
 *   the cache, so the offline screen can list and play copies before the web app (or the server) is there.
 */
@OptIn(UnstableApi::class)
object OfflineDownloads {
    private const val DIR = "offline"
    private const val LIST = "copies.json"
    private const val PIECES = 4
    /** request data of a keyed copy (kept in Media3's index, so its removal finds the same keys) */
    private val KEYED = byteArrayOf(1)
    private val tidied = AtomicBoolean(false)

    @Volatile
    private var mgr: DownloadManager? = null
    private var cache: SimpleCache? = null
    private var db: StandaloneDatabaseProvider? = null
    private val lock = Any()
    /** copies whose last failure was a full disk (Media3 only keeps a generic failure reason) */
    private val outOfSpace = mutableSetOf<String>()

    private fun dir(ctx: Context): File = File(ctx.filesDir, DIR).apply { mkdirs() }
    private fun subsDir(ctx: Context, id: String): File = File(dir(ctx), "subs/$id")

    private fun db(ctx: Context): StandaloneDatabaseProvider = synchronized(lock) { db ?: StandaloneDatabaseProvider(ctx.applicationContext).also { db = it } }

    private fun cache(ctx: Context): SimpleCache = synchronized(lock) {
        cache ?: SimpleCache(File(dir(ctx), "media"), NoOpCacheEvictor(), db(ctx)).also { cache = it }
    }

    fun manager(ctx: Context): DownloadManager = mgr ?: synchronized(lock) {
        mgr ?: DownloadManager(ctx.applicationContext, DefaultDownloadIndex(db(ctx)), downloaders(ctx)).also { m ->
            m.maxParallelDownloads = 1
            m.addListener(object : DownloadManager.Listener {
                override fun onDownloadChanged(manager: DownloadManager, download: Download, finalException: Exception?) {
                    if (download.state == Download.STATE_FAILED && isNoSpace(finalException)) synchronized(lock) { outOfSpace.add(download.request.id) }
                }

                // pieces from an earlier stream whose playlist was never saved are not known to Media3: they go by the copy's name
                override fun onDownloadRemoved(manager: DownloadManager, download: Download) {
                    val id = download.request.id
                    Thread { if (get(ctx, id) == null) dropPieces(ctx, id) }.start()
                }
            })
            m.resumeDownloads()
            mgr = m
        }
    }

    /** each copy's own downloader: a keyed one (request data set) files its pieces under the copy, an older one by address */
    private fun downloaders(ctx: Context): DownloaderFactory {
        val http = DefaultHttpDataSource.Factory().setUserAgent("evsiuCinemaTV/${BuildConfig.VERSION_NAME}").setAllowCrossProtocolRedirects(false)
        // a copy in pieces is fetched four pieces at a time, like in a browser (one at a time left the line idle between two pieces)
        val executor = ThreadPoolExecutor(PIECES, PIECES, 30, TimeUnit.SECONDS, LinkedBlockingQueue()).apply { allowCoreThreadTimeOut(true) }
        return DownloaderFactory { request ->
            val source = CacheDataSource.Factory().setCache(cache(ctx)).setUpstreamDataSourceFactory(http)
            if (request.data.isNotEmpty()) keyed(source, request.id)
            DefaultDownloaderFactory(source, executor).createDownloader(request)
        }
    }

    private fun keyed(f: CacheDataSource.Factory, id: String): CacheDataSource.Factory =
        f.setCacheKeyFactory { spec -> Offline.pieceKey(id, spec.uri.toString()) }

    private fun dropPieces(ctx: Context, id: String) = dropKeys(ctx, cache(ctx).keys.filter { it.startsWith(Offline.prefix(id)) })

    private fun dropKeys(ctx: Context, keys: List<String>) {
        val c = cache(ctx)
        for (k in keys) c.removeResource(k)
    }

    private fun isNoSpace(e: Throwable?): Boolean {
        var x = e
        while (x != null) {
            if ((x.message ?: "").contains("ENOSPC") || (x.message ?: "").contains("No space left", ignoreCase = true)) return true
            x = x.cause
        }
        return false
    }

    /** the player's data source for an offline copy: the download cache only (never the network), local files for subtitles */
    fun playbackFactory(ctx: Context, id: String): DataSource.Factory {
        val source = CacheDataSource.Factory().setCache(cache(ctx)).setUpstreamDataSourceFactory(null).setCacheWriteDataSinkFactory(null)
        if (get(ctx, id)?.keyed == true) keyed(source, id)
        return DefaultDataSource.Factory(ctx, source)
    }

    // ---------------------------------------------------------------- bookkeeping

    fun list(ctx: Context): List<OfflineCopy> = synchronized(lock) {
        Offline.parseList(File(dir(ctx), LIST).takeIf { it.exists() }?.readText())
    }

    private fun save(ctx: Context, list: List<OfflineCopy>) = synchronized(lock) {
        val f = File(dir(ctx), LIST)
        val tmp = File(dir(ctx), "$LIST.tmp")
        tmp.writeText(Offline.stringify(list))
        // a crash mid-write never leaves a half list: the new one replaces the old in one step
        if (!tmp.renameTo(f)) {
            f.delete()
            tmp.renameTo(f)
        }
    }

    fun get(ctx: Context, id: String): OfflineCopy? = list(ctx).firstOrNull { it.id == id }

    fun put(ctx: Context, c: OfflineCopy) = synchronized(lock) { save(ctx, list(ctx).filter { it.id != c.id } + c) }

    // ---------------------------------------------------------------- the bridge's verbs

    /**
     * Start (or carry on with) a copy: JSON = OfflineCopy fields + `subs: [{label, language, url}]` + `bytes` (the estimate) +
     * `fresh` (what is saved so far belongs to another version of the title: start over).
     * Returns "" when started, or a reason: "space" (not enough room for the estimate), "bad".
     */
    fun start(ctx: Context, json: String): String {
        val m = try { Json.parse(json).obj() } catch (_: IllegalArgumentException) { null } ?: return "bad"
        val c = OfflineCopy.fromJson(m) ?: return "bad"
        if (m.bool("fresh") == true) dropPieces(ctx, c.id)
        val need = (m["bytes"] as? Number)?.toLong() ?: 0L
        val have = if (m.bool("fresh") == true) 0L else manager(ctx).downloadIndex.getDownload(c.id)?.bytesDownloaded ?: 0L
        val (free, total) = space(ctx)
        if (!Offline.fits(maxOf(0L, need - have), free, total)) {
            // (a page that can't hear this answer, GeckoView's, reads it from state)
            synchronized(lock) { outOfSpace.add(c.id) }
            return "space"
        }
        synchronized(lock) { outOfSpace.remove(c.id) }
        val subs = m["subs"].list().mapIndexedNotNull { i, s ->
            val so = s.obj() ?: return@mapIndexedNotNull null
            val url = so.str("url")?.takeIf { it.startsWith("http://") || it.startsWith("https://") } ?: return@mapIndexedNotNull null
            Triple(OfflineSub(so.str("label") ?: "", so.str("language") ?: "und", "sub$i.vtt", so.num("index")?.toInt()), url, i)
        }
        put(ctx, c.copy(subs = subs.map { it.first }, keyed = true))
        val req = DownloadRequest.Builder(c.id, Uri.parse(c.url)).setMimeType(if (c.url.contains(".m3u8")) MimeTypes.APPLICATION_M3U8 else null).setData(KEYED).build()
        manager(ctx).addDownload(req)
        // subtitles: small text files, fetched beside the copy (best effort: a missing one never fails the download)
        Thread {
            val d = subsDir(ctx, c.id).apply { mkdirs() }
            for ((sub, url, _) in subs) {
                try {
                    val conn = URL(url).openConnection() as HttpURLConnection
                    conn.connectTimeout = 15_000
                    conn.readTimeout = 30_000
                    if (conn.responseCode == 200) {
                        val tmp = File(d, "${sub.file}.part")
                        conn.inputStream.use { inp -> tmp.outputStream().use { inp.copyTo(it) } }
                        tmp.renameTo(File(d, sub.file))
                    }
                    conn.disconnect()
                } catch (_: IOException) {
                    /* skip */
                }
            }
        }.start()
        return ""
    }

    /** {"state":"queued|downloading|done|failed|space|missing","progress":0..1,"bytes":n} + the copy's `positionSec`, `positionAt`, `firstPlayedAt` */
    fun state(ctx: Context, id: String): String {
        val d = manager(ctx).downloadIndex.getDownload(id)
        val refused = synchronized(lock) { id in outOfSpace }
        val c = get(ctx, id)
        val st = when {
            refused && (d == null || d.state == Download.STATE_STOPPED) -> "space"
            d == null -> "missing"
            d.state == Download.STATE_COMPLETED -> "done"
            d.state == Download.STATE_FAILED -> if (refused || space(ctx).first < 200_000_000L) "space" else "failed"
            d.state == Download.STATE_DOWNLOADING -> "downloading"
            d.state == Download.STATE_REMOVING -> "missing"
            else -> "queued"
        }
        val pct = d?.percentDownloaded?.takeIf { it >= 0 } ?: 0f
        return Json.stringify(mapOf("state" to st, "progress" to (if (st == "done") 1.0 else pct / 100.0), "bytes" to (d?.bytesDownloaded ?: 0L).toDouble(),
            "positionSec" to c?.positionSec, "positionAt" to c?.positionAt?.toDouble(), "firstPlayedAt" to c?.firstPlayedAt?.toDouble()))
    }

    fun pause(ctx: Context, id: String) = manager(ctx).setStopReason(id, 1)

    fun remove(ctx: Context, id: String) {
        manager(ctx).removeDownload(id)
        subsDir(ctx, id).deleteRecursively()
        synchronized(lock) { save(ctx, list(ctx).filter { it.id != id }) }
    }

    /** the web app's newer view of a copy (renewed online, played elsewhere); positions only move forward in time */
    fun update(ctx: Context, json: String) {
        val u = try { OfflineCopy.fromJson(Json.parse(json).obj()) } catch (_: IllegalArgumentException) { null } ?: return
        val cur = get(ctx, u.id) ?: return
        put(ctx, Offline.merge(cur, u))
    }

    /** delete every copy whose time is up (on start, and before the offline list is shown) */
    fun sweep(ctx: Context, now: Long = System.currentTimeMillis()): Int {
        val (_, drop) = Offline.sweep(list(ctx), now)
        for (c in drop) remove(ctx, c.id)
        // once per start: bytes no copy owns any more (keys first, then the list: a copy that is just starting is in it)
        if (tidied.compareAndSet(false, true)) dropKeys(ctx, Offline.orphanKeys(cache(ctx).keys.toList(), list(ctx)))
        return drop.size
    }

    /** the first offline Play starts the short clock; returns the copy as it stands, or null if it has ended / is not complete */
    fun beginPlay(ctx: Context, id: String, now: Long = System.currentTimeMillis()): OfflineCopy? {
        val c = get(ctx, id) ?: return null
        if (c.expired(now)) {
            remove(ctx, id)
            return null
        }
        if (manager(ctx).downloadIndex.getDownload(id)?.state != Download.STATE_COMPLETED) return null
        val p = c.played(now)
        put(ctx, p)
        return p
    }

    fun savePosition(ctx: Context, id: String, sec: Double) {
        val c = get(ctx, id) ?: return
        put(ctx, c.copy(positionSec = sec, positionAt = System.currentTimeMillis()))
    }

    fun subtitleUri(ctx: Context, id: String, sub: OfflineSub): Uri? = File(subsDir(ctx, id), sub.file).takeIf { it.exists() }?.let { Uri.fromFile(it) }

    /** (free bytes, total bytes) of the disk the copies are saved on */
    fun space(ctx: Context): Pair<Long, Long> = try {
        val s = StatFs(dir(ctx).path)
        s.availableBytes to s.totalBytes
    } catch (_: IllegalArgumentException) {
        0L to 0L
    }

    /** {"free":n,"used":n,"total":n}: used = what the copies take */
    fun storage(ctx: Context): String {
        val (free, total) = space(ctx)
        val used = try { cache(ctx).cacheSpace } catch (_: IllegalStateException) { 0L }
        return Json.stringify(mapOf("free" to free.toDouble(), "used" to used.toDouble(), "total" to total.toDouble(), "reserve" to Offline.reserveBytes(total).toDouble()))
    }

    /** the copies that can be played right now (complete and still valid), for the offline screen */
    fun playable(ctx: Context, now: Long = System.currentTimeMillis()): List<OfflineCopy> {
        sweep(ctx, now)
        val idx = manager(ctx).downloadIndex
        return list(ctx).filter { idx.getDownload(it.id)?.state == Download.STATE_COMPLETED }.sortedBy { it.title }
    }
}
