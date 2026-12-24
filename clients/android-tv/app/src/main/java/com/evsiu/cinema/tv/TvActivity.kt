package com.evsiu.cinema.tv

import android.app.Activity
import android.os.Build
import android.os.Bundle
import android.view.KeyEvent
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher

/**
 * Back handling that works on Fire OS 6/7/8 (API 25–30) and on Android 13+ with predictive back
 * (`android:enableOnBackInvokedCallback="true"` in the manifest): API 33+ gets an OnBackInvokedCallback, older
 * versions the BACK key event.
 */
abstract class TvActivity : Activity() {
    private var backCallback: Any? = null
    private var backDown = false

    /** Back was pressed. */
    protected abstract fun onBack()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= 33) {
            val cb = OnBackInvokedCallback { onBack() }
            onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, cb)
            backCallback = cb
        }
    }

    // Back is handled through OnBackInvokedCallback on API 33+ (TvActivity); this key path only serves Fire OS 7/8 (API 28–30).
    @android.annotation.SuppressLint("GestureBackNavigation")
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.keyCode == KeyEvent.KEYCODE_BACK) {
            // only a press that began here: one that closed the app before this one leaves its release behind
            if (event.action == KeyEvent.ACTION_DOWN) backDown = true
            else if (event.action == KeyEvent.ACTION_UP) {
                val ours = backDown
                backDown = false
                if (ours && !event.isCanceled) onBack()
            }
            return true
        }
        return super.dispatchKeyEvent(event)
    }

    override fun onDestroy() {
        if (Build.VERSION.SDK_INT >= 33) {
            (backCallback as? OnBackInvokedCallback)?.let { onBackInvokedDispatcher.unregisterOnBackInvokedCallback(it) }
        }
        super.onDestroy()
    }
}
