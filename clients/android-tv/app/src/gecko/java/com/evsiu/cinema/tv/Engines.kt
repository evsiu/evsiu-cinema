package com.evsiu.cinema.tv

import android.app.Activity
import android.util.Log
import android.view.ViewGroup
import com.evsiu.cinema.core.WebViewFloor

/**
 * The "gecko" build (installed on boxes whose system web view is below the floor and can't be updated: the Zidoo Z9X 8K's 83).
 * It draws the page with its own up-to-date engine, GeckoView; should Gecko fail to start, the system web view still works.
 * A gecko build on a box whose web view is current (it was updated after all) uses that web view, like the standard build.
 */
object Engines {
    fun create(activity: Activity, container: ViewGroup, host: PageHost, bridge: NativeBridge, domBack: Boolean): Page {
        if (WebViewFloor.tooOld(DeviceProbe.webViewVersion()) || forceGecko) {
            try {
                return GeckoPage(activity, container, host, bridge)
            } catch (e: Throwable) {
                Log.w("EvsiuGecko", "GeckoView did not start, using the system web view", e)
                container.removeAllViews()
            }
        }
        return SystemPage(activity, container, host, bridge, domBack)
    }

    /** tests: gecko on any box (adb shell setprop debug.evsiu.gecko 1) */
    private val forceGecko: Boolean
        get() = try {
            @Suppress("PrivateApi")
            val sp = Class.forName("android.os.SystemProperties")
            sp.getMethod("get", String::class.java).invoke(null, "debug.evsiu.gecko") == "1"
        } catch (_: Throwable) {
            false
        }
}
