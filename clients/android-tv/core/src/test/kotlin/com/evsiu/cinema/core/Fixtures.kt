package com.evsiu.cinema.core

/** Device reports modelled on the published specs of the target devices (what MediaCodecList/AudioCapabilities return). */
object Fixtures {
    private val avc = VideoDecoder(CapabilityMapper.MIME_AVC, true, 4096, 2176, setOf("high"), 5.1)

    /** Fire TV Stick 4K (1st gen, AFTMM, Fire OS 7 / Android 9): HEVC Main10, VP9 P2, DV P5/P8, no AV1; DD+ Atmos */
    val fireTvStick4k = DeviceReport(
        manufacturer = "Amazon", model = "AFTMM", sdkInt = 28, fireTv = true, appVersion = "0.1.0",
        displayMaxWidth = 3840, displayMaxHeight = 2160,
        hdrTypes = setOf(HdrType.DOLBY_VISION, HdrType.HDR10, HdrType.HLG, HdrType.HDR10_PLUS),
        videoDecoders = listOf(
            avc,
            VideoDecoder(CapabilityMapper.MIME_HEVC, true, 4096, 2176, setOf("main", "main10"), 5.1),
            VideoDecoder(CapabilityMapper.MIME_VP9, true, 4096, 2176, setOf("p0", "p2")),
            VideoDecoder(CapabilityMapper.MIME_DV, true, 3840, 2160, setOf("p5", "p8")),
        ),
        passthrough = setOf(Passthrough.AC3, Passthrough.EAC3, Passthrough.EAC3_JOC),
        maxChannels = 8,
        audioDecoders = setOf("audio/ac3", "audio/eac3", "audio/opus", "audio/flac"),
        frameRateMatching = "display-mode",
    )

    /** NVIDIA Shield TV (2019, Android 11): DV P5/P8, HDR10, HLG, no HDR10+; TrueHD, DTS-HD MA bitstream */
    val shield = DeviceReport(
        manufacturer = "NVIDIA", model = "SHIELD Android TV", sdkInt = 30, fireTv = false, appVersion = "0.1.0",
        displayMaxWidth = 3840, displayMaxHeight = 2160,
        hdrTypes = setOf(HdrType.DOLBY_VISION, HdrType.HDR10, HdrType.HLG),
        videoDecoders = listOf(
            avc.copy(maxLevel = 5.2),
            VideoDecoder(CapabilityMapper.MIME_HEVC, true, 3840, 2160, setOf("main", "main10"), 5.1),
            VideoDecoder(CapabilityMapper.MIME_VP9, true, 3840, 2160, setOf("p0", "p2")),
            VideoDecoder(CapabilityMapper.MIME_DV, true, 3840, 2160, setOf("p5", "p8")),
            // software AV1 must not count
            VideoDecoder(CapabilityMapper.MIME_AV1, false, 3840, 2160, setOf("main8", "main10")),
        ),
        passthrough = setOf(Passthrough.AC3, Passthrough.EAC3, Passthrough.EAC3_JOC, Passthrough.DTS, Passthrough.DTS_HD, Passthrough.TRUEHD),
        maxChannels = 8,
        audioDecoders = setOf("audio/ac3", "audio/eac3", "audio/opus", "audio/flac"),
        tunneling = true,
        frameRateMatching = "surface",
    )

    /** Fire TV Cube (3rd gen, AFTGAZL, Fire OS 8 / Android 11) on Ethernet, connected to a 1080p SDR TV with stereo */
    val cubeOn1080pSdr = DeviceReport(
        manufacturer = "Amazon", model = "AFTGAZL", sdkInt = 30, fireTv = true, appVersion = "0.1.0",
        displayMaxWidth = 1920, displayMaxHeight = 1080,
        hdrTypes = emptySet(),
        videoDecoders = listOf(
            avc.copy(maxLevel = 5.2),
            VideoDecoder(CapabilityMapper.MIME_HEVC, true, 4096, 2176, setOf("main", "main10"), 6.1),
            VideoDecoder(CapabilityMapper.MIME_AV1, true, 4096, 2176, setOf("main8", "main10")),
            VideoDecoder(CapabilityMapper.MIME_VP9, true, 4096, 2176, setOf("p0", "p2")),
            VideoDecoder(CapabilityMapper.MIME_DV, true, 3840, 2160, setOf("p5", "p8")),
        ),
        passthrough = emptySet(),
        maxChannels = 2,
        audioDecoders = setOf("audio/ac3", "audio/eac3", "audio/opus", "audio/flac"),
        ethernet = true,
        frameRateMatching = "surface",
    )
}
