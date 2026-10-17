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

struct APIError: Decodable, Error, LocalizedError {
    let error: String
    let code: String?
    var errorDescription: String? { error }
}
