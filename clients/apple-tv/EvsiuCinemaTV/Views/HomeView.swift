import SwiftUI

/** Home: the hero and the BFF's merged rows (Up Next, Top 10 across services, …); the backdrop follows focus. */
struct HomeView: View {
    @EnvironmentObject var model: AppModel
    @State private var home: HomeData?
    @State private var error: String?
    @State private var focusedBackdrop: ImageRef?
    @FocusState private var focusedCard: String?

    var body: some View {
        NavigationStack {
            ZStack(alignment: .topLeading) {
                backdrop
                ScrollView(.vertical) {
                    LazyVStack(alignment: .leading, spacing: 48) {
                        hero
                        ForEach(home?.rows ?? []) { row in
                            RowView(row: row, client: model.client, focusedCard: $focusedCard)
                        }
                        footer
                    }
                    .padding(.horizontal, Tok.gutter)
                    .padding(.bottom, 80)
                }
            }
            .navigationDestination(for: TitleSummary.self) { t in
                TitleView(summary: t)
            }
        }
        .onChange(of: focusedCard) { _, key in
            follow(key)
        }
        .task { await load() }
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
            }
            .padding(.top, 160)
        }
    }

    @ViewBuilder
    private var footer: some View {
        if let error {
            Text(error).font(Tok.ui(24)).foregroundStyle(Tok.err)
        }
        Button("Switch profile") { model.switchProfile() }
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

    private func load() async {
        guard let c = model.client else { return }
        do {
            home = try await c.home()
        } catch {
            self.error = error.localizedDescription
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
                        .focused(focusedCard, equals: key(item))
                    }
                }
                .padding(.vertical, 24)
            }
            .scrollClipDisabled()
        }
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
