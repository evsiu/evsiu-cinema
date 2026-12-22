package com.evsiu.cinema.tv

import android.app.Activity
import android.view.ViewGroup

/** The standard build: the system web view on every box (the "gecko" build has its own Engines.kt). */
object Engines {
    fun create(activity: Activity, container: ViewGroup, host: PageHost, bridge: NativeBridge, domBack: Boolean): Page =
        SystemPage(activity, container, host, bridge, domBack)
}
