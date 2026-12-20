package com.evsiu.home

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import com.evsiu.cinema.core.home.HomeLink

/**
 * evsiu Home's line to evsiu Media (core/home/HomeLink.kt, the media app's HomeLinkProvider): which media app is installed,
 * its server and session, Device info, and the Dolby Vision switch. Every call is a short Binder call; Device info runs the
 * media app's probe (codec list walk), so call it off the main thread.
 */
class MediaLink(private val context: Context) {
    /** the installed evsiu Media package (release first), or null */
    val pkg: String? = HomeLink.MEDIA_PACKAGES.firstOrNull { p ->
        try { context.packageManager.getPackageInfo(p, 0); true } catch (_: Exception) { false }
    }

    private fun call(method: String, arg: String? = null): Bundle? {
        val p = pkg ?: return null
        return try {
            context.contentResolver.call(Uri.parse("content://" + HomeLink.authority(p)), method, arg, null)
        } catch (_: Exception) { null }
    }

    data class Config(val server: String?, val session: String?, val dv: String)

    fun config(): Config? = call(HomeLink.CONFIG)?.let {
        Config(it.getString(HomeLink.KEY_SERVER)?.trimEnd('/'), it.getString(HomeLink.KEY_SESSION), it.getString(HomeLink.KEY_DV) ?: HomeLink.DV_BASE)
    }

    fun setDv(mode: String): String? = call(HomeLink.SET_DV, mode)?.getString(HomeLink.KEY_DV)

    fun deviceInfo(): List<Pair<String, String>> = HomeLink.unpackLines(call(HomeLink.DEVICE_INFO)?.getStringArrayList(HomeLink.KEY_LINES))

    /** evsiu://play/<id> or evsiu://title/<kind>/<id> inside evsiu Media (core/VoiceLink.kt) */
    fun open(uri: String): Boolean {
        val p = pkg ?: return false
        return try {
            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(uri)).setPackage(p).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); true
        } catch (_: Exception) { false }
    }
}

/** the home screen's own settings: the person's app order (core/home/Dock.kt) */
class HomePrefs(context: Context) {
    private val sp = context.getSharedPreferences("evsiu-home", Context.MODE_PRIVATE)
    var order: List<String>
        get() = sp.getString("order", null)?.split(',')?.filter { it.isNotBlank() } ?: emptyList()
        set(v) = sp.edit().putString("order", v.joinToString(",")).apply()
}
