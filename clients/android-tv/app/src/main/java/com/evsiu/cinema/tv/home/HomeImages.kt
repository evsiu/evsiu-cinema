package com.evsiu.cinema.tv.home

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Handler
import android.os.Looper
import android.util.LruCache
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/**
 * Artwork for the home screen: backdrops and title logos from the app's own server only (`/api/img`, no sign-in needed), decoded to
 * at most the screen's width (a 4K TV gets 4K art; nothing larger is kept in memory), two downloads at a time, newest request first
 * served from a small LRU. Backdrops are opaque (RGB_565 would band the dark gradients of film art, so ARGB_8888 is kept: quality first).
 */
class HomeImages(private val allowed: (String) -> Boolean, private val maxWidth: Int) {
    private val main = Handler(Looper.getMainLooper())
    private val io = Executors.newFixedThreadPool(2) { r -> Thread(r, "evsiu-home-img").also { it.isDaemon = true; it.priority = Thread.NORM_PRIORITY - 1 } }
    private val cache = object : LruCache<String, Bitmap>(96 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Bitmap): Int = value.byteCount
    }
    private val waiting = HashMap<String, MutableList<(Bitmap?) -> Unit>>()

    @Volatile
    private var closed = false

    fun cached(url: String): Bitmap? = cache.get(url)

    /** [done] runs on the main thread with the picture, or null when it could not be loaded */
    fun load(url: String, done: (Bitmap?) -> Unit) {
        cache.get(url)?.let { done(it); return }
        if (closed || !allowed(url)) { done(null); return }
        val list = waiting[url]
        if (list != null) { list += done; return }
        waiting[url] = mutableListOf(done)
        io.execute {
            val bmp = try { download(url) } catch (_: Exception) { null } catch (_: OutOfMemoryError) { null }
            main.post {
                if (bmp != null && !closed) cache.put(url, bmp)
                waiting.remove(url)?.forEach { it(if (closed) null else bmp) }
            }
        }
    }

    private fun download(url: String): Bitmap? {
        val c = URL(url).openConnection() as HttpURLConnection
        try {
            c.connectTimeout = 5000
            c.readTimeout = 10000
            c.instanceFollowRedirects = false
            if (c.responseCode != 200) return null
            val bytes = c.inputStream.use { it.readBytes() }
            val o = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, o)
            var sample = 1
            while (o.outWidth / (sample * 2) >= maxWidth) sample *= 2
            return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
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
