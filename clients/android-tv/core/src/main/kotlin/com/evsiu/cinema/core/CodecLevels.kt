package com.evsiu.cinema.core

/**
 * MediaCodecInfo.CodecProfileLevel constants → the normalised names/levels [CapabilityMapper] uses. The values are
 * copied from the Android SDK (they are stable public constants) so the decoding is plain Kotlin and unit-tested.
 */
object CodecLevels {
    // ---- H.264 (AVCLevel*) ----
    private val AVC_LEVELS = linkedMapOf(
        0x1 to 1.0, 0x2 to 1.0, 0x4 to 1.1, 0x8 to 1.2, 0x10 to 1.3, 0x20 to 2.0, 0x40 to 2.1, 0x80 to 2.2,
        0x100 to 3.0, 0x200 to 3.1, 0x400 to 3.2, 0x800 to 4.0, 0x1000 to 4.1, 0x2000 to 4.2,
        0x4000 to 5.0, 0x8000 to 5.1, 0x10000 to 5.2, 0x20000 to 6.0, 0x40000 to 6.1, 0x80000 to 6.2,
    )

    // ---- HEVC (HEVCMainTierLevel* and HEVCHighTierLevel*: main tier = even bit, high tier = next bit) ----
    private val HEVC_LEVELS: Map<Int, Double> = run {
        val lv = listOf(1.0, 2.0, 2.1, 3.0, 3.1, 4.0, 4.1, 5.0, 5.1, 5.2, 6.0, 6.1, 6.2)
        val m = LinkedHashMap<Int, Double>()
        lv.forEachIndexed { i, l ->
            m[1 shl (2 * i)] = l
            m[1 shl (2 * i + 1)] = l
        }
        m
    }

    const val HEVC_PROFILE_MAIN = 0x1
    const val HEVC_PROFILE_MAIN10 = 0x2
    const val HEVC_PROFILE_MAIN10_HDR10 = 0x1000
    const val HEVC_PROFILE_MAIN10_HDR10_PLUS = 0x2000

    const val VP9_PROFILE0 = 0x1
    const val VP9_PROFILE2 = 0x4
    const val VP9_PROFILE2_HDR = 0x1000
    const val VP9_PROFILE2_HDR10_PLUS = 0x4000

    const val AV1_PROFILE_MAIN8 = 0x1
    const val AV1_PROFILE_MAIN10 = 0x2
    const val AV1_PROFILE_MAIN10_HDR10 = 0x1000
    const val AV1_PROFILE_MAIN10_HDR10_PLUS = 0x2000

    const val DV_PROFILE_DVHE_DTB = 0x80 // profile 7 (dual layer, FEL/MEL)
    const val DV_PROFILE_DVHE_STN = 0x20 // profile 5 (IPTPQc2, no backward-compatible base layer)
    const val DV_PROFILE_DVHE_ST = 0x100 // profile 8 (HDR10/HLG/SDR-compatible base layer)
    const val DV_PROFILE_DVAV1_10 = 0x400 // profile 10 (AV1)

    const val AVC_PROFILE_HIGH = 0x8

    fun avcLevel(level: Int): Double? = AVC_LEVELS[level]
    fun hevcLevel(level: Int): Double? = HEVC_LEVELS[level]

    /** normalised profile names per mime (see [VideoDecoder.profiles]) */
    fun profileName(mime: String, profile: Int): String? = when (mime) {
        CapabilityMapper.MIME_AVC -> if (profile == AVC_PROFILE_HIGH) "high" else null
        CapabilityMapper.MIME_HEVC -> when (profile) {
            HEVC_PROFILE_MAIN -> "main"
            HEVC_PROFILE_MAIN10, HEVC_PROFILE_MAIN10_HDR10, HEVC_PROFILE_MAIN10_HDR10_PLUS -> "main10"
            else -> null
        }
        CapabilityMapper.MIME_VP9 -> when (profile) {
            VP9_PROFILE0 -> "p0"
            VP9_PROFILE2, VP9_PROFILE2_HDR, VP9_PROFILE2_HDR10_PLUS -> "p2"
            else -> null
        }
        CapabilityMapper.MIME_AV1 -> when (profile) {
            AV1_PROFILE_MAIN8 -> "main8"
            AV1_PROFILE_MAIN10, AV1_PROFILE_MAIN10_HDR10, AV1_PROFILE_MAIN10_HDR10_PLUS -> "main10"
            else -> null
        }
        CapabilityMapper.MIME_DV -> when (profile) {
            DV_PROFILE_DVHE_STN -> "p5"
            DV_PROFILE_DVHE_ST -> "p8"
            DV_PROFILE_DVHE_DTB -> "p7"
            DV_PROFILE_DVAV1_10 -> "p10"
            else -> null
        }
        else -> null
    }

    /** highest level a decoder lists for its codec (H.264 / HEVC); null for codecs without a level scale here */
    fun maxLevel(mime: String, levels: Iterable<Int>): Double? = when (mime) {
        CapabilityMapper.MIME_AVC -> levels.mapNotNull { avcLevel(it) }.maxOrNull()
        CapabilityMapper.MIME_HEVC -> levels.mapNotNull { hevcLevel(it) }.maxOrNull()
        else -> null
    }
}
