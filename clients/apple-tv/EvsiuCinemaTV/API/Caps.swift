// What this Apple TV plays, in the web app's MediaCaps shape (shared/quality/caps.ts, class "apple"). Sent with every
// /api/play so the BFF builds the Jellyfin DeviceProfile: HEVC Main10 + Dolby Vision (profile 5 and 8) + HDR10 + HLG,
// E-AC-3 (incl. Atmos, output by tvOS as Dolby MAT), AC-3, AAC, FLAC, ALAC/LPCM; MP4/MOV/HLS only (AVPlayer can't
// open MKV — Jellyfin remuxes those to fMP4 HLS with the video copied).
//
// Not possible on tvOS: TrueHD and DTS of any kind (AVPlayer can neither decode nor bitstream them) — Jellyfin
// converts those tracks to E-AC-3 5.1; and passthrough — tvOS decodes everything itself.
import AVFoundation
import Foundation

enum Caps {
    /** Apple TV 4K (3rd generation, 2022, "AppleTV14,1") and later add HDR10+ */
    static var hdr10Plus: Bool {
        var info = utsname()
        uname(&info)
        let machine = Mirror(reflecting: info.machine).children.reduce(into: "") { s, e in
            if let v = e.value as? Int8, v != 0 { s.append(Character(UnicodeScalar(UInt8(v)))) }
        }
        guard machine.hasPrefix("AppleTV"), let major = Int(machine.dropFirst("AppleTV".count).split(separator: ",").first ?? "") else { return false }
        return major >= 14
    }

    static func json() -> [String: Any] {
        let hdr = AVPlayer.eligibleForHDRPlayback
        let modes = AVPlayer.availableHDRModes
        return [
            "cls": "apple",
            "video": [
                "h264": true, "hevc": true, "hevcMain10": true, "av1": false, "vp9": false,
                "maxWidth": 3840, "h264Level": 51, "hevcLevel": 153,
            ] as [String: Any],
            "hdr": [
                "hdr10": hdr && modes.contains(.hdr10),
                "hdr10plus": hdr && modes.contains(.hdr10) && hdr10Plus,
                "hlg": hdr && modes.contains(.hlg),
                "dv": hdr && modes.contains(.dolbyVision),
                "dvRequiresFallback": false,
            ] as [String: Any],
            "audio": [
                "aac": true, "opus": false, "flac": true, "ac3": true, "eac3": true, "eac3Atmos": true,
                "truehd": false, "dts": false, "maxChannels": 8, "ac4": false, "lpcm": true, "dtsHd": false,
            ] as [String: Any],
            "passthrough": false,
            "losslessBitstream": false,
            "nativeHls": true,
            "containers": ["mp4", "m4v", "mov"],
            "native": ["platform": "tvos", "appVersion": Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "dev"] as [String: Any],
        ]
    }
}
