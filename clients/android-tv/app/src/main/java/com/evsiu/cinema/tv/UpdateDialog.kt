package com.evsiu.cinema.tv

import android.app.Activity
import android.app.Dialog
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.widget.Button
import android.widget.ProgressBar
import android.widget.TextView
import com.evsiu.cinema.core.AppUpdate

/**
 * The update card (glass panel + capsule buttons) over whatever screen asked for it. It only mirrors [Updater.state];
 * every button calls into [Updater]. One confirm click is all the user does besides pressing "Update now".
 * Dismissing it (Back) while a download runs cancels the download, so nothing keeps working behind a movie.
 */
class UpdateDialog(private val activity: Activity) {
    private val dialog = Dialog(activity)
    private val title: TextView
    private val body: TextView
    private val progress: ProgressBar
    private val primary: Button
    private val secondary: Button
    private val observer: (Updater.State) -> Unit = { render(it) }

    init {
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE)
        dialog.setContentView(R.layout.dialog_update)
        dialog.window?.apply {
            setBackgroundDrawableResource(R.color.transparent)
            setLayout((activity.resources.displayMetrics.density * 460).toInt(), ViewGroup.LayoutParams.WRAP_CONTENT)
        }
        title = dialog.findViewById(R.id.upd_title)
        body = dialog.findViewById(R.id.upd_body)
        progress = dialog.findViewById(R.id.upd_progress)
        primary = dialog.findViewById(R.id.upd_primary)
        secondary = dialog.findViewById(R.id.upd_secondary)
        dialog.setOnDismissListener {
            Updater.removeListener(observer)
            val s = Updater.state
            if (s is Updater.State.Downloading) Updater.cancel() else Updater.reset()
        }
    }

    /** show what the updater knows now (an offer from the launch check, or a result the user is waiting for) */
    fun show() {
        dialog.show()
        Updater.addListener(observer) // renders the current state straight away
    }

    /** "Check for updates": ask [base] now and show the answer */
    fun check(base: String) {
        Updater.check(activity, base, force = true) // sets Checking before the card appears
        show()
    }

    /** the owning Activity is going away */
    fun dismiss() {
        if (dialog.isShowing) dialog.dismiss()
    }

    private fun render(s: Updater.State) {
        if (!dialog.isShowing) return
        progress.visibility = View.GONE
        primary.visibility = View.VISIBLE
        secondary.visibility = View.VISIBLE
        when (s) {
            is Updater.State.Idle -> dialog.dismiss()
            is Updater.State.Checking -> {
                set(R.string.update_checking, null)
                progress.visibility = View.VISIBLE
                progress.isIndeterminate = true
                primary.visibility = View.GONE
                button(secondary, R.string.update_close) { dialog.dismiss() }
            }
            is Updater.State.UpToDate -> {
                set(R.string.update_current_title, activity.getString(R.string.update_current_body, AppUpdate.shownVersion(s.installedName)).replace("  ", " "))
                button(primary, R.string.update_ok) { dialog.dismiss() }
                secondary.visibility = View.GONE
            }
            is Updater.State.Available -> {
                val v = AppUpdate.offeredVersion(s.info.versionName, BuildConfig.VERSION_NAME)
                set(if (v.isEmpty()) activity.getString(R.string.update_pill_plain) else activity.getString(R.string.update_available_title, v), activity.getString(R.string.update_available_body, AppUpdate.megabytes(s.info.size)))
                button(primary, R.string.update_now) { Updater.download(activity) }
                button(secondary, R.string.update_later) { dialog.dismiss() }
            }
            is Updater.State.Downloading -> {
                set(R.string.update_downloading_title, activity.getString(R.string.update_downloading_body, AppUpdate.megabytes(s.done), AppUpdate.megabytes(s.info.size)))
                progress.visibility = View.VISIBLE
                progress.isIndeterminate = false
                progress.progress = AppUpdate.percent(s.done, s.info.size).coerceAtLeast(0)
                primary.visibility = View.GONE
                button(secondary, R.string.update_cancel) { dialog.dismiss() }
            }
            is Updater.State.NeedsPermission -> {
                set(R.string.update_permission_title, activity.getString(R.string.update_permission_body))
                button(primary, R.string.update_open_settings) { Updater.openInstallSettings(activity) }
                button(secondary, R.string.update_later) { dialog.dismiss() }
            }
            is Updater.State.Installing -> {
                set(R.string.update_installing_title, activity.getString(R.string.update_installing_body))
                // the system's screen sits on top of this card; if it never came (or was backed out of), Install opens it again
                button(primary, R.string.update_install) { Updater.reopenInstaller(activity) }
                button(secondary, R.string.update_close) { dialog.dismiss() }
            }
            is Updater.State.Failed -> {
                set(R.string.update_failed_title, s.message)
                if (s.needsSettings) button(primary, R.string.update_open_settings) { Updater.openInstallSettings(activity) }
                else if (s.info != null) button(primary, R.string.update_retry) { Updater.download(activity) }
                else button(primary, R.string.update_ok) { dialog.dismiss() }
                button(secondary, R.string.update_close) { dialog.dismiss() }
            }
        }
        // D-pad: the first visible button takes focus (re-asserted on every state change; cheap)
        val first = if (primary.visibility == View.VISIBLE) primary else secondary
        if (!first.hasFocus()) first.requestFocus()
    }

    private fun set(titleRes: Int, text: String?) = set(activity.getString(titleRes), text)

    private fun set(titleText: String, text: String?) {
        title.text = titleText
        body.text = text ?: ""
        body.visibility = if (text.isNullOrEmpty()) View.GONE else View.VISIBLE
    }

    private fun button(b: Button, label: Int, click: () -> Unit) {
        b.setText(label)
        b.setOnClickListener { click() }
    }
}
