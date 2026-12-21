// Thin client for the evsiu Media BFF (server/). Same rules as the web app's LiveSource: the session id travels in the
// x-evsiu-session header (never in URLs); media and images are same-server links (/api/stream/<token>/…, signed
// /api/img?…) that need no headers.
import Foundation

final class BFFClient {
    static let sessionHeader = "x-evsiu-session"

    let base: URL
    var session: String?
    /** the server no longer knows this sign-in: back to Who's watching */
    var onSignedOut: (() -> Void)?
    private let http: URLSession

    init(base: URL, session: String? = nil) {
        self.base = base
        self.session = session
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = 20
        cfg.waitsForConnectivity = false
        http = URLSession(configuration: cfg)
    }

    /** an absolute URL for a BFF path or an already-absolute link */
    func url(_ pathOrURL: String) -> URL? {
        if pathOrURL.hasPrefix("http://") || pathOrURL.hasPrefix("https://") { return URL(string: pathOrURL) }
        return URL(string: pathOrURL, relativeTo: base)?.absoluteURL
    }

    private func request(_ path: String, method: String = "GET", body: [String: Any]? = nil) async throws -> Data {
        guard let u = url(path) else { throw URLError(.badURL) }
        var req = URLRequest(url: u)
        req.httpMethod = method
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        if let s = session { req.setValue(s, forHTTPHeaderField: Self.sessionHeader) }
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, resp) = try await http.data(for: req)
        let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            if status == 401, session != nil { await MainActor.run { self.onSignedOut?() } }
            var e = (try? JSONDecoder().decode(APIError.self, from: data)) ?? APIError(error: "The server answered \(status).", code: nil)
            e.status = status
            throw e
        }
        return data
    }

    private static func escape(_ s: String) -> String {
        s.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-._~"))) ?? s
    }

    private func get<T: Decodable>(_ path: String) async throws -> T {
        try JSONDecoder().decode(T.self, from: try await request(path))
    }

    private func post<T: Decodable>(_ path: String, _ body: [String: Any]) async throws -> T {
        try JSONDecoder().decode(T.self, from: try await request(path, method: "POST", body: body))
    }

    // MARK: - endpoints (shared/api.ts)

    func config() async throws -> ConfigResponse { try await get("/api/config") }
    func profiles() async throws -> [Profile] { try await get("/api/profiles") }

    func login(profileId: String, pin: String?) async throws -> LoginResponse {
        var body: [String: Any] = ["profileId": profileId]
        if let pin, !pin.isEmpty { body["pin"] = pin }
        let r: LoginResponse = try await post("/api/login", body)
        session = r.session
        return r
    }

    func home() async throws -> HomeData { try await get("/api/home") }

    /** the Movies ("movie") or Shows ("show") page */
    func kindHome(_ kind: String) async throws -> HomeData { try await get("/api/home/\(kind)") }

    func search(_ q: String, page: Int) async throws -> SearchPage {
        try await get("/api/search/page?q=\(Self.escape(q))&page=\(page)&pageSize=60")
    }

    func myList() async throws -> [TitleSummary] { try await get("/api/mylist") }

    func setMyList(titleId: String, on: Bool) async throws {
        _ = try await request("/api/mylist", method: "POST", body: ["titleId": titleId, "on": on])
    }

    /** the channels with what is on now and next */
    func live() async throws -> [LiveChannel] { try await get("/api/live?hours=3") }

    func scoreboard(league: String, day: String) async throws -> Scoreboard { try await get("/api/sports/scoreboard?league=\(Self.escape(league))&date=\(day)") }

    /** the sports library: what is on, coming up and recorded */
    func sports() async throws -> [SportsEvent] { try await get("/api/sports") }

    func settings() async throws -> ProfileSettings? { try await (get("/api/settings") as SettingsAnswer).settings }

    func setFavorite(channelId: String, on: Bool) async throws {
        _ = try await request("/api/live/favorite", method: "POST", body: ["channelId": channelId, "on": on])
    }

    func title(kind: String, id: String) async throws -> TitleDetail {
        try await get("/api/title/\(kind)/\(Self.escape(id))")
    }

    func similar(kind: String, id: String) async throws -> [TitleSummary] {
        try await get("/api/title/\(kind)/\(Self.escape(id))/similar")
    }

    /** `startSec` nil = where this profile left off */
    func play(titleId: String, episodeId: String?, startSec: Double?, audioIndex: Int? = nil, burnSubtitle: Int? = nil, quality: Quality = .auto) async throws -> PlaybackSession {
        var caps = Caps.json()
        // 'orig' = the title's original language, the app's default on every device
        var body: [String: Any] = ["audioLang": "orig"]
        if let step = quality.step {
            if var video = caps["video"] as? [String: Any] {
                video["maxWidth"] = min(video["maxWidth"] as? Int ?? step.width, step.width)
                caps["video"] = video
            }
            body["maxBitrateMbps"] = step.mbps
            body["qualityCap"] = ["maxHeight": step.height, "maxMbps": step.mbps] as [String: Any]
        } else if quality == .original {
            body["original"] = true
        }
        body["caps"] = caps
        if let episodeId { body["episodeId"] = episodeId }
        if let startSec { body["startSec"] = startSec }
        if let audioIndex { body["audioIndex"] = audioIndex }
        if let burnSubtitle {
            body["subtitleIndex"] = burnSubtitle
            body["burnInSubtitles"] = true
        }
        return try await post("/api/play/\(Self.escape(titleId))", body)
    }

    /** start / progress (every 10 s) / pause / stop: resume points and the progress ledger follow from these */
    func report(_ s: PlaybackSession, positionSec: Double, event: String) async {
        let now = Int(Date().timeIntervalSince1970 * 1000)
        var body: [String: Any] = [
            "itemId": s.itemId, "mediaSourceId": s.mediaSourceId, "playSessionId": s.playSessionId,
            "positionSec": positionSec, "event": event, "at": now, "sentAt": now,
        ]
        if s.durationSec > 0 { body["durationSec"] = s.durationSec }
        _ = try? await request("/api/playback/report", method: "POST", body: body)
    }

    /** what went wrong, so the server can stop offering a copy or a stream that fails */
    func fault(_ s: PlaybackSession, detail: String, positionSec: Double) async {
        _ = try? await request("/api/playback/fault", method: "POST", body: ["playSessionId": s.playSessionId, "kind": "network", "detail": String(detail.prefix(160)), "positionSec": positionSec])
    }

    /** a subtitle file (WebVTT) */
    func text(_ path: String) async throws -> String {
        String(decoding: try await request(path), as: UTF8.self)
    }

    /** make a title ready to play; `episodeId` for one episode that isn't here yet */
    func request(titleId: String, episodeId: String? = nil) async throws {
        var body: [String: Any] = ["titleId": titleId]
        if let episodeId { body["episodeId"] = episodeId }
        _ = try await request("/api/request", method: "POST", body: body)
    }

    func status(titleId: String, episodeId: String? = nil) async throws -> StatusResponse {
        try await get("/api/status/\(Self.escape(titleId))?heal=1\(episodeId.map { "&episode=" + Self.escape($0) } ?? "")")
    }

    /**
     * Ask the server for a title (or one episode) that isn't here yet and follow it until it is: `say` gets its own words for how far it is.
     * Answers the episode's id once it has arrived (it has a new one by then), nil for a film.
     */
    func getReady(titleId: String, season: Int? = nil, number: Int? = nil, episodeId: String? = nil, say: @MainActor (String) -> Void) async throws -> String? {
        let wanted = episodeId.flatMap { Self.notHere($0) ? $0 : nil }
        try await request(titleId: titleId, episodeId: wanted)
        var pause: UInt64 = 2
        var missed = 0
        while true {
            try Task.checkCancellation()
            do {
                let st = try await status(titleId: titleId, episodeId: wanted)
                missed = 0
                if st.event.step == "failed" { throw APIError(error: st.event.message, code: "failed") }
                if st.event.step == "ready" { break }
                await say(st.event.message)
            } catch let e as URLError where e.code != .cancelled {
                // the server is restarting or the Wi-Fi blinked: it keeps going, so do we
                missed += 1
                if missed > 20 { throw e }
            }
            try await Task.sleep(nanoseconds: pause * 1_000_000_000)
            pause = min(8, pause + 1)
        }
        guard let season, let number else { return episodeId }
        let d = try await title(kind: "show", id: titleId)
        return d.seasons?.flatMap(\.episodes).first { $0.season == season && $0.number == number }?.id ?? episodeId
    }

    /** an episode known only from the listings: the server has no file for it yet */
    static func notHere(_ episodeId: String) -> Bool { episodeId.hasPrefix("tmdbep-") }

    /** season and number out of "tmdbep-<show>-<season>-<number>" */
    static func numbers(_ episodeId: String) -> (season: Int, number: Int)? {
        let p = episodeId.split(separator: "-").compactMap { Int($0) }
        return p.count >= 3 ? (p[p.count - 2], p[p.count - 1]) : nil
    }
}
