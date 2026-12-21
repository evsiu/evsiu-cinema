import SwiftUI

/** The app after sign-in: the same sections as the other TVs, in the system's top bar. */
struct MainTabs: View {
    @EnvironmentObject var model: AppModel
    @State private var tab = "home"

    var body: some View {
        TabView(selection: $tab) {
            HomeView { try await $0.home() }
                .tabItem { Text("Home") }.tag("home")
            HomeView { try await $0.kindHome("movie") }
                .tabItem { Text("Movies") }.tag("movies")
            HomeView { try await $0.kindHome("show") }
                .tabItem { Text("Shows") }.tag("shows")
            LiveView()
                .tabItem { Text("Live") }.tag("live")
            if model.profile?.isKids != true {
                SportsView()
                    .tabItem { Text("Sports") }.tag("sports")
            }
            MyListView(showing: tab == "mylist")
                .tabItem { Text("My List") }.tag("mylist")
            SearchView()
                .tabItem { Image(systemName: "magnifyingglass").accessibilityLabel("Search") }.tag("search")
            ProfileTab()
                .tabItem { Text(model.profile?.name ?? "Profile") }.tag("profile")
        }
    }
}

private struct ProfileTab: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        VStack(spacing: 32) {
            ArtView(image: model.profile?.image, client: model.client, label: String(model.profile?.name.prefix(1) ?? ""))
                .frame(width: 220, height: 220)
                .clipShape(RoundedRectangle(cornerRadius: 44, style: .continuous))
            Text(model.profile?.name ?? "").font(Tok.display(40)).foregroundStyle(Tok.ink)
            Button("Switch profile") { model.switchProfile() }
            Button("Change server") { model.changeServer() }
            Text("Version \(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "")")
                .font(Tok.ui(20)).foregroundStyle(Tok.ink3)
        }
    }
}

/** posters in rows of six (Search, My List) */
struct TitleGrid: View {
    let titles: [TitleSummary]
    let client: BFFClient?
    var onLast: () -> Void = {}

    var body: some View {
        LazyVGrid(columns: Array(repeating: GridItem(.fixed(232), spacing: 48), count: 6), alignment: .leading, spacing: 56) {
            ForEach(titles) { t in
                NavigationLink(value: t) {
                    VStack(alignment: .leading, spacing: 10) {
                        ArtView(image: t.poster, client: client, label: t.title)
                            .frame(width: 232, height: 348)
                            .clipShape(RoundedRectangle(cornerRadius: Tok.radius, style: .continuous))
                        Text(t.title).font(Tok.ui(22)).foregroundStyle(Tok.ink2).lineLimit(1).frame(width: 232, alignment: .leading)
                    }
                }
                .buttonStyle(.card)
                .accessibilityLabel(t.title)
                .onAppear { if t.id == titles.last?.id { onLast() } }
            }
        }
        .padding(.vertical, 32)
        .focusSection()
    }
}

struct MyListView: View {
    /** the tab is on screen: the list is read again each time, it may have changed on another device */
    let showing: Bool
    @EnvironmentObject var model: AppModel
    @State private var titles: [TitleSummary]?
    @State private var error: String?

    var body: some View {
        NavigationStack {
            ScrollView(.vertical) {
                if let titles, titles.isEmpty {
                    Text("Nothing in My List yet").font(Tok.display(36)).foregroundStyle(Tok.ink2).padding(.top, 300)
                } else if let error, titles == nil {
                    Text(error).font(Tok.ui(26)).foregroundStyle(Tok.err).padding(.top, 300)
                } else {
                    TitleGrid(titles: titles ?? [], client: model.client)
                }
            }
            .scrollClipDisabled()
            .padding(.horizontal, Tok.gutter)
            .navigationDestination(for: TitleSummary.self) { TitleView(summary: $0) }
            .onAppear { load() }
        }
        .onChange(of: showing) { _, on in if on { load() } }
    }

    private func load() {
        guard let c = model.client else { return }
        Task {
            do { titles = try await c.myList() } catch { self.error = error.localizedDescription }
        }
    }
}

struct SearchView: View {
    @EnvironmentObject var model: AppModel
    @State private var query = ""
    @State private var titles: [TitleSummary] = []
    @State private var page = 1
    @State private var more = false
    @State private var note: String?

    var body: some View {
        NavigationStack {
            ScrollView(.vertical) {
                if let note { Text(note).font(Tok.ui(28)).foregroundStyle(Tok.ink2).padding(.top, 80) }
                TitleGrid(titles: titles, client: model.client) { next() }
            }
            .scrollClipDisabled()
            .padding(.horizontal, Tok.gutter)
            .navigationDestination(for: TitleSummary.self) { TitleView(summary: $0) }
        }
        .searchable(text: $query, prompt: "Movies, shows, people")
        .task(id: query) { await search() }
    }

    private func search() async {
        let q = query.trimmingCharacters(in: .whitespaces)
        guard q.count > 1, let c = model.client else {
            titles = []
            note = nil
            return
        }
        // while letters are still coming in, only the last pause asks the server
        try? await Task.sleep(nanoseconds: 300_000_000)
        guard !Task.isCancelled else { return }
        do {
            let r = try await c.search(q, page: 1)
            guard !Task.isCancelled else { return }
            titles = r.items
            page = 1
            more = r.hasMore
            note = r.items.isEmpty ? (r.didYouMean.map { "Did you mean “\($0)”?" } ?? "Nothing found for “\(q)”") : nil
        } catch {
            if !Task.isCancelled { note = error.localizedDescription }
        }
    }

    private func next() {
        guard more, let c = model.client else { return }
        more = false
        let q = query.trimmingCharacters(in: .whitespaces)
        Task {
            guard let r = try? await c.search(q, page: page + 1), q == query.trimmingCharacters(in: .whitespaces) else { return }
            page += 1
            let have = Set(titles.map(\.id))
            titles += r.items.filter { !have.contains($0.id) }
            more = r.hasMore
        }
    }
}
