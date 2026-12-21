// Codable subsets of the BFF contract (shared/api.ts, shared/types.ts). Unknown fields are ignored, optional ones
// default, so the BFF can grow without breaking this client.
import Foundation

struct ConfigResponse: Decodable {
    let mode: String
    let serverName: String?
    let version: String?
    let via: String?
    let streaming: Bool?
}

struct Profile: Decodable, Identifiable, Hashable {
    let id: String
    let name: String
    let isAdmin: Bool?
    let isKids: Bool?
    let hasPin: Bool
    let image: ImageRef?
}

struct LoginResponse: Decodable {
    let session: String
    let profile: Profile
}

/** `{ kind: 'url', url }` from the BFF (signed /api/img links) or `{ kind: 'proc', label, … }` (mock art). */
enum ImageRef: Decodable, Hashable {
    case url(String)
    case proc(label: String, seed: String)

    private enum CodingKeys: String, CodingKey { case kind, url, label, seed }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try c.decodeIfPresent(String.self, forKey: .kind) ?? "proc"
        if kind == "url", let u = try c.decodeIfPresent(String.self, forKey: .url) {
            self = .url(u)
        } else {
            self = .proc(label: try c.decodeIfPresent(String.self, forKey: .label) ?? "", seed: try c.decodeIfPresent(String.self, forKey: .seed) ?? "")
        }
    }
}

struct Availability: Decodable, Hashable {
    let state: String
    let progress: Double?
    let note: String?

    var playable: Bool { state == "ready" || state == "partial" }
}

struct UserState: Decodable, Hashable {
    let progress: Double?
    let positionSec: Double?
    let played: Bool?
    let inMyList: Bool?
}

struct TitleSummary: Decodable, Identifiable, Hashable {
    let id: String
    let kind: String
    let title: String
    let year: Int?
    let overview: String?
    let poster: ImageRef?
    let backdrop: ImageRef?
    let availability: Availability
    let badges: [String]?
    let user: UserState?
    let cert: String?
    let runtimeMin: Int?
}

struct Episode: Decodable, Identifiable, Hashable {
    let id: String
    let season: Int
    let number: Int
    let title: String
    let overview: String?
    let runtimeMin: Int?
    let still: ImageRef?
    let availability: Availability
    let user: UserState?
}

struct Season: Decodable, Hashable {
    let number: Int
    let name: String
    let episodes: [Episode]
}

struct TitleDetail: Decodable {
    let id: String
    let kind: String
    let title: String
    let year: Int?
    let overview: String?
    let tagline: String?
    let backdrop: ImageRef?
    let poster: ImageRef?
    let availability: Availability
    let badges: [String]?
    let user: UserState?
    let seasons: [Season]?
    let nextEpisodeId: String?
}

struct RowItem: Decodable, Hashable {
    let title: TitleSummary
    let episode: Episode?
    let caption: String?
}

struct Row: Decodable, Identifiable {
    let id: String
    let title: String
    let layout: String
    let items: [RowItem]
    /** a season row: shown only on these days (YYYY-MM-DD) */
    let seasonDays: [String]?
}

struct HomeData: Decodable {
    let hero: [TitleSummary]
    let rows: [Row]
}

struct Track: Decodable, Hashable {
    let index: Int
    let label: String
    let language: String
    let codec: String?
    let url: String?
    let format: String?
    /** another track of the same language and kind is the one to offer */
    let dup: Bool?
    let isDefault: Bool?
}

struct MediaSegment: Decodable, Hashable {
    let type: String
    let startSec: Double
    let endSec: Double
}

struct QualityPath: Decodable {
    let decision: String
    let line: String
    let why: [String]
}

struct NextUp: Decodable {
    let titleId: String
    let episodeId: String
    let label: String
}

struct PlaybackSession: Decodable {
    let itemId: String
    let titleId: String
    let playSessionId: String
    let mediaSourceId: String
    let url: String
    let `protocol`: String
    let startSec: Double
    let durationSec: Double
    let title: String
    let subtitle: String?
    let segments: [MediaSegment]
    let subtitleTracks: [Track]
    let audioTracks: [Track]
    let quality: String
    let qualityPath: QualityPath?
    let next: NextUp?
    let ephemeral: Bool?
    let audioChoice: AudioChoice?
    let live: LiveMark?

    /** the audio track that plays */
    var audioIndex: Int? { audioChoice?.index ?? audioTracks.first { $0.isDefault == true }?.index ?? audioTracks.first?.index }
}

struct AudioChoice: Decodable {
    let index: Int
}

/** present on a live channel's session */
struct LiveMark: Decodable {
    let channelId: String
}

struct StatusResponse: Decodable {
    let availability: Availability
    let event: PrepareEvent
}

struct PrepareEvent: Decodable {
    let step: String
    let progress: Double
    let message: String
}

struct SearchPage: Decodable {
    let total: Int
    let hasMore: Bool
    let items: [TitleSummary]
    let didYouMean: String?
}

struct LiveProgram: Decodable, Hashable {
    let id: String
    let title: String
    /** ISO 8601 in UTC: they compare as text */
    let start: String
    let end: String
    let episode: String?
    let isSports: Bool?
}

struct LiveChannel: Decodable, Identifiable, Hashable {
    let id: String
    let number: String
    let name: String
    let logo: ImageRef?
    let group: String?
    let dead: Bool
    /** re-stream that needs the VPN, and the VPN is off: it won't play */
    let blocked: Bool
    var favorite: Bool
    let programs: [LiveProgram]

    private enum CodingKeys: String, CodingKey { case id, number, name, logo, group, dead, vpn, favorite, programs }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        // "7.1" for an antenna channel, 1004 for a streaming one
        if let n = try? c.decode(Int.self, forKey: .number) {
            number = String(n)
        } else {
            number = (try? c.decode(String.self, forKey: .number)) ?? ""
        }
        name = try c.decode(String.self, forKey: .name)
        logo = try c.decodeIfPresent(ImageRef.self, forKey: .logo)
        group = try c.decodeIfPresent(String.self, forKey: .group)
        dead = try c.decodeIfPresent(Bool.self, forKey: .dead) ?? false
        blocked = try c.decodeIfPresent(String.self, forKey: .vpn) == "off"
        favorite = try c.decodeIfPresent(Bool.self, forKey: .favorite) ?? false
        programs = try c.decodeIfPresent([LiveProgram].self, forKey: .programs) ?? []
    }

    func program(at iso: String) -> LiveProgram? { programs.first { $0.start <= iso && iso < $0.end } }

    /** a sports channel, or one showing sports right now */
    func isSports(at iso: String) -> Bool { group?.lowercased().contains("sport") == true || program(at: iso)?.isSports == true }
}

struct APIError: Decodable, Error, LocalizedError {
    let error: String
    let code: String?
    var status: Int?

    private enum CodingKeys: String, CodingKey { case error, code }

    init(error: String, code: String?, status: Int? = nil) {
        self.error = error
        self.code = code
        self.status = status
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        error = try c.decode(String.self, forKey: .error)
        code = try? c.decodeIfPresent(String.self, forKey: .code)
    }

    var errorDescription: String? { error }
}
