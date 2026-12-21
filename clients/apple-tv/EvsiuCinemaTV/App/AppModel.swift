// App state: which server, which profile session. The server address is chosen on first run like the Samsung/LG
// packages: it must be the home-network address (the BFF refuses video through the Cloudflare tunnel).
import Foundation
import SwiftUI

@MainActor
final class AppModel: ObservableObject {
    enum Screen { case setup, profiles, home }

    @Published var screen: Screen = .setup
    @Published var profile: Profile?
    @Published private(set) var client: BFFClient?

    private let defaults = UserDefaults.standard

    init() {
        if let s = defaults.string(forKey: "server"), let u = URL(string: s) {
            use(BFFClient(base: u))
        }
    }

    /** "192.168.1.20:8095" → http://192.168.1.20:8095 ; bare dotted names → https:// */
    static func normalize(_ input: String) -> URL? {
        var s = input.trimmingCharacters(in: .whitespacesAndNewlines)
        while s.hasSuffix("/") { s.removeLast() }
        if s.isEmpty || s.contains(" ") { return nil }
        if !s.lowercased().hasPrefix("http://") && !s.lowercased().hasPrefix("https://") {
            let host = s.split(separator: ":").first.map(String.init) ?? s
            let lan = host.split(separator: ".").count == 4 && host.split(separator: ".").allSatisfy { Int($0) != nil } || !host.contains(".") || host.hasSuffix(".local") || host.hasSuffix(".lan")
            s = (lan ? "http://" : "https://") + s
        }
        guard let u = URL(string: s), u.host != nil else { return nil }
        return u
    }

    /** checks /api/config: live mode, not via the tunnel */
    func connect(_ input: String) async -> String? {
        guard let base = Self.normalize(input) else { return "That doesn’t look like an address. Try http://192.168.1.20:8095." }
        let c = BFFClient(base: base)
        do {
            let cfg = try await c.config()
            if cfg.mode != "live" { return "That server runs in demo mode (MODE=mock)." }
            if cfg.via == "tunnel" || cfg.streaming == false {
                return "This address goes through the Cloudflare tunnel, so video can’t stream. Use the home-network address."
            }
        } catch {
            return "No evsiu Media server answered at that address."
        }
        defaults.set(base.absoluteString, forKey: "server")
        use(c)
        return nil
    }

    private func use(_ c: BFFClient) {
        c.onSignedOut = { [weak self] in self?.switchProfile() }
        client = c
        screen = .profiles
    }

    func signedIn(_ p: Profile) {
        profile = p
        screen = .home
    }

    func switchProfile() {
        profile = nil
        client?.session = nil
        screen = .profiles
    }

    func changeServer() {
        defaults.removeObject(forKey: "server")
        client = nil
        profile = nil
        screen = .setup
    }
}
