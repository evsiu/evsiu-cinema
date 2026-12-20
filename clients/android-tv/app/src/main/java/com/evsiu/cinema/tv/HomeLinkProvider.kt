package com.evsiu.cinema.tv

import android.content.ContentProvider
import android.content.ContentValues
import android.content.pm.PackageManager
import android.database.Cursor
import android.net.Uri
import android.os.Binder
import android.os.Bundle
import com.evsiu.cinema.core.home.DeviceInfo
import com.evsiu.cinema.core.home.HomeLink

/**
 * evsiu Home (the Zidoo's home screen, its own app) asks evsiu Media here (core/home/HomeLink.kt): the server and signed-in
 * session for Continue watching, the measured device report for Device info, and the player's Dolby Vision switch. Only apps
 * signed with this app's own key get an answer; anything else gets null. No rows, no files: `call()` only.
 */
class HomeLinkProvider : ContentProvider() {
    override fun onCreate(): Boolean = true

    private fun trusted(): Boolean {
        val ctx = context ?: return false
        val uid = Binder.getCallingUid()
        return uid == android.os.Process.myUid() || ctx.packageManager.checkSignatures(android.os.Process.myUid(), uid) == PackageManager.SIGNATURE_MATCH
    }

    override fun call(method: String, arg: String?, extras: Bundle?): Bundle? {
        if (!trusted()) return null
        val ctx = context ?: return null
        val prefs = Prefs(ctx)
        return when (method) {
            HomeLink.CONFIG -> Bundle().apply {
                putString(HomeLink.KEY_SERVER, prefs.server)
                putString(HomeLink.KEY_SESSION, prefs.homeSession)
                putString(HomeLink.KEY_DV, prefs.dvDecoder)
            }
            HomeLink.SET_DV -> {
                prefs.dvDecoder = if (arg == HomeLink.DV_VS10) Prefs.DV_VS10 else Prefs.DV_BASE
                Bundle().apply { putString(HomeLink.KEY_DV, prefs.dvDecoder) }
            }
            HomeLink.DEVICE_INFO -> {
                val id = Binder.clearCallingIdentity() // the probe reads this app's own settings and the box's codecs as this app
                try {
                    Bundle().apply { putStringArrayList(HomeLink.KEY_LINES, HomeLink.packLines(DeviceInfo.lines(DeviceProbe.report(ctx, prefs)))) }
                } catch (_: Exception) {
                    null
                } finally {
                    Binder.restoreCallingIdentity(id)
                }
            }
            else -> null
        }
    }

    override fun query(uri: Uri, projection: Array<out String>?, selection: String?, selectionArgs: Array<out String>?, sortOrder: String?): Cursor? = null
    override fun getType(uri: Uri): String? = null
    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = 0
    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int = 0
}
