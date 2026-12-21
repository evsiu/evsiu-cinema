import AVKit
import SwiftUI

/** The film, full screen (Player/PlaybackController.swift does the work): the system's bar and Siri Remote scrubbing. */
struct PlayerScreen: View {
    let request: PlayRequest
    @Environment(\.dismiss) private var dismiss
    @StateObject private var playback: PlaybackController

    init(request: PlayRequest, client: BFFClient) {
        self.request = request
        _playback = StateObject(wrappedValue: PlaybackController(client: client))
    }

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            PlayerHost(vc: playback.vc).ignoresSafeArea()
            if let error = playback.error {
                Color.black.ignoresSafeArea()
                VStack(spacing: 24) {
                    Text("Can’t play this right now").font(Tok.display(48)).foregroundStyle(Tok.ink)
                    Text(error).font(Tok.ui(26)).foregroundStyle(Tok.ink2).frame(maxWidth: 1100)
                    Button("Back") { dismiss() }
                }
                .accessibilityIdentifier("player-error")
            } else if let note = playback.preparing {
                Color.black.ignoresSafeArea()
                VStack(spacing: 32) {
                    ProgressView().progressViewStyle(.circular)
                    Text(note).font(Tok.ui(28)).foregroundStyle(Tok.ink1)
                    Button("Cancel") { dismiss() }
                }
            } else if playback.loading {
                ProgressView().progressViewStyle(.circular)
            }
        }
        .onAppear {
            playback.onDone = { dismiss() }
            playback.start(request)
        }
        .onDisappear { playback.close() }
    }
}

private struct PlayerHost: UIViewControllerRepresentable {
    let vc: AVPlayerViewController

    func makeUIViewController(context: Context) -> AVPlayerViewController { vc }
    func updateUIViewController(_ vc: AVPlayerViewController, context: Context) {}
}
