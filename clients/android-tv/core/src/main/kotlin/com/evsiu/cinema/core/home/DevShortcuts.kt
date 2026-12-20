package com.evsiu.cinema.core.home

/**
 * Settings screens the Zidoo's firmware hides from its menus, opened by name from the home screen's Developer page. No app can switch
 * debugging on by itself (Android keeps that for the system), but it can open these screens when the firmware still has them; the page
 * lists only the ones this box actually resolves (PackageManager), so nothing dead is offered.
 */
data class DevShortcut(val label: String, val pkg: String, val cls: String?, val action: String?)

object DevShortcuts {
    val CANDIDATES: List<DevShortcut> = listOf(
        DevShortcut("Developer options (TV)", "com.android.tv.settings", "com.android.tv.settings.system.development.DevelopmentActivity", null),
        DevShortcut("Developer options", "com.android.settings", "com.android.settings.Settings\$DevelopmentSettingsDashboardActivity", null),
        DevShortcut("Developer options", "com.android.settings", "com.android.settings.Settings\$DevelopmentSettingsActivity", null),
        DevShortcut("Developer options", "", null, "android.settings.APPLICATION_DEVELOPMENT_SETTINGS"),
        // Android 11's pairing-code wireless debugging (a TLS port, not the classic 5555 that is dead on this box)
        DevShortcut("Wireless debugging", "com.android.settings", "com.android.settings.Settings\$WirelessDebuggingActivity", null),
        DevShortcut("Wireless debugging", "com.android.tv.settings", "com.android.tv.settings.system.development.WirelessDebuggingActivity", null),
        DevShortcut("Web engine (WebView) picker", "com.android.settings", "com.android.settings.Settings\$WebViewAppPickerActivity", null),
        DevShortcut("Web engine (WebView) picker", "", null, "android.settings.WEBVIEW_SETTINGS"),
        DevShortcut("Install unknown apps", "", null, "android.settings.MANAGE_UNKNOWN_APP_SOURCES"),
        DevShortcut("Display over other apps", "", null, "android.settings.action.MANAGE_OVERLAY_PERMISSION"),
        DevShortcut("Default home app", "", null, "android.settings.HOME_SETTINGS"),
        DevShortcut("Screen saver", "", null, "android.settings.DREAM_SETTINGS"),
        DevShortcut("Date & time", "", null, "android.settings.DATE_SETTINGS"),
    )

    /** keep the first working entry for each label (several names for the same screen across firmwares) */
    fun usable(resolves: (DevShortcut) -> Boolean): List<DevShortcut> {
        val seen = HashSet<String>()
        return CANDIDATES.filter { seen.contains(it.label).not() && resolves(it) && seen.add(it.label) }
    }
}
