package com.evsiu.home

import android.annotation.SuppressLint
import android.app.PendingIntent
import android.content.ActivityNotFoundException
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import com.evsiu.cinema.core.AppUpdate
import com.evsiu.cinema.core.Diag
import com.evsiu.cinema.core.UpdateInfo
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Executors

/**
 * evsiu Home updates itself, from the same server as evsiu Media (`/api/app/android/latest?engine=home`, the newest
 * evsiu-home-*.apk that CI publishes and the server keeps; clients/server/apk-routes.ts). Looked for at most every ~6 h when the
 * home screen comes back, or at once from Control Center > Software update. Android always asks the person to confirm an app
 * update ("Install?"), so the install itself starts only from that row; the home screen shows a small "Update ready" note.
 * The download is checked (size + SHA-256) before the installer sees it. Same rules as evsiu Media's Updater.kt, smaller.
 */
object HomeUpdate {
    sealed class State {
        object Idle : State()
        object Checking : State()
        class UpToDate(val name: String) : State()
        class Available(val info: UpdateInfo) : State()
        class Downloading(val info: UpdateInfo, val percent: Int) : State()
        class NeedsPermission(val info: UpdateInfo) : State()
        class Installing(val info: UpdateInfo) : State()
        class Failed(val message: String, val info: UpdateInfo?) : State()
    }

    private const val ACTION_RESULT = "com.evsiu.home.INSTALL_RESULT"
    private val main = Handler(Looper.getMainLooper())
    private val io = Executors.newSingleThreadExecutor { r -> Thread(r, "evsiu-home-update").also { it.isDaemon = true } }
    private val listeners = LinkedHashSet<(State) -> Unit>()

    @Volatile var state: State = State.Idle
        private set

    fun listen(l: (State) -> Unit) { listeners += l; l(state) }
    fun unlisten(l: (State) -> Unit) { listeners -= l }
    private fun set(s: State) { state = s; main.post { listeners.toList().forEach { it(s) } } }

    @Suppress("DEPRECATION")
    fun installedCode(c: Context): Long = c.packageManager.getPackageInfo(c.packageName, 0).let { if (Build.VERSION.SDK_INT >= 28) it.longVersionCode else it.versionCode.toLong() }
    fun installedName(c: Context): String = try { c.packageManager.getPackageInfo(c.packageName, 0).versionName ?: "" } catch (_: Exception) { "" }

    /** [server] from evsiu Media (MediaLink.config); [force] = the person asked */
    fun check(ctx: Context, server: String, force: Boolean) {
        val app = ctx.applicationContext
        if (state is State.Checking || state is State.Downloading || state is State.Installing) return
        val sp = app.getSharedPreferences("evsiu-home", Context.MODE_PRIVATE)
        if (!AppUpdate.shouldCheck(System.currentTimeMillis(), sp.getLong("updateCheck", 0L), force)) return
        val before = state
        set(State.Checking)
        io.execute {
            val r = try {
                val c = URL("$server/api/app/android/latest?engine=home").openConnection() as HttpURLConnection
                try {
                    c.connectTimeout = 6000; c.readTimeout = 8000
                    when (c.responseCode) {
                        200 -> AppUpdate.parse(server, c.inputStream.bufferedReader().use { it.readText() })
                        404 -> null
                        else -> AppUpdate.Parsed.Bad("HTTP ${c.responseCode}")
                    }
                } finally { c.disconnect() }
            } catch (e: Exception) { AppUpdate.Parsed.Bad(e.javaClass.simpleName) }
            sp.edit().putLong("updateCheck", System.currentTimeMillis()).apply()
            set(when (r) {
                is AppUpdate.Parsed.Ok ->
                    if (AppUpdate.isOfferable(r.info, installedCode(app), app.packageName, Build.VERSION.SDK_INT, "home")) State.Available(r.info)
                    else State.UpToDate(installedName(app))
                null -> if (force) State.Failed("No evsiu Home update has been published yet", null) else State.UpToDate(installedName(app))
                is AppUpdate.Parsed.Bad -> if (force) State.Failed("Couldn't reach the server (${r.reason})", null) else before
            })
        }
    }

    fun canInstall(c: Context) = Build.VERSION.SDK_INT < 26 || c.packageManager.canRequestPackageInstalls()

    /** the person chose Update: download, check, hand to Android's installer */
    fun install(ctx: Context) {
        val app = ctx.applicationContext
        val info = when (val s = state) {
            is State.Available -> s.info
            is State.NeedsPermission -> s.info
            is State.Failed -> s.info ?: return
            is State.Installing -> s.info
            else -> return
        }
        if (!canInstall(app)) {
            set(State.NeedsPermission(info))
            // Android's own switch for this app ("Install unknown apps"); back on the home screen the install carries on
            try {
                ctx.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${app.packageName}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            } catch (_: ActivityNotFoundException) {
                set(State.Failed("This box has no \"Install unknown apps\" screen. Update evsiu Home from the USB stick.", info))
            }
            return
        }
        set(State.Downloading(info, 0))
        io.execute {
            try {
                val f = download(app, info)
                session(app, f)
                set(State.Installing(info))
            } catch (e: Exception) {
                DiagSender.send(Diag.KIND_NOTE, mapOf("where" to "homeUpdate", "error" to e.toString()))
                set(State.Failed(e.message ?: "The update didn't download", info))
            }
        }
    }

    /** back on the home screen after the permission screen */
    fun resumed(ctx: Context) { if (state is State.NeedsPermission && canInstall(ctx)) install(ctx) }

    private fun download(app: Context, info: UpdateInfo): File {
        val dir = File(app.cacheDir, "updates").apply { mkdirs() }
        dir.listFiles()?.forEach { it.delete() }
        if (dir.usableSpace < info.size * 2) throw IllegalStateException("Not enough space for the update")
        val f = File(dir, "evsiu-home-${info.versionCode}.apk")
        val c = URL(info.url).openConnection() as HttpURLConnection
        try {
            c.connectTimeout = 8000; c.readTimeout = 20000
            if (c.responseCode != 200) throw IllegalStateException("The server answered ${c.responseCode}")
            val md = MessageDigest.getInstance("SHA-256")
            var done = 0L
            var shown = -1
            val buf = ByteArray(64 * 1024)
            c.inputStream.use { input ->
                f.outputStream().use { out ->
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        done += n
                        if (done > info.size) throw IllegalStateException("The download was damaged")
                        out.write(buf, 0, n); md.update(buf, 0, n)
                        val p = AppUpdate.percent(done, info.size)
                        if (p != shown) { shown = p; set(State.Downloading(info, p)) }
                    }
                }
            }
            if (AppUpdate.verify(info.size, info.sha256, done, AppUpdate.hex(md.digest())) !is AppUpdate.Verify.Ok) throw IllegalStateException("The download was damaged")
            return f
        } finally { c.disconnect() }
    }

    // A mutable PendingIntent is required: the system adds the status extras (Android 12+ rejects an immutable one for sessions)
    @SuppressLint("UnspecifiedImmutableFlag")
    private fun session(app: Context, apk: File) {
        val installer = app.packageManager.packageInstaller
        for (s in installer.mySessions) try { installer.abandonSession(s.sessionId) } catch (_: SecurityException) { }
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        params.setAppPackageName(app.packageName)
        params.setSize(apk.length())
        if (Build.VERSION.SDK_INT >= 31) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        val id = installer.createSession(params)
        installer.openSession(id).use { s ->
            apk.inputStream().use { input -> s.openWrite("evsiu-home.apk", 0, apk.length()).use { out -> input.copyTo(out); s.fsync(out) } }
            val i = Intent(app, HomeInstallReceiver::class.java).setAction(ACTION_RESULT)
            val pi = if (Build.VERSION.SDK_INT >= 31) PendingIntent.getBroadcast(app, id, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE)
            else PendingIntent.getBroadcast(app, id, i, PendingIntent.FLAG_UPDATE_CURRENT)
            s.commit(pi.intentSender)
        }
    }

    fun result(status: Int, message: String?) {
        val info = (state as? State.Installing)?.info
        when (status) {
            PackageInstaller.STATUS_SUCCESS -> set(State.Idle) // (the app is replaced and restarted)
            PackageInstaller.STATUS_FAILURE_ABORTED -> set(if (info != null) State.Available(info) else State.Idle)
            else -> {
                DiagSender.send(Diag.KIND_NOTE, mapOf("where" to "homeUpdate", "status" to status, "message" to message))
                set(State.Failed(message ?: "Android didn't install the update", info))
            }
        }
    }

    /** what the Control Center row says */
    fun label(s: State): String = when (s) {
        is State.Idle -> "Check for updates"
        is State.Checking -> "Checking…"
        is State.UpToDate -> "Up to date (${s.name})"
        is State.Available -> "Update to ${s.info.versionName}"
        is State.Downloading -> "Downloading… ${s.percent.coerceAtLeast(0)} %"
        is State.NeedsPermission -> "Allow \"Install unknown apps\" for evsiu Home, then come back"
        is State.Installing -> "Confirm on the next screen"
        is State.Failed -> s.message
    }
}

/** the install session's answer: show Android's "Install?" screen (evsiu Home is in front, so it may), or how it ended */
class HomeInstallReceiver : BroadcastReceiver() {
    @Suppress("DEPRECATION")
    override fun onReceive(context: Context, intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            val confirm = if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java) else intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
            if (confirm == null) return HomeUpdate.result(PackageInstaller.STATUS_FAILURE, null)
            try { context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (_: Exception) { HomeUpdate.result(PackageInstaller.STATUS_FAILURE, "Android's install screen didn't open") }
            return
        }
        HomeUpdate.result(status, intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE))
    }
}
