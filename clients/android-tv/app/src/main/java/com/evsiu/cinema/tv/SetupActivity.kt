package com.evsiu.cinema.tv

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.view.KeyEvent
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import com.evsiu.cinema.core.ServerCheck
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/**
 * First run: ask for the home-network server address and check it like the Tizen package does (live mode, not via
 * the Cloudflare tunnel). The address is saved and MainActivity loads the web UI from it.
 */
class SetupActivity : Activity() {
    private val io = Executors.newSingleThreadExecutor()
    private lateinit var field: EditText
    private lateinit var connect: Button
    private lateinit var status: TextView
    private var updateDialog: UpdateDialog? = null
    private val prefs by lazy { Prefs(this) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_setup)
        field = findViewById(R.id.server)
        connect = findViewById(R.id.connect)
        status = findViewById(R.id.status)
        field.setText(prefs.server ?: BuildConfig.DEFAULT_SERVER.ifEmpty { "http://" })
        field.setSelection(field.text.length)
        connect.setOnClickListener { submit() }
        // updates work before the first connection too: ask the address in the field (or the saved one)
        findViewById<Button>(R.id.check_updates).setOnClickListener { checkUpdates() }
        field.setOnEditorActionListener { _, actionId, event ->
            if (actionId == EditorInfo.IME_ACTION_GO || actionId == EditorInfo.IME_ACTION_DONE || event?.keyCode == KeyEvent.KEYCODE_ENTER) {
                submit()
                true
            } else {
                false
            }
        }
        field.requestFocus()
    }

    private fun show(msg: String?) {
        status.text = msg ?: ""
        status.visibility = if (msg == null) View.GONE else View.VISIBLE
    }

    private fun checkUpdates() {
        val base = ServerCheck.normalize(field.text.toString()) ?: prefs.server
        if (base == null) {
            show(getString(R.string.setup_bad_address))
            return
        }
        show(null)
        val d = UpdateDialog(this)
        updateDialog = d
        d.check(base)
    }

    override fun onResume() {
        super.onResume()
        Updater.onResume(this)
    }

    private fun submit() {
        val base = ServerCheck.normalize(field.text.toString())
        if (base == null) {
            show(getString(R.string.setup_bad_address))
            return
        }
        connect.isEnabled = false
        connect.setText(R.string.setup_checking)
        show(null)
        io.execute {
            val result = check(base)
            runOnUiThread {
                connect.isEnabled = true
                connect.setText(R.string.setup_connect)
                when (result) {
                    is ServerCheck.Result.Ok -> {
                        Prefs(this).server = result.base
                        startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP))
                        finish()
                    }
                    is ServerCheck.Result.Refused -> show(result.message)
                }
            }
        }
    }

    private fun check(base: String, hops: Int = 0): ServerCheck.Result {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL("$base/api/config").openConnection() as HttpURLConnection).apply {
                connectTimeout = 5000
                readTimeout = 5000
                instanceFollowRedirects = true
                setRequestProperty("Accept", "application/json")
            }
            var code = conn.responseCode
            // http→https (or the reverse) redirects are not followed by HttpURLConnection: follow one by hand
            if (code in 301..308) {
                val loc = conn.getHeaderField("Location")
                val next = if (loc != null) ServerCheck.normalize(loc) else null
                // at most 3 hops: two addresses that redirect to each other used to recurse until the app crashed
                if (next != null && next != base && hops < 3) { conn.disconnect(); return check(next, hops + 1) }
            }
            val body = if (code == 200) conn.inputStream.bufferedReader().use { it.readText() } else null
            ServerCheck.interpret(base, code, body)
        } catch (_: Exception) {
            ServerCheck.Result.Refused(getString(R.string.setup_unreachable))
        } finally {
            conn?.disconnect()
        }
    }

    override fun onDestroy() {
        updateDialog?.dismiss()
        io.shutdownNow()
        super.onDestroy()
    }
}
