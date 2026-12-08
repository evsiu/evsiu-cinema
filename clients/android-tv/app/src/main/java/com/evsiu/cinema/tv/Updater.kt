package com.evsiu.cinema.tv

import android.annotation.SuppressLint
import android.app.Activity
import android.app.PendingIntent
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import com.evsiu.cinema.core.AppUpdate
import com.evsiu.cinema.core.UpdateInfo
import java.io.File
import java.io.IOException
import java.lang.ref.WeakReference
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Executors

/**
 * Self-update of the sideloaded app (docs/app-updates.md). The newest APK sits on the NAS (`/get/firetv`'s file); the BFF
 * describes it at `/api/app/android/latest`. This object asks (at most every ~6 h, or when the user does), downloads it
 * to the app's cache with a size + SHA-256 check, and hands it to the system installer through a PackageInstaller
 * session. Android (Fire OS too) always shows its own "Install?" confirmation for a sideloaded app: that is the one click.
 *
 * Nothing happens by itself during playback: the install only ever starts from the user's "Update now", and the player
 * ([PlayerHub.playing]) blocks the download and the install step.
 *
 * State lives here (not in an Activity) so the pill on the main screen and the dialog show the same thing.
 */
object Updater {
    sealed class State {
        data object Idle : State()
        data object Checking : State()
        data class UpToDate(val installedName: String) : State()
        data class Available(val info: UpdateInfo) : State()
        data class Downloading(val info: UpdateInfo, val done: Long) : State()
        /** Android 8+: "Install unknown apps" is off for this app; the user has to switch it on once */
        data class NeedsPermission(val info: UpdateInfo) : State()
        /** handed to the system installer; waiting for the user's confirmation (the app is replaced and closed when it finishes) */
        data class Installing(val info: UpdateInfo) : State()
        data class Failed(val message: String, val info: UpdateInfo?, val needsSettings: Boolean = false) : State()
    }

    private const val ACTION_RESULT = "com.evsiu.cinema.tv.INSTALL_RESULT"
    private const val APK_MIME = "application/vnd.android.package-archive"

    private val main = Handler(Looper.getMainLooper())
    private val io = Executors.newSingleThreadExecutor { r -> Thread(r, "evsiu-update").apply { isDaemon = true } }
    private val listeners = LinkedHashSet<(State) -> Unit>()

    @Volatile
    var state: State = State.Idle
        private set

    @Volatile
    private var cancelled = false

    /** the Activity on screen: the installer is started from it (a start from a receiver's context can be dropped on Fire OS) */
    private var host: WeakReference<Activity>? = null

    /** the session handed to PackageInstaller and the file behind it, for the ACTION_VIEW fallback */
    @Volatile
    private var sessionId = -1
    @Volatile
    private var sessionApk: File? = null
    @Volatile
    private var sessionInfo: UpdateInfo? = null

    /** the system asked for the confirm click (or the install finished) for [sessionId] */
    @Volatile
    private var sessionAnswered = false

    /** how long a session may stay silent before the plain "open this APK" screen is used instead */
    private const val SESSION_WATCHDOG_MS = 8000L

    /** Fire OS: its installer is reliable only through the plain "open this APK" screen (what Downloader uses) */
    private val isFireOs: Boolean
        get() = Build.MANUFACTURER.equals("Amazon", ignoreCase = true)

    // ------------------------------------------------------------------ observers (main thread)

    fun addListener(l: (State) -> Unit) {
        listeners += l
        l(state)
    }

    fun removeListener(l: (State) -> Unit) {
        listeners -= l
    }

    private fun set(s: State) {
        state = s
        main.post { for (l in listeners.toList()) l(s) }
    }

    // ------------------------------------------------------------------ installed version

    @Suppress("DEPRECATION")
    fun installedVersionCode(ctx: Context): Long {
        val pi = packageInfo(ctx)
        return if (Build.VERSION.SDK_INT >= 28) pi.longVersionCode else pi.versionCode.toLong()
    }

    fun installedVersionName(ctx: Context): String = packageInfo(ctx).versionName ?: ""

    @Suppress("DEPRECATION")
    private fun packageInfo(ctx: Context) =
        if (Build.VERSION.SDK_INT >= 33) {
            ctx.packageManager.getPackageInfo(ctx.packageName, PackageManager.PackageInfoFlags.of(0))
        } else {
            ctx.packageManager.getPackageInfo(ctx.packageName, 0)
        }

    /** Android 8+ asks per app ("Install unknown apps"); before that there is one global switch and no way to ask */
    fun canInstall(ctx: Context): Boolean = Build.VERSION.SDK_INT < 26 || ctx.packageManager.canRequestPackageInstalls()

    // ------------------------------------------------------------------ check

    /** [force] = the user asked; otherwise this is a no-op more often than once per ~6 h and fails silently. */
    fun check(ctx: Context, base: String, force: Boolean) {
        val app = ctx.applicationContext
        when (state) {
            is State.Checking, is State.Downloading, is State.Installing, is State.NeedsPermission -> return
            else -> Unit
        }
        val prefs = Prefs(app)
        if (!AppUpdate.shouldCheck(System.currentTimeMillis(), prefs.lastUpdateCheck, force)) return
        if (!force && PlayerHub.playing) return
        val before = state
        set(State.Checking)
        io.execute {
            val installed = installedVersionCode(app)
            when (val r = fetchLatest(app, base)) {
                is Latest.Found -> {
                    prefs.lastUpdateCheck = System.currentTimeMillis()
                    if (AppUpdate.isOfferable(r.info, installed, app.packageName, Build.VERSION.SDK_INT)) {
                        set(State.Available(r.info))
                    } else {
                        deleteDownloads(app, keep = null)
                        set(State.UpToDate(installedVersionName(app)))
                    }
                }
                is Latest.NoneYet -> {
                    prefs.lastUpdateCheck = System.currentTimeMillis()
                    set(if (force) State.Failed(app.getString(R.string.update_none_published), null) else State.Idle)
                }
                is Latest.Error -> set(if (force) State.Failed(r.message, null) else if (before is State.Available) before else State.Idle)
            }
        }
    }

    private sealed class Latest {
        data class Found(val info: UpdateInfo) : Latest()
        data object NoneYet : Latest()
        data class Error(val message: String) : Latest()
    }

    private fun fetchLatest(app: Context, base: String): Latest {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL("$base/api/app/android/latest").openConnection() as HttpURLConnection).apply {
                connectTimeout = 6000
                readTimeout = 6000
                setRequestProperty("Accept", "application/json")
            }
            when (val code = conn.responseCode) {
                200 -> when (val p = AppUpdate.parse(base, conn.inputStream.bufferedReader().use { it.readText() })) {
                    is AppUpdate.Parsed.Ok -> Latest.Found(p.info)
                    is AppUpdate.Parsed.Bad -> Latest.Error(app.getString(R.string.update_bad_answer))
                }
                404 -> Latest.NoneYet
                403 -> Latest.Error(app.getString(R.string.update_lan_only))
                else -> Latest.Error(app.getString(R.string.update_server_answered, code))
            }
        } catch (_: IOException) {
            Latest.Error(app.getString(R.string.setup_unreachable))
        } finally {
            conn?.disconnect()
        }
    }

    // ------------------------------------------------------------------ download + install

    /** The user accepted. */
    fun download(ctx: Context) {
        val app = ctx.applicationContext
        val info = when (val s = state) {
            is State.Available -> s.info
            is State.NeedsPermission -> s.info
            is State.Failed -> s.info ?: return
            else -> return
        }
        if (PlayerHub.playing) {
            set(State.Failed(app.getString(R.string.update_playing), info))
            return
        }
        if (!canInstall(app)) {
            set(State.NeedsPermission(info))
            return
        }
        cancelled = false
        set(State.Downloading(info, 0))
        io.execute {
            try {
                val file = fetchApk(app, info)
                if (cancelled) throw Cancelled()
                if (PlayerHub.playing) throw UpdateException(app.getString(R.string.update_playing))
                install(app, file, info)
            } catch (_: Cancelled) {
                set(State.Available(info))
            } catch (e: UpdateException) {
                set(State.Failed(e.message ?: app.getString(R.string.update_failed_generic), info))
            } catch (_: IOException) {
                set(State.Failed(app.getString(R.string.update_download_failed), info))
            }
        }
    }

    /** Back from the "Install unknown apps" screen: carry on if the switch is on now. */
    fun onResume(ctx: Context) {
        if (ctx is Activity) host = WeakReference(ctx)
        if (state is State.NeedsPermission && canInstall(ctx)) download(ctx)
    }

    fun cancel() {
        cancelled = true
        val s = state
        if (s is State.Downloading) set(State.Available(s.info))
    }

    /** the user closed the card: a failed or pending install goes back to the offer, anything else is forgotten */
    fun reset() {
        when (val s = state) {
            is State.Failed -> set(if (s.info != null) State.Available(s.info) else State.Idle)
            is State.Installing -> set(State.Available(s.info))
            is State.NeedsPermission -> set(State.Available(s.info))
            is State.UpToDate -> set(State.Idle)
            else -> Unit
        }
    }

    private class UpdateException(message: String) : Exception(message)
    private class Cancelled : Exception()

    private fun updatesDir(app: Context) = File(app.cacheDir, "updates").apply { mkdirs() }

    private fun apkName(info: UpdateInfo) = "evsiu-${info.versionCode}.apk"

    private fun deleteDownloads(app: Context, keep: String?) {
        val files = File(app.cacheDir, "updates").listFiles() ?: return
        for (f in files) if (f.name != keep) f.delete()
    }

    private fun verifyFile(f: File, info: UpdateInfo): Boolean =
        f.isFile && f.length() == info.size && AppUpdate.sha256Hex(f.inputStream().buffered()) == info.sha256

    private fun fetchApk(app: Context, info: UpdateInfo): File {
        val dir = updatesDir(app)
        val target = File(dir, apkName(info))
        deleteDownloads(app, keep = target.name)
        // already downloaded (e.g. the user came back from the permission screen): just re-check it
        if (verifyFile(target, info)) return target
        target.delete()
        if (dir.usableSpace < info.size * 2) throw UpdateException(app.getString(R.string.update_no_space, AppUpdate.megabytes(info.size * 2)))
        val part = File(dir, target.name + ".part")
        var conn: HttpURLConnection? = null
        try {
            conn = (URL(info.url).openConnection() as HttpURLConnection).apply {
                connectTimeout = 8000
                readTimeout = 20000
            }
            val code = conn.responseCode
            if (code != 200) throw UpdateException(app.getString(R.string.update_server_answered, code))
            val md = MessageDigest.getInstance("SHA-256")
            val buf = ByteArray(64 * 1024)
            var done = 0L
            var lastPost = 0L
            conn.inputStream.use { input ->
                part.outputStream().use { out ->
                    while (true) {
                        if (cancelled) throw Cancelled()
                        val n = input.read(buf)
                        if (n < 0) break
                        done += n
                        if (done > info.size) throw UpdateException(app.getString(R.string.update_corrupt))
                        out.write(buf, 0, n)
                        md.update(buf, 0, n)
                        val now = System.nanoTime()
                        if (now - lastPost > 200_000_000L) {
                            lastPost = now
                            set(State.Downloading(info, done))
                        }
                    }
                }
            }
            set(State.Downloading(info, done))
            if (AppUpdate.verify(info.size, info.sha256, done, AppUpdate.hex(md.digest())) !is AppUpdate.Verify.Ok) {
                throw UpdateException(app.getString(R.string.update_corrupt))
            }
            if (!part.renameTo(target)) throw UpdateException(app.getString(R.string.update_download_failed))
            return target
        } finally {
            conn?.disconnect()
            part.delete()
        }
    }

    // ------------------------------------------------------------------ install

    private fun install(app: Context, apk: File, info: UpdateInfo) {
        if (isFireOs) {
            viewFallback(app, apk, info)
            return
        }
        try {
            sessionApk = apk
            sessionInfo = info
            sessionAnswered = false
            val id = installViaSession(app, apk)
            sessionId = id
            set(State.Installing(info))
            // Android 11 and older always need the confirm click: no answer at all means this firmware dropped the session
            if (Build.VERSION.SDK_INT < 31) main.postDelayed({ sessionSilent(app, id) }, SESSION_WATCHDOG_MS)
        } catch (_: IOException) {
            viewFallback(app, apk, info)
        } catch (_: SecurityException) {
            viewFallback(app, apk, info)
        } catch (_: IllegalStateException) {
            viewFallback(app, apk, info)
        } catch (_: IllegalArgumentException) {
            viewFallback(app, apk, info)
        }
    }

    // A mutable PendingIntent is required here: the system adds the status extras (and on Android 12+ rejects an immutable one for sessions).
    @SuppressLint("UnspecifiedImmutableFlag")
    private fun installViaSession(app: Context, apk: File): Int {
        val installer = app.packageManager.packageInstaller
        for (s in installer.mySessions) {
            try {
                installer.abandonSession(s.sessionId)
            } catch (_: SecurityException) {
                // not ours to abandon
            }
        }
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        params.setAppPackageName(app.packageName)
        params.setSize(apk.length())
        if (Build.VERSION.SDK_INT >= 31) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        val id = installer.createSession(params)
        installer.openSession(id).use { session ->
            apk.inputStream().use { input ->
                session.openWrite("evsiu-update.apk", 0, apk.length()).use { out ->
                    input.copyTo(out)
                    session.fsync(out)
                }
            }
            val intent = Intent(app, InstallResultReceiver::class.java).setAction(ACTION_RESULT)
            val pending = if (Build.VERSION.SDK_INT >= 31) {
                PendingIntent.getBroadcast(app, id, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE)
            } else {
                PendingIntent.getBroadcast(app, id, intent, PendingIntent.FLAG_UPDATE_CURRENT)
            }
            session.commit(pending.intentSender)
        }
        return id
    }

    private fun sessionSilent(app: Context, id: Int) {
        if (id != sessionId || sessionAnswered) return
        val apk = sessionApk ?: return
        val info = sessionInfo ?: return
        if (state !is State.Installing && state !is State.Available) return
        sessionAnswered = true
        try {
            app.packageManager.packageInstaller.abandonSession(id)
        } catch (_: SecurityException) {
            // already gone
        }
        viewFallback(app, apk, info)
    }

    /** from [InstallResultReceiver]: the system wants the confirm click; show its screen from the Activity on screen */
    fun confirm(ctx: Context, confirm: Intent) {
        val app = ctx.applicationContext
        sessionAnswered = true
        main.post {
            if (!startScreen(app, confirm)) {
                val apk = sessionApk
                val info = sessionInfo
                if (apk != null && info != null) viewFallback(app, apk, info)
                else installResult(app, PackageInstaller.STATUS_FAILURE, null)
            }
        }
    }

    /** start a system screen from the visible Activity if there is one, else from the app (new task) */
    private fun startScreen(app: Context, intent: Intent): Boolean {
        val a = host?.get()?.takeUnless { it.isFinishing || it.isDestroyed }
        return try {
            if (a != null) a.startActivity(intent) else app.startActivity(Intent(intent).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            true
        } catch (_: ActivityNotFoundException) {
            false
        } catch (_: SecurityException) {
            false
        }
    }

    /** Some firmware refuses sessions from a sideloaded app: the plain "open this APK" screen does the same job. */
    private fun viewFallback(app: Context, apk: File, info: UpdateInfo) {
        val uri = Uri.parse("content://${app.packageName}.updates/${apk.name}")
        val view = Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, APK_MIME)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        // called from the download thread too: Activity starts belong on the main thread
        main.post {
            if (startScreen(app, view)) set(State.Installing(info))
            else set(State.Failed(app.getString(R.string.update_no_installer), info))
        }
    }

    /** from [InstallResultReceiver] */
    fun installResult(app: Context, status: Int, message: String?) {
        sessionAnswered = true
        // a plain failure from a session (not the user's Cancel, not a signature or storage problem): try the plain screen once
        if (status == PackageInstaller.STATUS_FAILURE && sessionId != -1) {
            val apk = sessionApk
            val i = sessionInfo
            sessionId = -1
            if (apk != null && apk.isFile && i != null) {
                viewFallback(app, apk, i)
                return
            }
        }
        val info = when (val s = state) {
            is State.Installing -> s.info
            is State.Available -> s.info
            is State.Failed -> s.info
            else -> null
        }
        when (status) {
            PackageInstaller.STATUS_SUCCESS -> set(State.Idle)
            // the user pressed Cancel on the system's confirmation: back to the offer
            PackageInstaller.STATUS_FAILURE_ABORTED -> if (info != null) set(State.Available(info)) else set(State.Idle)
            PackageInstaller.STATUS_FAILURE_BLOCKED -> set(State.Failed(app.getString(R.string.update_blocked), info, needsSettings = true))
            PackageInstaller.STATUS_FAILURE_INCOMPATIBLE, PackageInstaller.STATUS_FAILURE_CONFLICT ->
                set(State.Failed(app.getString(R.string.update_signature), info))
            PackageInstaller.STATUS_FAILURE_STORAGE -> set(State.Failed(app.getString(R.string.update_storage_full), info))
            else -> set(State.Failed(app.getString(R.string.update_failed_detail, message ?: status.toString()), info))
        }
    }

    // ------------------------------------------------------------------ settings

    /** the switch the user has to flip once (Android 8+: per app; Fire OS 6 / Android 7: the global "Apps from unknown sources") */
    fun openInstallSettings(ctx: Context) {
        val attempts = ArrayList<Intent>()
        if (Build.VERSION.SDK_INT >= 26) {
            attempts += Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${ctx.packageName}"))
        }
        attempts += Intent(Settings.ACTION_SECURITY_SETTINGS)
        attempts += Intent(Settings.ACTION_SETTINGS)
        for (i in attempts) {
            try {
                ctx.startActivity(i)
                return
            } catch (_: ActivityNotFoundException) {
                // try the next, broader screen
            } catch (_: SecurityException) {
                // same
            }
        }
    }
}
