import SwiftUI

@main
struct EvsiuCinemaApp: App {
    @StateObject private var model = AppModel()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(model)
                .preferredColorScheme(.dark)
        }
    }
}

struct RootView: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        ZStack {
            Tok.bg.ignoresSafeArea()
            switch model.screen {
            case .setup: ServerSetupView()
            case .profiles: ProfilesView()
            case .home: HomeView()
            }
        }
    }
}
