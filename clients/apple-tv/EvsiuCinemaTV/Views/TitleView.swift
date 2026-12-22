import SwiftUI

/** Title page: backdrop, meta, Play/Resume (or Request when the title is On demand), episodes for shows. */
struct TitleView: View {
    let summary: TitleSummary
    @EnvironmentObject var model: AppModel
    @State private var detail: TitleDetail?
    @State private var error: String?
    @State private var season = 0
    @State private var playing: PlayRequest?
    @State private var preparing: String?

    struct PlayRequest: Identifiable {
        let id = UUID()
        let titleId: String
        let episodeId: String?
        let restart: Bool
    }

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
                        EpisodesView(seasons: seasons, season: $season, client: model.client) { ep in
                            playing = PlayRequest(titleId: summary.id, episodeId: ep.id, restart: false)
                        }
                    }
                }
                .padding(Tok.gutter)
            }
        }
        .fullScreenCover(item: $playing) { req in
            PlayerScreen(titleId: req.titleId, episodeId: req.episodeId, restart: req.restart)
                .environmentObject(model)
        }
        .task { await load() }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(summary.title).font(Tok.display(64)).foregroundStyle(Tok.ink)
            HStack(spacing: 16) {
                AvailabilityBadge(availability: detail?.availability ?? summary.availability)
                if let y = summary.year { Text(String(y)).font(Tok.ui(22)).foregroundStyle(Tok.ink2) }
                if let c = summary.cert { Text(c).font(Tok.uiBold(20)).foregroundStyle(Tok.ink2) }
                ForEach(summary.badges ?? [], id: \.self) { b in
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

    @ViewBuilder
    private var actions: some View {
        let av = detail?.availability ?? summary.availability
        HStack(spacing: 24) {
            if av.playable {
                let resume = (detail?.user?.positionSec ?? 0) > 5
                Button(resume ? "Resume" : "Play") {
                    playing = PlayRequest(titleId: summary.id, episodeId: detail?.nextEpisodeId, restart: false)
                }
                if resume {
                    Button("Start over") {
                        playing = PlayRequest(titleId: summary.id, episodeId: detail?.nextEpisodeId, restart: true)
                    }
                }
            } else if av.state == "ondemand" {
                Button("Request") { Task { await request() } }
            }
        }
        .font(Tok.uiBold(26))
    }

    private func load() async {
        guard let c = model.client else { return }
        do {
            let d = try await c.title(kind: summary.kind, id: summary.id)
            detail = d
            if let next = d.nextEpisodeId, let idx = d.seasons?.firstIndex(where: { s in s.episodes.contains { e in e.id == next } }) { season = idx }
        } catch {
            self.error = error.localizedDescription
        }
    }

    /** On demand → Seerr request through the BFF, then poll until Jellyfin has it (2 s, backing off) */
    private func request() async {
        guard let c = model.client else { return }
        do {
            try await c.request(titleId: summary.id)
            var wait: UInt64 = 2
            for _ in 0..<120 {
                let st = try await c.status(titleId: summary.id)
                preparing = st.event.message
                if st.availability.playable {
                    preparing = nil
                    await load()
                    return
                }
                if st.event.step == "failed" { error = st.event.message; preparing = nil; return }
                try await Task.sleep(nanoseconds: wait * 1_000_000_000)
                wait = min(10, wait + 1)
            }
        } catch {
            self.error = error.localizedDescription
            preparing = nil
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
            ScrollView(.horizontal) {
                LazyHStack(spacing: 36) {
                    ForEach(seasons[min(season, seasons.count - 1)].episodes) { ep in
                        Button { play(ep) } label: {
                            VStack(alignment: .leading, spacing: 8) {
                                ArtView(image: ep.still, client: client, label: "E\(ep.number)")
                                    .frame(width: 400, height: 225)
                                    .clipShape(RoundedRectangle(cornerRadius: Tok.radius, style: .continuous))
                                Text("\(ep.number). \(ep.title)").font(Tok.uiBold(22)).foregroundStyle(Tok.ink1).lineLimit(1).frame(width: 400, alignment: .leading)
                            }
                        }
                        .buttonStyle(.card)
                        .disabled(!ep.availability.playable)
                    }
                }
                .padding(.vertical, 24)
            }
            .scrollClipDisabled()
        }
    }
}
