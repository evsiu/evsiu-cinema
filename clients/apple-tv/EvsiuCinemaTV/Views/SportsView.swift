import SwiftUI

/** Sports: today's games in the leagues this profile follows and the big ones, what the sports channels are showing, and replays.
 *  A game plays on the channel that carries it. Scores follow the profile's "Scores" setting (hidden until shown). */
struct SportsView: View {
    @EnvironmentObject var model: AppModel
    @State private var boards: [Scoreboard] = []
    @State private var channels: [LiveChannel] = []
    @State private var replays: [SportsEvent] = []
    @State private var settings: ProfileSettings?
    @State private var revealed = false
    @State private var loaded = false
    @State private var playing: PlayRequest?

    /** hidden is the app's default until the profile says otherwise */
    private var hide: Bool { !revealed && (settings?.spoilerFree ?? true) }
    private var live: Bool { boards.contains { $0.games.contains { $0.state == "in" } } }

    var body: some View {
        let now = LiveView.iso()
        let onNow = channels.filter { $0.isSports(at: now) }
        ScrollView(.vertical) {
            LazyVStack(alignment: .leading, spacing: 40) {
                if hide, !boards.isEmpty {
                    Button("Show scores") { revealed = true }.font(Tok.uiBold(24)).focusSection()
                }
                ForEach(boards, id: \.league) { b in
                    section(League.name(b.league)) {
                        ForEach(b.games) { g in game(g, at: now) }
                    }
                }
                if !onNow.isEmpty {
                    section("On now") {
                        ForEach(onNow) { ch in
                            Button { playing = PlayRequest(titleId: ch.id) } label: { ChannelTile(channel: ch, now: ch.program(at: now), client: model.client) }
                                .buttonStyle(.card)
                                .accessibilityLabel([ch.number, ch.name, ch.program(at: now)?.title].compactMap { $0 }.joined(separator: ", "))
                        }
                    }
                }
                if !replays.isEmpty {
                    section("Replays") {
                        ForEach(replays) { e in
                            Button { playing = PlayRequest(titleId: e.titleId ?? e.id) } label: { ReplayCard(event: e, client: model.client) }
                                .buttonStyle(.card)
                                .accessibilityLabel(e.title)
                        }
                    }
                }
                if loaded, boards.isEmpty, onNow.isEmpty, replays.isEmpty {
                    Text("No games today").font(Tok.display(36)).foregroundStyle(Tok.ink2)
                }
            }
            .padding(.horizontal, Tok.gutter)
            .padding(.vertical, 40)
        }
        .scrollClipDisabled()
        .fullScreenCover(item: $playing) { r in
            if let c = model.client { PlayerScreen(request: r, client: c) }
        }
        .task {
            // scores move while a game is on: the web app's pace (shared/sports.ts LIVE_REFRESH_MS); the rest once a minute
            var round = 0
            while !Task.isCancelled {
                if round % 8 == 0 { await loadRest() }
                if live || round % 8 == 0 { await loadScores() }
                loaded = true
                round += 1
                try? await Task.sleep(nanoseconds: 7_500_000_000)
            }
        }
    }

    private func section(_ title: String, @ViewBuilder _ tiles: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(title).font(Tok.display(32)).foregroundStyle(Tok.ink1)
            ScrollView(.horizontal) {
                LazyHStack(spacing: 40) { tiles() }.padding(.vertical, 24)
            }
            .scrollClipDisabled()
        }
        .focusSection()
    }

    private func game(_ g: SportGame, at now: String) -> some View {
        let carrier = g.state == "post" ? nil : g.carrier(in: channels)
        return Button {
            if let carrier, g.state == "in" { playing = PlayRequest(titleId: carrier.id) }
        } label: {
            GameCard(game: g, carrier: carrier, hide: hide, client: model.client)
        }
        .buttonStyle(.card)
        .accessibilityLabel(g.spoken(hide: hide))
    }

    private func loadScores() async {
        guard let c = model.client else { return }
        let ids = League.around(settings?.favoriteTeams ?? [])
        let day = Self.day()
        let read = await withTaskGroup(of: Scoreboard?.self) { group in
            for id in ids { group.addTask { try? await c.scoreboard(league: id, day: day) } }
            var all: [String: Scoreboard] = [:]
            for await b in group { if let b { all[b.league] = b } }
            return all
        }
        // a league that didn't answer this time keeps its last scores
        let kept = Dictionary(boards.map { ($0.league, $0) }, uniquingKeysWith: { a, _ in a })
        boards = ids.compactMap { read[$0] ?? kept[$0] }.filter { !$0.games.isEmpty }
    }

    private func loadRest() async {
        guard let c = model.client else { return }
        if let s = try? await c.settings() { settings = s }
        if let l = try? await c.live() { channels = l.filter { !$0.dead && !$0.blocked } }
        if let e = try? await c.sports() { replays = e.filter { $0.status == "replay" && $0.availability.playable } }
    }

    private static func day() -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        return f.string(from: Date())
    }
}

private struct GameCard: View {
    let game: SportGame
    let carrier: LiveChannel?
    let hide: Bool
    let client: BFFClient?

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 10) {
                if game.state == "in" { Circle().fill(Tok.err).frame(width: 12, height: 12) }
                Text(game.status(hide: hide)).font(Tok.uiBold(20)).foregroundStyle(game.state == "in" ? Tok.ink : Tok.ink2).lineLimit(1)
                Spacer()
                if let net = carrier?.name ?? game.broadcast { Text(net).font(Tok.ui(18)).foregroundStyle(Tok.ink2).lineLimit(1) }
            }
            if let sides = game.sides {
                ForEach(Array(sides.enumerated()), id: \.offset) { _, s in
                    HStack(spacing: 16) {
                        ArtView(image: s.logo.map { .url($0) }, client: client, label: s.short, fit: true).frame(width: 52, height: 52)
                        Text(s.name).font(Tok.uiBold(24)).foregroundStyle(Tok.ink1).lineLimit(1)
                        Spacer()
                        if game.state != "pre", !hide {
                            Text(s.score ?? "").font(Tok.display(34)).foregroundStyle(game.state == "post" && s.winner != true ? Tok.ink2 : Tok.ink)
                        }
                    }
                }
            } else {
                Text(game.name).font(Tok.uiBold(26)).foregroundStyle(Tok.ink1).lineLimit(2)
            }
        }
        .padding(24)
        .frame(width: 480, height: 220, alignment: .topLeading)
        .background(Tok.surface)
        .clipShape(RoundedRectangle(cornerRadius: Tok.radius, style: .continuous))
    }
}

private struct ReplayCard: View {
    let event: SportsEvent
    let client: BFFClient?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ArtView(image: event.art, client: client, label: event.title)
                .frame(width: 400, height: 225)
                .clipShape(RoundedRectangle(cornerRadius: Tok.radius, style: .continuous))
            Text(event.title).font(Tok.uiBold(22)).foregroundStyle(Tok.ink1).lineLimit(1).frame(width: 400, alignment: .leading)
        }
    }
}
