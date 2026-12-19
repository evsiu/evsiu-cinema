package com.evsiu.cinema.core

/**
 * The web UI needs Chromium 85+ (npm run lint:compat; flexbox `gap` alone needs 84). An older system web view draws every screen with
 * collapsed or doubled spacing and slowly: the Zidoo Z9X 8K shipped with Android System WebView 83 (19 Dec 2026: "huge spacing problems
 * everywhere", home drawn after 25 s). Below the floor the app says how to update instead of showing a broken page.
 */
object WebViewFloor {
    const val MIN_MAJOR = 85

    /** "83.0.4103.120" → 83; null when unknown */
    fun majorOf(version: String?): Int? = version?.trim()?.substringBefore('.')?.toIntOrNull()

    /** true only when the version is known and below the floor (unknown never blocks the app) */
    fun tooOld(version: String?): Boolean = majorOf(version)?.let { it < MIN_MAJOR } ?: false
}
