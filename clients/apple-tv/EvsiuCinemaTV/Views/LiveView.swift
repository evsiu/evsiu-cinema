import SwiftUI

/** Live TV: every channel in number order with what is on now; favourites first, hold a channel to star it. */
struct LiveView: View {
    @EnvironmentObject var model: AppModel
    @State private var channels: [LiveChannel]?
    @State private var error: String?
    @State private var playing: PlayRequest?
    @State private var now = LiveView.iso()

    static func iso() -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: Date())
    }

    var body: some View {
        ScrollView(.vertical) {
            LazyVStack(alignment: .leading, spacing: 32) {
                if let list = channels {
                    let stars = list.filter(\.favorite)
                    if !stars.isEmpty {
                        Text("Favorites").font(Tok.display(32)).foregroundStyle(Tok.ink1)
                        grid(stars, prefix: "fav")
                    }
                    if list.isEmpty {
                        Text("No channels yet").font(Tok.display(36)).foregroundStyle(Tok.ink2)
                    } else {
                        Text("Channels").font(Tok.display(32)).foregroundStyle(Tok.ink1)
                        grid(list, prefix: "all")
                    }
                } else if let error {
                    Text(error).font(Tok.ui(26)).foregroundStyle(Tok.err)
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
            // what is on changes: read again every five minutes while the page is up
            while !Task.isCancelled {
                await load()
                try? await Task.sleep(nanoseconds: 300_000_000_000)
            }
        }
    }

    private func grid(_ list: [LiveChannel], prefix: String) -> some View {
        LazyVGrid(columns: Array(repeating: GridItem(.fixed(400), spacing: 40), count: 4), alignment: .leading, spacing: 40) {
            ForEach(list) { ch in
                Button { playing = PlayRequest(titleId: ch.id) } label: { ChannelTile(channel: ch, now: ch.program(at: now), client: model.client) }
                    .buttonStyle(.card)
                    .contextMenu {
                        Button(ch.favorite ? "Remove from Favorites" : "Add to Favorites") { star(ch) }
                    }
                    .accessibilityLabel([ch.number, ch.name, ch.program(at: now)?.title].compactMap { $0 }.joined(separator: ", "))
                    .accessibilityIdentifier("\(prefix)-channel-\(ch.number)")
            }
        }
        .focusSection()
    }

    private func load() async {
        guard let c = model.client else { return }
        do {
            // a channel that won't play now isn't offered
            channels = try await c.live().filter { !$0.dead && !$0.blocked }
            now = Self.iso()
            error = nil
        } catch {
            if channels == nil { self.error = "Live TV unavailable. \(error.localizedDescription)" }
        }
    }

    private func star(_ ch: LiveChannel) {
        guard let c = model.client, let i = channels?.firstIndex(where: { $0.id == ch.id }) else { return }
        channels?[i].favorite = !ch.favorite
        Task {
            do { try await c.setFavorite(channelId: ch.id, on: !ch.favorite) } catch {
                if let j = channels?.firstIndex(where: { $0.id == ch.id }) { channels?[j].favorite = ch.favorite }
            }
        }
    }
}

struct ChannelTile: View {
    let channel: LiveChannel
    let now: LiveProgram?
    let client: BFFClient?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(channel.number).font(Tok.uiBold(20)).foregroundStyle(Tok.ink2)
                Spacer()
                if channel.favorite { Image(systemName: "star.fill").font(.system(size: 20)).foregroundStyle(Tok.wait) }
            }
            ArtView(image: channel.logo, client: client, label: channel.name, fit: true)
                .frame(maxWidth: .infinity)
                .frame(height: 90)
            Text(now?.title ?? channel.name).font(Tok.uiBold(22)).foregroundStyle(Tok.ink1).lineLimit(1)
            Text(now == nil ? " " : channel.name).font(Tok.ui(20)).foregroundStyle(Tok.ink2).lineLimit(1)
        }
        .padding(20)
        .frame(width: 400, height: 240, alignment: .leading)
        .background(Tok.surface)
        .clipShape(RoundedRectangle(cornerRadius: Tok.radius, style: .continuous))
    }
}
