// Sports answers (shared/sports.ts) and the small rules the web app applies to them.
import Foundation

struct SportSide: Decodable, Hashable {
    let name: String
    let short: String
    let logo: String?
    let score: String?
    let winner: Bool?
}

struct SportGame: Decodable, Identifiable, Hashable {
    let id: String
    let name: String
    let start: String
    /** pre · in · post */
    let state: String
    let detail: String
    let broadcast: String?
    /** away, home */
    let sides: [SportSide]?

    func status(hide: Bool) -> String {
        if state == "in", hide { return "Live" }
        if state == "post", hide { return "Final" }
        guard state == "pre", let d = Self.date(start) else { return detail }
        return d.formatted(date: .omitted, time: .shortened)
    }

    func spoken(hide: Bool) -> String {
        guard let sides, sides.count == 2 else { return "\(name), \(status(hide: hide))" }
        let line = sides.map { s in state == "pre" || hide ? s.name : "\(s.name) \(s.score ?? "")" }.joined(separator: " at ")
        return "\(line), \(status(hide: hide))"
    }

    /** the channel that carries it: the first network named by the feed that is one of ours (shared/sports.ts channelForBroadcast) */
    func carrier(in channels: [LiveChannel]) -> LiveChannel? {
        func norm(_ s: String) -> String { String(s.lowercased().unicodeScalars.filter { CharacterSet.alphanumerics.contains($0) && $0.isASCII }) }
        let nets = (broadcast ?? "").replacingOccurrences(of: " and ", with: ",").split(whereSeparator: { ",/&".contains($0) }).map { norm(String($0)) }.filter { $0.count >= 3 }
        for net in nets {
            let other: (LiveChannel) -> Bool = { ["news", "deportes"].contains(where: $0.name.lowercased().contains) }
            let plus: (LiveChannel) -> Bool = { $0.name.lowercased().contains("plus") || $0.name.contains("+") }
            if let hit = channels.first(where: { norm($0.name) == net })
                ?? channels.first(where: { norm($0.name).hasPrefix(net) && !other($0) && !plus($0) })
                ?? channels.first(where: { norm($0.name).contains(net) && !other($0) }) { return hit }
        }
        return nil
    }

    /** "2026-12-21T18:00Z" (the feed leaves out the seconds) or with seconds */
    static func date(_ s: String) -> Date? {
        let f = ISO8601DateFormatter()
        if let d = f.date(from: s) { return d }
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: s) { return d }
        let short = DateFormatter()
        short.locale = Locale(identifier: "en_US_POSIX")
        short.timeZone = TimeZone(identifier: "UTC")
        short.dateFormat = "yyyy-MM-dd'T'HH:mm'Z'"
        return short.date(from: s)
    }
}

struct Scoreboard: Decodable {
    let league: String
    let games: [SportGame]
}

struct SportsEvent: Decodable, Identifiable, Hashable {
    let id: String
    let title: String
    /** live · upcoming · replay */
    let status: String
    let art: ImageRef
    let availability: Availability
    let titleId: String?
}

/** the parts of the profile's settings this app follows */
struct ProfileSettings: Decodable {
    let spoilerFree: Bool?
    /** "nba:30" */
    let favoriteTeams: [String]?
}

struct SettingsAnswer: Decodable {
    let settings: ProfileSettings?
}

enum League {
    /** the head-to-head leagues (they have scores), in the web app's order */
    private static let names: [(String, String)] = [
        ("nfl", "NFL"), ("nba", "NBA"), ("mlb", "MLB"), ("nhl", "NHL"), ("eng.1", "Premier League"), ("usa.1", "MLS"), ("esp.1", "La Liga"),
        ("ger.1", "Bundesliga"), ("ita.1", "Serie A"), ("fra.1", "Ligue 1"), ("uefa.champions", "Champions League"), ("uefa.europa", "Europa League"),
        ("mex.1", "Liga MX"), ("267979", "Premiership"), ("180659", "Six Nations"), ("164205", "Rugby World Cup"), ("3", "NRL"), ("wnba", "WNBA"),
        ("college-football", "College Football"), ("mens-college-basketball", "College Hoops"), ("womens-college-basketball", "Women’s Hoops"),
    ]

    static func name(_ id: String) -> String { names.first { $0.0 == id }?.1 ?? id.uppercased() }

    /** followed teams' leagues first, then the big ones, six in all (web/src/pages/sportsLive.tsx aroundLeagues) */
    static func around(_ teams: [String]) -> [String] {
        var out: [String] = []
        for id in teams.map({ String($0.prefix { $0 != ":" }) }) + ["nfl", "nba", "mlb", "nhl", "eng.1", "usa.1"] where !out.contains(id) && names.contains(where: { $0.0 == id }) {
            out.append(id)
        }
        return Array(out.prefix(6))
    }
}
