package com.evsiu.cinema.tv

import android.content.ActivityNotFoundException
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller

/** The PackageInstaller session's answer: show the system's confirmation, or report how the install ended ([Updater.installResult]). */
class InstallResultReceiver : BroadcastReceiver() {
    @Suppress("DEPRECATION")
    override fun onReceive(context: Context, intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            // the one confirm click ("Do you want to update this app?"); the app is in front, so it may start the screen
            val confirm = if (android.os.Build.VERSION.SDK_INT >= 33) {
                intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
            } else {
                intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
            }
            if (confirm == null) {
                Updater.installResult(context.applicationContext, PackageInstaller.STATUS_FAILURE, null)
                return
            }
            confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            try {
                Updater.confirmShown = true
                context.startActivity(confirm)
            } catch (_: ActivityNotFoundException) {
                Updater.installResult(context.applicationContext, PackageInstaller.STATUS_FAILURE, null)
            } catch (_: SecurityException) {
                Updater.installResult(context.applicationContext, PackageInstaller.STATUS_FAILURE, null)
            }
            return
        }
        Updater.installResult(context.applicationContext, status, intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE))
    }
}
