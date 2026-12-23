package com.evsiu.cinema.tv

import android.annotation.SuppressLint
import android.app.ActivityManager
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.view.Choreographer
import com.evsiu.cinema.core.Diag
import com.evsiu.cinema.core.FrameStats
import com.evsiu.cinema.core.FreezeWatch
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.SecureRandom
import java.util.concurrent.Executors

/**
 * Sends this app's diagnostics to the server (core/Diag.kt, server/src/diag.ts): what ADB would show about us on a box without
 * working ADB (the Zidoo). Started once per process from the first screen; costs a 2-per-second ping on the main thread and
 * nothing else while all is well.
 * - crashes: the stack and the newest log lines, written to a file in the crash handler and sent at the next start;
 * - Android's own exit records (Android 11+): ANRs with the system's trace of every thread, native crashes, low-memory kills;
 * - freezes: a watchdog takes the main thread's stack when it has not answered for 2.5 s, and sends how long it lasted;
 * - frame times: while the remote is in use (and 4 s after), per screen, sent when the screen goes away;
 * - [send]: anything else (the play report, a note).
 * Reports wait in a small outbox when the server cannot be reached (no session yet, network down) and go with the next one.
 * (Same file in evsiu Media and evsiu Home, only the package differs.)
 */
@SuppressLint("StaticFieldLeak") // the application context only
object DiagSender {
    private var ctx: Context? = null
    private var device = ""
    private var version = ""
    private var app = ""
    @Volatile private var where: () -> Pair<String, String?>? = { null }
    private val io = Executors.newSingleThreadExecutor { r -> Thread(r, "evsiu-diag").also { it.isDaemon = true; it.priority = Thread.MIN_PRIORITY } }
    private val main = Handler(Looper.getMainLooper())
    private val watch = FreezeWatch()
    @Volatile var screen = "-"

    /** [server] gives the server address and the session (null until the app is set up / signed in) */
    fun start(context: Context, server: () -> Pair<String, String?>?) {
        where = server
        if (ctx != null) return
        val c = context.applicationContext
        ctx = c
        app = c.packageName
        version = try { c.packageManager.getPackageInfo(app, 0).versionName ?: "" } catch (_: Exception) { "" }
        val sp = c.getSharedPreferences("evsiu-diag", Context.MODE_PRIVATE)
        val fallback = sp.getString("id", null) ?: ByteArray(8).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(java.util.Locale.US, it) }
            .also { sp.edit().putString("id", it).apply() }
        @SuppressLint("HardwareIds") // a per-app-signer id: links evsiu Media's and evsiu Home's reports from one box, nothing else
        val aid = try { Settings.Secure.getString(c.contentResolver, Settings.Secure.ANDROID_ID) } catch (_: Exception) { null }
        device = Diag.deviceId(aid, fallback)
        val prev = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { t, e ->
            try {
                save(Diag.payload(device, app, version, Diag.KIND_CRASH, linkedMapOf(
                    "thread" to t.name, "screen" to screen, "error" to e.toString(), "stack" to android.util.Log.getStackTraceString(e),
                    "log" to logTail(40_000), "at" to System.currentTimeMillis(),
                )))
            } catch (_: Throwable) { }
            prev?.uncaughtException(t, e)
        }
        io.execute {
            val exits = exitRecords(sp)
            send(Diag.KIND_DEVICE, deviceFacts(c) + mapOf("exits" to exits))
        }
        watchdog()
        main.postDelayed(object : Runnable {
            override fun run() {
                // a box switched off at the wall never pauses the app, and one that signs in later has a full outbox
                flushFrames()
                io.execute { flush() }
                main.postDelayed(this, EVERY_MS)
            }
        }, EVERY_MS)
    }

    private const val EVERY_MS = 30_000L

    /** sends one report (from any thread); kept in the outbox when it cannot go now */
    fun send(kind: String, body: Map<String, Any?>) {
        if (ctx == null) return
        io.execute {
            val json = Diag.payload(device, app, version, kind, body)
            if (post(json)) flush() else save(json)
        }
    }

    // -------------------------------------------------------------------------------------------------------- what Android kept

    /** reports what went wrong and returns every new ending in short: one the box ordered ("user-requested") is no fault, yet it can take the app off the screen */
    private fun exitRecords(sp: android.content.SharedPreferences): List<String> {
        val all = ArrayList<String>()
        if (Build.VERSION.SDK_INT < 30) return all
        val c = ctx ?: return all
        val am = c.getSystemService(ActivityManager::class.java) ?: return all
        val seen = sp.getLong("exitSeen", 0L)
        val list = try { am.getHistoricalProcessExitReasons(app, 0, 12) } catch (_: Exception) { return all }
        var newest = seen
        for (x in list) {
            if (x.timestamp <= seen) continue
            newest = maxOf(newest, x.timestamp)
            all += "${x.timestamp} ${x.processName} ${Diag.exitReason(x.reason)} importance=${x.importance} ${x.description.orEmpty()}".take(200)
            val kind = Diag.exitKind(x.reason) ?: continue
            val trace = try {
                x.traceInputStream?.use { s -> s.bufferedReader().readText().let { if (it.length > 120_000) it.take(120_000) else it } }
            } catch (_: Exception) { null }
            send(kind, linkedMapOf(
                "reason" to Diag.exitReason(x.reason), "status" to x.status, "description" to x.description, "process" to x.processName,
                "at" to x.timestamp, "pssKb" to x.pss, "rssKb" to x.rss, "importance" to x.importance, "trace" to trace,
            ))
        }
        if (newest > seen) sp.edit().putLong("exitSeen", newest).apply()
        return all
    }

    // -------------------------------------------------------------------------------------------------------- freezes

    private fun watchdog() {
        Thread({
            while (true) {
                try { Thread.sleep(watch.pingMs) } catch (_: InterruptedException) { return@Thread }
                val now = SystemClock.uptimeMillis()
                val step = synchronized(watch) {
                    if (watch.needPing()) {
                        watch.pinged(now)
                        main.post { synchronized(watch) { watch.answered(now, SystemClock.uptimeMillis()) } }
                    }
                    watch.check(now)
                }
                when (step) {
                    is FreezeWatch.Step.Capture -> {
                        val stack = Looper.getMainLooper().thread.stackTrace.joinToString("\n") { "  at $it" }
                        send(Diag.KIND_FREEZE, linkedMapOf("state" to "started", "ms" to step.ms, "screen" to screen, "stack" to stack, "log" to logTail(20_000)))
                    }
                    is FreezeWatch.Step.Ended -> send(Diag.KIND_FREEZE, linkedMapOf("state" to "ended", "ms" to step.ms, "screen" to screen))
                    else -> Unit
                }
            }
        }, "evsiu-watchdog").apply { isDaemon = true; priority = Thread.MAX_PRIORITY - 1 }.start()
    }

    // -------------------------------------------------------------------------------------------------------- frame times

    private val frames = FrameStats()
    private var framesUntil = 0L
    private var framing = false
    private val frameCb = object : Choreographer.FrameCallback {
        override fun doFrame(t: Long) {
            frames.frame(t)
            if (SystemClock.uptimeMillis() < framesUntil) Choreographer.getInstance().postFrameCallback(this)
            else { framing = false; frames.pause() }
        }
    }

    /** a remote key on [screenName] (main thread): frame times are kept for the next 4 s */
    fun onKey(screenName: String) {
        if (screenName != screen) flushFrames()
        screen = screenName
        framesUntil = SystemClock.uptimeMillis() + 4_000
        if (!framing) { framing = true; Choreographer.getInstance().postFrameCallback(frameCb) }
        if (frames.count > 3000) flushFrames()
    }

    /** the screen went away (onPause): its frame times are sent */
    fun flushFrames() {
        if (frames.count < 30) return
        send(Diag.KIND_FRAMES, linkedMapOf("screen" to screen) + frames.summary())
        frames.reset()
    }

    // -------------------------------------------------------------------------------------------------------- transport

    private fun post(json: String): Boolean {
        val (server, session) = try { where() } catch (_: Exception) { null } ?: return false
        if (session.isNullOrEmpty()) return false
        return try {
            val c = URL(server.trimEnd('/') + Diag.PATH).openConnection() as HttpURLConnection
            try {
                c.connectTimeout = 5000; c.readTimeout = 10000
                c.requestMethod = "POST"; c.doOutput = true
                c.setRequestProperty("Content-Type", "application/json")
                c.setRequestProperty("x-evsiu-session", session)
                c.outputStream.use { it.write(json.toByteArray()) }
                c.responseCode in 200..299 || c.responseCode == 400 // 400 = a report the server will never take: drop it
            } finally { c.disconnect() }
        } catch (_: Exception) { false }
    }

    private fun outbox(): File? = ctx?.let { File(it.cacheDir, "diag-out").apply { mkdirs() } }

    private fun save(json: String) {
        val d = outbox() ?: return
        val files = d.listFiles()?.sortedBy { it.name } ?: emptyList()
        files.dropLast(39).forEach { it.delete() } // at most 40 waiting
        File(d, "${System.currentTimeMillis()}-${(Math.random() * 1e6).toInt()}.json").writeText(json)
    }

    private fun flush() {
        val d = outbox() ?: return
        for (f in d.listFiles()?.sortedBy { it.name } ?: return) {
            val json = try { f.readText() } catch (_: Exception) { f.delete(); continue }
            if (!post(json)) return
            f.delete()
        }
    }

    /** this app's own log lines (Android lets an app read its own), newest that fit [maxChars] */
    fun logTail(maxChars: Int): List<String> = try {
        val p = ProcessBuilder("logcat", "-d", "-v", "threadtime", "-t", "3000", "--pid=${android.os.Process.myPid()}").redirectErrorStream(true).start()
        val lines = p.inputStream.bufferedReader().readLines()
        p.waitFor()
        Diag.tail(lines, maxChars)
    } catch (_: Exception) { emptyList() }

    private fun deviceFacts(c: Context): Map<String, Any?> {
        val m = c.resources.displayMetrics
        val am = c.getSystemService(ActivityManager::class.java)
        val mi = ActivityManager.MemoryInfo().also { am?.getMemoryInfo(it) }
        @Suppress("DEPRECATION")
        val mode = try { (c.getSystemService(Context.WINDOW_SERVICE) as android.view.WindowManager).defaultDisplay.mode } catch (_: Exception) { null }
        return linkedMapOf(
            "model" to Build.MODEL, "maker" to Build.MANUFACTURER, "sdk" to Build.VERSION.SDK_INT, "build" to Build.DISPLAY,
            "fingerprint" to Build.FINGERPRINT, "abis" to Build.SUPPORTED_ABIS.toList(),
            "screen" to "${m.widthPixels}x${m.heightPixels}", "density" to m.density, "dpi" to m.densityDpi,
            "mode" to mode?.let { "${it.physicalWidth}x${it.physicalHeight}@${it.refreshRate}" },
            "heapMb" to (Runtime.getRuntime().maxMemory() / 1048576), "memClassMb" to am?.memoryClass, "largeMemClassMb" to am?.largeMemoryClass,
            "ramMb" to mi.totalMem / 1048576, "ramFreeMb" to mi.availMem / 1048576, "lowRam" to am?.isLowRamDevice,
            "glEs" to am?.deviceConfigurationInfo?.glEsVersion,
        )
    }
}
