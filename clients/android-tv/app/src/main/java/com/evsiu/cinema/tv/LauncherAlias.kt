package com.evsiu.cinema.tv

import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager

/**
 * The manifest's `.RegularLauncher` alias lists the app as a REGULAR app (plain LAUNCHER) next to the TV launcher entry, so boxes whose
 * own home screen, file manager and control service only know regular apps (Zidoo Z9X 8K, 19 Dec 2026) and phones can open it. Fire TV
 * draws a regular app as a squeezed square icon instead of the 16:9 banner, so there the alias is switched off on the first start
 * (a Fire TV that installed this build shows the square tile only until the app has been opened once).
 */
object LauncherAlias {
    fun apply(context: Context) {
        val pm = context.packageManager
        val alias = ComponentName(context.packageName, "com.evsiu.cinema.tv.RegularLauncher") // the class name never carries the debug build's ".debug"
        val want = if (DeviceProbe.isFireTv(context)) PackageManager.COMPONENT_ENABLED_STATE_DISABLED else PackageManager.COMPONENT_ENABLED_STATE_DEFAULT
        try {
            if (pm.getComponentEnabledSetting(alias) != want) pm.setComponentEnabledSetting(alias, want, PackageManager.DONT_KILL_APP)
        } catch (_: Exception) {
            // an alias the build doesn't have (or a vendor that refuses): the TV launcher entry still works
        }
    }
}
