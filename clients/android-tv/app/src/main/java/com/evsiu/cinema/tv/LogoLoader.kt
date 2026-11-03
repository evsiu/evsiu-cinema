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
 * Channel logos for the live bar: same shape as [TrickplayLoader] (one background thread, an LRU, same-origin URLs only, a failed
 * download leaves the logo absent so the bar shows the channel name). The URL is the web app's `/api/img` proxy at a small width,
 * which needs no sign-in. ARGB_8888 because logos have transparency; they are small, so the cache is 4 MB.
 */
class LogoLoader(private val allowed: (String) -> Boolean, private val onLoaded: (String) -> Unit) {
    private val main = Handler(Looper.getMainLooper())
    private val io = Executors.newSingleThreadExecutor { r -> Thread(r, "evsiu-logo").also { it.isDaemon = true } }
    private val cache = object : LruCache<String, Bitmap>(4 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Bitmap): Int = value.byteCount
    }
    private val asked = HashSet<String>()

    @Volatile
    private var closed = false

    fun get(url: String): Bitmap? = cache.get(url)

    /** start loading [url] if it is not loaded or loading (main thread) */
    fun request(url: String) {
        if (closed || cache.get(url) != null || !allowed(url) || !asked.add(url)) return
        io.execute {
            val bmp = try {
                download(url)
            } catch (_: Exception) {
                null
            }
            main.post {
                if (closed) return@post
                if (bmp != null) {
                    cache.put(url, bmp)
                    onLoaded(url)
                } else {
                    asked.remove(url)
                }
            }
        }
    }

    private fun download(url: String): Bitmap? {
        val c = URL(url).openConnection() as HttpURLConnection
        try {
            c.connectTimeout = 4000
            c.readTimeout = 6000
            c.instanceFollowRedirects = false
            if (c.responseCode != 200) return null
            return c.inputStream.use { BitmapFactory.decodeStream(it) }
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
