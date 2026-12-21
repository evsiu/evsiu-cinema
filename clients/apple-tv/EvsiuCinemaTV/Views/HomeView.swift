import SwiftUI

/** Home, Movies and Shows: the hero and the server's rows; the backdrop follows focus. */
struct HomeView: View {
    let read: (BFFClient) async throws -> HomeData
    @EnvironmentObject var model: AppModel
    @State private var home: HomeData?
    @State private var error: String?
    @State private var focusedBackdrop: ImageRef?
    @FocusState private var focusedCard: String?
    @FocusState private var heroFocused: Bool

    var body: some View {
        NavigationStack {
            ZStack(alignment: .topLeading) {
                backdrop
                ScrollViewReader { scroll in
                ScrollView(.vertical) {
                    LazyVStack(alignment: .leading, spacing: 48) {
                        hero.id("top")
                        ForEach(rows) { row in
                            RowView(row: row, client: model.client, focusedCard: $focusedCard)
                        }
                        if let error, home == nil { Text(error).font(Tok.ui(24)).foregroundStyle(Tok.err).padding(.top, 300) }
                    }
                    .padding(.horizontal, Tok.gutter)
                    .padding(.bottom, 80)
                }
                // back on the banner is back at the very top: the tabs are on screen again, and Up reaches them
                .onChange(of: heroFocused) { _, on in
                    if on { withAnimation { scroll.scrollTo("top", anchor: .top) } }
                }
                }
            }
            .navigationDestination(for: TitleSummary.self) { t in
                TitleView(summary: t)
            }
        }
        .onChange(of: focusedCard) { _, key in
            follow(key)
        }
        .onAppear { load() }
    }

    /** rows with titles; a season's row only on its days */
    private var rows: [Row] {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        let today = f.string(from: Date())
        return (home?.rows ?? []).filter { !$0.items.isEmpty && ($0.seasonDays?.contains(today) ?? true) }
    }

    private var backdrop: some View {
        ArtView(image: focusedBackdrop ?? home?.hero.first?.backdrop, client: model.client)
            .ignoresSafeArea()
            .overlay(
                LinearGradient(colors: [Tok.bg.opacity(0.2), Tok.bg.opacity(0.85), Tok.bg], startPoint: .top, endPoint: .bottom)
                    .ignoresSafeArea()
            )
    }

    @ViewBuilder
    private var hero: some View {
        if let h = home?.hero.first {
            VStack(alignment: .leading, spacing: 16) {
                Text(h.title).font(Tok.display(72)).foregroundStyle(Tok.ink)
                if let o = h.overview {
                    Text(o).font(Tok.ui(26)).foregroundStyle(Tok.ink2).lineLimit(2).frame(maxWidth: 1000, alignment: .leading)
                }
                NavigationLink(value: h) {
                    Text("Details").font(Tok.uiBold(26))
                }
                .focused($heroFocused)
            }
            .padding(.top, 160)
            .frame(maxWidth: .infinity, alignment: .leading)
            // Down from any tab lands on it, not on the row under the tab
            .focusSection()
        }
    }

    private func follow(_ key: String?) {
        guard let key, let home else { return }
        let parts = key.split(separator: "|", omittingEmptySubsequences: false).map(String.init)
        guard parts.count >= 2 else { return }
        let row = home.rows.first { $0.id == parts[0] }
        if let item = row?.items.first(where: { $0.title.id == parts[1] }) {
            focusedBackdrop = item.title.backdrop
        }
    }

    /** again each time the page comes back: Continue Watching has moved after a film */
    private func load() {
        guard let c = model.client else { return }
        Task {
            do {
                home = try await read(c)
                error = nil
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}

private struct RowView: View {
    let row: Row
    let client: BFFClient?
    var focusedCard: FocusState<String?>.Binding

    private var wide: Bool { row.layout == "landscape" || row.layout == "episode" }

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            Text(row.title).font(Tok.display(32)).foregroundStyle(Tok.ink1)
            ScrollView(.horizontal) {
                LazyHStack(spacing: 40) {
                    ForEach(row.items, id: \.self) { item in
                        NavigationLink(value: item.title) {
                            Card(item: item, wide: wide, client: client)
                        }
                        .buttonStyle(.card)
                        .accessibilityLabel([item.title.title, item.caption].compactMap { $0 }.joined(separator: ", "))
                        .focused(focusedCard, equals: key(item))
                    }
                }
                .padding(.vertical, 24)
            }
            .scrollClipDisabled()
        }
        .focusSection()
    }

    private func key(_ item: RowItem) -> String {
        "\(row.id)|\(item.title.id)|\(item.episode?.id ?? "")"
    }
}

private struct Card: View {
    let item: RowItem
    let wide: Bool
    let client: BFFClient?

    private var width: CGFloat { wide ? 400 : 220 }
    private var height: CGFloat { wide ? 225 : 330 }
    private var image: ImageRef? { wide ? (item.episode?.still ?? item.title.backdrop) : item.title.poster }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ArtView(image: image, client: client, label: item.title.title)
                .frame(width: width, height: height)
                .clipShape(RoundedRectangle(cornerRadius: Tok.radius, style: .continuous))
                .overlay(alignment: .bottomLeading) { progress }
            Text(item.caption ?? item.title.title)
                .font(Tok.ui(22))
                .foregroundStyle(Tok.ink2)
                .lineLimit(1)
                .frame(width: width, alignment: .leading)
        }
    }

    @ViewBuilder
    private var progress: some View {
        if let p = item.title.user?.progress, p > 0, p < 1 {
            Capsule()
                .fill(Tok.ink)
                .frame(width: (width - 24) * CGFloat(p), height: 6)
                .padding(12)
        }
    }
}
