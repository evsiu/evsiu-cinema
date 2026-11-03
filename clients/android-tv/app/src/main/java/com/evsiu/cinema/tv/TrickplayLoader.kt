package com.evsiu.cinema.tv

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Handler
import android.os.Looper
import android.util.LruCache
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/**
 * Downloads and caches the trickplay sprite sheets (one JPEG of tileCols × tileRows thumbnails each) of the playing title.
 * One background thread, one request per sheet, RGB_565 to keep a 3200×1800 sheet at ~11 MB, an LRU of ~40 MB.
 * Everything that fails (404 because the server has no trickplay for this file, a timeout) leaves the sheet absent: the
 * scrub preview then shows only its time label, like the web player.
 */
class TrickplayLoader(private val urlFor: (Int) -> String, private val allowed: (String) -> Boolean, private val onLoaded: (Int) -> Unit) {
    private val main = Handler(Looper.getMainLooper())
    private val io = Executors.newSingleThreadExecutor { r -> Thread(r, "evsiu-trickplay").also { it.isDaemon = true } }
    private val cache = object : LruCache<Int, Bitmap>(40 * 1024 * 1024) {
        override fun sizeOf(key: Int, value: Bitmap): Int = value.byteCount
    }
    private val asked = HashSet<Int>()

    @Volatile
    private var closed = false

    fun get(sheet: Int): Bitmap? = cache.get(sheet)

    /** start loading [sheet] if it is not loaded or loading (main thread) */
    fun request(sheet: Int) {
        if (closed || cache.get(sheet) != null || !asked.add(sheet)) return
        val url = urlFor(sheet)
        if (!allowed(url)) return
        io.execute {
            val bmp = try {
                download(url)
            } catch (_: Exception) {
                null
            }
            main.post {
                if (closed) {
                    bmp?.recycle()
                    return@post
                }
                if (bmp != null) {
                    cache.put(sheet, bmp)
                    onLoaded(sheet)
                } else {
                    asked.remove(sheet) // a later scrub may try again
                }
            }
        }
    }

    private fun download(url: String): Bitmap? {
        val c = URL(url).openConnection() as HttpURLConnection
        try {
            c.connectTimeout = 4000
            c.readTimeout = 8000
            c.instanceFollowRedirects = false
            if (c.responseCode != 200) return null
            val opts = BitmapFactory.Options().apply { inPreferredConfig = Bitmap.Config.RGB_565 }
            return c.inputStream.use { BitmapFactory.decodeStream(it, null, opts) }
        } finally {
            c.disconnect()
        }
    }

    fun close() {
        closed = true
        io.shutdownNow()
        cache.evictAll()
    }
}
