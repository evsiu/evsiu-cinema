// Thin client for the evsiu Cinema BFF (server/). Same rules as the web app's LiveSource: the session id travels in the
// x-evsiu-session header (never in URLs); media and images are same-server links (/api/stream/<token>/…, signed
// /api/img?…) that need no headers.
import Foundation

final class BFFClient {
    static let sessionHeader = "x-evsiu-session"

    let base: URL
    var session: String?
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
            if let e = try? JSONDecoder().decode(APIError.self, from: data) { throw e }
            throw APIError(error: "The server answered \(status).", code: nil)
        }
        return data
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

    func title(kind: String, id: String) async throws -> TitleDetail {
        try await get("/api/title/\(kind)/\(id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id)")
    }

    func play(titleId: String, episodeId: String?, restart: Bool) async throws -> PlaybackSession {
        var body: [String: Any] = ["caps": Caps.json()]
        if let episodeId { body["episodeId"] = episodeId }
        if restart { body["startSec"] = 0 }
        return try await post("/api/play/\(titleId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? titleId)", body)
    }

    /** start / progress (every 10 s) / pause / stop — Jellyfin resume points and the progress ledger follow from these */
    func report(_ s: PlaybackSession, positionSec: Double, event: String) async {
        let body: [String: Any] = ["itemId": s.itemId, "mediaSourceId": s.mediaSourceId, "playSessionId": s.playSessionId, "positionSec": positionSec, "event": event]
        _ = try? await request("/api/playback/report", method: "POST", body: body)
    }

    func request(titleId: String) async throws {
        _ = try await request("/api/request", method: "POST", body: ["titleId": titleId])
    }

    func status(titleId: String) async throws -> StatusResponse {
        try await get("/api/status/\(titleId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? titleId)")
    }
}
