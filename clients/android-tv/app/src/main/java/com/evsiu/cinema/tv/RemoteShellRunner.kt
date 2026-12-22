package com.evsiu.cinema.tv

import android.app.Instrumentation
import com.evsiu.cinema.core.RemoteShell
import java.util.concurrent.Executors

/**
 * Test mode's command line and remote keys on the box (core/RemoteShell.kt holds the rules). Commands run one at a time as this
 * app, off the main thread, with a time limit; the output goes to the server as a "shell" diagnostics report (DiagSender.kt).
 * Keys go to this app's own window only (Android lets an app inject keys into itself, nowhere else).
 */
object RemoteShellRunner {
    private val io = Executors.newSingleThreadExecutor { r -> Thread(r, "evsiu-shell").also { it.isDaemon = true } }

    fun run(id: String, cmd: String) {
        if (!RemoteShell.valid(id, cmd)) return
        io.execute {
            val t0 = System.currentTimeMillis()
            var exit: Int? = null
            var timedOut = false
            val out = StringBuilder()
            try {
                val p = ProcessBuilder("sh", "-c", cmd).redirectErrorStream(true).start()
                p.outputStream.close()
                val reader = Thread {
                    try {
                        p.inputStream.bufferedReader().use { r ->
                            val buf = CharArray(8192)
                            while (true) {
                                val n = r.read(buf)
                                if (n < 0) break
                                synchronized(out) {
                                    out.append(buf, 0, n)
                                    // keep memory bounded on a command that prints forever
                                    if (out.length > RemoteShell.MAX_OUT_CHARS * 2) out.delete(0, out.length - RemoteShell.MAX_OUT_CHARS)
                                }
                            }
                        }
                    } catch (_: Exception) { }
                }.also { it.isDaemon = true; it.start() }
                // Process.waitFor(timeout) is API 26; the oldest Fire TV sticks run 25, so poll for the exit instead
                val until = System.currentTimeMillis() + RemoteShell.TIMEOUT_MS
                while (exit == null) {
                    try { exit = p.exitValue() } catch (_: IllegalThreadStateException) {
                        if (System.currentTimeMillis() >= until) { timedOut = true; p.destroy(); break }
                        Thread.sleep(50)
                    }
                }
                reader.join(1000)
            } catch (e: Exception) {
                synchronized(out) { out.append("could not run: ").append(e.toString()) }
            }
            val text = synchronized(out) { out.toString() }
            DiagSender.send(RemoteShell.KIND, RemoteShell.report(id, cmd, exit, System.currentTimeMillis() - t0, text, timedOut))
        }
    }

    fun key(name: String) {
        val code = RemoteShell.keyCode(name) ?: return
        // sendKeyDownUpSync must not run on the main thread
        io.execute { try { Instrumentation().sendKeyDownUpSync(code) } catch (_: Exception) { } }
    }
}
