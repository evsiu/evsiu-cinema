package com.evsiu.cinema.core

/**
 * The Zidoo's own HDMI sound settings, read at every play from its control service on the box (like [BoxSoundPlug]): a firmware
 * update or a wrong press there changes what the soundbar gets and no app would notice. Nothing is changed.
 */
data class BoxSoundSettings(
    /** "RAW" = Dolby and DTS leave untouched; anything else and the box decodes them, which loses Atmos and DTS:X */
    val decode: String?,
    /** surround folded down to stereo by the box */
    val downmix: Boolean,
    /** decoded sound leaves at full level instead of the box's own volume */
    val fullVolume: Boolean?,
) {
    enum class Fault { NOT_RAW, DOWNMIX }

    /** the first setting to correct for untouched sound, or null when all is well */
    val fault: Fault?
        get() = when {
            decode != null && !decode.equals("RAW", ignoreCase = true) -> Fault.NOT_RAW
            downmix -> Fault.DOWNMIX
            else -> null
        }

    /** the play report's line */
    fun line(): String = listOfNotNull(
        decode?.let { "decode $it" },
        "downmix ${if (downmix) "on" else "off"}",
        fullVolume?.let { if (it) "full volume" else "own volume" },
    ).joinToString(", ")

    companion object {
        const val URL = "http://127.0.0.1:9529/SystemSettings/audioSettings/getHDMIOutputOption"

        /** null when the box doesn't say (any other box, another firmware) */
        fun parse(body: String?): BoxSoundSettings? {
            val o = try { Json.parse(body ?: return null).obj() } catch (_: Exception) { null } ?: return null
            // (by tag: the titles follow the box's language)
            val items = o["items"].list().mapNotNull { it.obj() }.associateBy { it.str("tag") }
            val decode = items["SettingsItemTagHDMIOutputRAW"]?.str("selectTitle")?.takeIf { it.isNotBlank() }
            val mixes = listOfNotNull(items["SettingsItemHDMIAC3Output"], items["SettingsItemHDMIDTSOutput"])
            if (decode == null && mixes.isEmpty()) return null
            return BoxSoundSettings(decode, mixes.any { it["switchStatus"] == true }, items["SettingsItemTagHDMIOutVolumePassthrough"]?.get("switchStatus") as? Boolean)
        }
    }
}
