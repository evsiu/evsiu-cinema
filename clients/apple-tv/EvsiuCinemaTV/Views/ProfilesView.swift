import SwiftUI

/** Who's watching — the household's Jellyfin/Seerr profiles; a PIN profile asks for its PIN. */
struct ProfilesView: View {
    @EnvironmentObject var model: AppModel
    @State private var profiles: [Profile] = []
    @State private var error: String?
    @State private var pinFor: Profile?
    @State private var pin = ""
    /** the profile under focus: the one used last on this Apple TV, one press away */
    @FocusState private var focused: String?
    @AppStorage("lastProfile") private var last = ""

    var body: some View {
        VStack(spacing: 48) {
            Text("Who’s watching?").font(Tok.displayLight(64)).foregroundStyle(Tok.ink)
            HStack(spacing: 56) {
                ForEach(profiles) { p in
                    Button {
                        if p.hasPin { pinFor = p } else { Task { await signIn(p, pin: nil) } }
                    } label: {
                        VStack(spacing: 16) {
                            ArtView(image: p.image, client: model.client, label: String(p.name.prefix(1)))
                                .frame(width: 220, height: 220)
                                .clipShape(RoundedRectangle(cornerRadius: 44, style: .continuous))
                            Text(p.name).font(Tok.display(30)).foregroundStyle(Tok.ink1)
                        }
                    }
                    .buttonStyle(.card)
                    .accessibilityLabel(p.name)
                    .focused($focused, equals: p.id)
                }
            }
            if let error { Text(error).font(Tok.ui(24)).foregroundStyle(Tok.err) }
            Button("Change server") { model.changeServer() }.font(Tok.ui(22))
        }
        .padding(Tok.gutter)
        .task { await load() }
        .alert("PIN for \(pinFor?.name ?? "")", isPresented: Binding(get: { pinFor != nil }, set: { if !$0 { pinFor = nil } })) {
            SecureField("PIN", text: $pin).keyboardType(.numberPad)
            Button("Sign in") {
                if let p = pinFor { Task { await signIn(p, pin: pin) } }
            }
            Button("Cancel", role: .cancel) {}
        }
    }

    private func load() async {
        guard let c = model.client else { return }
        do {
            profiles = try await c.profiles()
            error = nil
            // the profiles arrive after "Change server" has taken the focus
            try? await Task.sleep(nanoseconds: 50_000_000)
            focused = (profiles.first { $0.id == last } ?? profiles.first)?.id
        } catch {
            self.error = "Can’t reach your evsiu Media server (\(error.localizedDescription))."
        }
    }

    private func signIn(_ p: Profile, pin: String?) async {
        guard let c = model.client else { return }
        do {
            let r = try await c.login(profileId: p.id, pin: pin)
            self.pin = ""
            last = p.id
            model.signedIn(r.profile)
        } catch {
            self.error = error.localizedDescription
        }
    }
}
