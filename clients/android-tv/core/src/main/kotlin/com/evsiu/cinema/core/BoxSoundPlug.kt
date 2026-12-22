package com.evsiu.cinema.core

/**
 * Which plug the Zidoo sends its sound to (22 Dec 2026: it stood on optical, so every app was silent while the picture was fine).
 * Read from the Zidoo's own control service on the box; nothing is changed, and nothing leaves the box.
 */
object BoxSoundPlug {
    const val URL = "http://127.0.0.1:9529/ZidooMusicControl/v2/getInputAndOutputList"

    /** "HDMI", "SPDIF", "AV", "USB", or null when the box doesn't say (any other box) */
    fun selected(body: String?): String? {
        val o = try { Json.parse(body ?: return null).obj() } catch (_: Exception) { null } ?: return null
        val i = o.num("outputIndex")?.toInt() ?: return null
        return o["outputData"].list().getOrNull(i).obj()?.str("tag")
    }

    /** The plugs a TV setup over HDMI is silent on. USB is left alone: only a person with a USB sound device picks it. */
    fun silentOverHdmi(tag: String?): Boolean = tag == "SPDIF" || tag == "AV"
}
