import SwiftUI

/** Title page: backdrop, facts, Play, My List, episodes, more like this. A title that isn't here yet plays as soon as it is. */
struct TitleView: View {
    let summary: TitleSummary
    @EnvironmentObject var model: AppModel
    @State private var detail: TitleDetail?
    @State private var similar: [TitleSummary] = []
    @State private var error: String?
    @State private var season = 0
    @State private var listed = false
    @State private var playing: PlayRequest?
    @State private var preparing: String?
    @State private var waiting: Task<Void, Never>?

    var body: some View {
        ZStack(alignment: .bottomLeading) {
            ArtView(image: detail?.backdrop ?? summary.backdrop, client: model.client)
                .ignoresSafeArea()
                .overlay(LinearGradient(colors: [.clear, Tok.bg.opacity(0.9), Tok.bg], startPoint: .top, endPoint: .bottom).ignoresSafeArea())
            ScrollView(.vertical) {
                VStack(alignment: .leading, spacing: 28) {
                    Spacer(minLength: 380)
                    header
                    actions
                    if let seasons = detail?.seasons, !seasons.isEmpty {
                        EpisodesView(seasons: seasons, season: $season, client: model.client) { play(episode: $0) }
                    }
                    if !similar.isEmpty {
                        Text("You might also like").font(Tok.display(32)).foregroundStyle(Tok.ink1)
                        TitleGrid(titles: Array(similar.prefix(12)), client: model.client)
                    }
                }
                .padding(Tok.gutter)
            }
        }
        .fullScreenCover(item: $playing, onDismiss: { Task { await load() } }) { r in
            if let c = model.client { PlayerScreen(request: r, client: c) }
        }
        .task { await load() }
        .task {
            if let c = model.client { similar = (try? await c.similar(kind: summary.kind, id: summary.id)) ?? [] }
        }
        // its own page: Back leaves it, Up never runs into the tabs
        .toolbar(.hidden, for: .tabBar)
        .onDisappear { if playing == nil { waiting?.cancel() } }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(summary.title).font(Tok.display(64)).foregroundStyle(Tok.ink).accessibilityIdentifier("title-name")
            HStack(spacing: 16) {
                if let y = summary.year { Text(String(y)).font(Tok.ui(22)).foregroundStyle(Tok.ink2) }
                if let c = summary.cert { Text(c).font(Tok.uiBold(20)).foregroundStyle(Tok.ink2) }
                ForEach(detail?.badges ?? summary.badges ?? [], id: \.self) { b in
                    Text(b).font(Tok.uiBold(18)).foregroundStyle(Tok.ink2)
                        .padding(.horizontal, 8).padding(.vertical, 2)
                        .overlay(RoundedRectangle(cornerRadius: 4).stroke(Tok.ink3, lineWidth: 1))
                }
            }
            if let o = detail?.overview ?? summary.overview {
                Text(o).font(Tok.ui(26)).foregroundStyle(Tok.ink1).lineLimit(3).frame(maxWidth: 1100, alignment: .leading)
            }
            if let error { Text(error).font(Tok.ui(22)).foregroundStyle(Tok.err) }
            if let preparing { Text(preparing).font(Tok.ui(22)).foregroundStyle(Tok.wait) }
        }
    }

    private var actions: some View {
        let resume = (detail?.user?.positionSec ?? 0) > 5
        return HStack(spacing: 24) {
            if preparing != nil {
                Button("Cancel") { stopWaiting() }
            } else if (detail?.availability ?? summary.availability).state != "unavailable" {
                Button(resume ? "Resume" : "Play") { playMain(restart: false) }
                if resume { Button("Start over") { playMain(restart: true) } }
            }
            Button { toggleList() } label: { Label("My List", systemImage: listed ? "checkmark" : "plus") }
        }
        .font(Tok.uiBold(26))
        .frame(maxWidth: .infinity, alignment: .leading)
        .focusSection()
    }

    private func load() async {
        guard let c = model.client else { return }
        do {
            let d = try await c.title(kind: summary.kind, id: summary.id)
            let first = detail == nil
            detail = d
            listed = d.user?.inMyList ?? false
            if first, let next = d.nextEpisodeId, let i = d.seasons?.firstIndex(where: { s in s.episodes.contains { $0.id == next } }) { season = i }
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func toggleList() {
        guard let c = model.client else { return }
        let on = !listed
        listed = on
        Task {
            do { try await c.setMyList(titleId: summary.id, on: on) } catch {
                listed = !on
                self.error = error.localizedDescription
            }
        }
    }

    // MARK: - Play

    private func playMain(restart: Bool) {
        let episodes = detail?.seasons?.flatMap(\.episodes) ?? []
        if let ep = episodes.first(where: { $0.id == detail?.nextEpisodeId }) ?? episodes.first {
            play(episode: ep, restart: restart)
        } else if (detail?.availability ?? summary.availability).playable {
            playing = PlayRequest(titleId: summary.id, restart: restart)
        } else {
            wait(for: nil)
        }
    }

    private func play(episode ep: Episode, restart: Bool = false) {
        if ep.availability.playable {
            playing = PlayRequest(titleId: summary.id, episodeId: ep.id, restart: restart)
        } else {
            wait(for: ep)
        }
    }

    private func stopWaiting() {
        waiting?.cancel()
        waiting = nil
        preparing = nil
    }

    /** ask the server for it, follow how far it is, and play it the moment it is ready */
    private func wait(for ep: Episode?) {
        guard let c = model.client else { return }
        stopWaiting()
        error = nil
        preparing = "Getting it ready…"
        waiting = Task {
            do {
                let id = try await c.getReady(titleId: summary.id, season: ep?.season, number: ep?.number, episodeId: ep?.id) { preparing = $0 }
                await load()
                preparing = nil
                playing = PlayRequest(titleId: summary.id, episodeId: id)
            } catch is CancellationError {
                return
            } catch {
                if Task.isCancelled { return }
                self.error = error.localizedDescription
                preparing = nil
            }
        }
    }
}

private struct EpisodesView: View {
    let seasons: [Season]
    @Binding var season: Int
    let client: BFFClient?
    let play: (Episode) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            HStack(spacing: 16) {
                ForEach(Array(seasons.enumerated()), id: \.offset) { i, s in
                    Button(s.name) { season = i }
                        .font(Tok.uiBold(22))
                        .opacity(i == season ? 1 : 0.6)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .focusSection()
            ScrollView(.horizontal) {
                LazyHStack(spacing: 36) {
                    ForEach(seasons[min(season, seasons.count - 1)].episodes) { ep in
                        Button { play(ep) } label: {
                            VStack(alignment: .leading, spacing: 8) {
                                ArtView(image: ep.still, client: client, label: "E\(ep.number)")
                                    .frame(width: 400, height: 225)
                                    .clipShape(RoundedRectangle(cornerRadius: Tok.radius, style: .continuous))
                                    .overlay(alignment: .bottomLeading) {
                                        if let p = ep.user?.progress, p > 0, p < 1 { Capsule().fill(Tok.ink).frame(width: 376 * CGFloat(p), height: 6).padding(12) }
                                    }
                                Text("\(ep.number). \(ep.title)").font(Tok.uiBold(22)).foregroundStyle(Tok.ink1).lineLimit(1).frame(width: 400, alignment: .leading)
                            }
                        }
                        .buttonStyle(.card)
                        .accessibilityLabel("\(ep.number). \(ep.title)")
                    }
                }
                .padding(.vertical, 24)
            }
            .scrollClipDisabled()
        }
    }
}
