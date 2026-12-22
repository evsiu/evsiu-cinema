import AVKit
import SwiftUI

/**
 * Plays a BFF session with AVPlayerViewController: the system transport, Siri Remote scrubbing, subtitles/audio menus,
 * "Match Content" frame rate and dynamic range (appliesPreferredDisplayCriteriaAutomatically), Skip Intro as a
 * contextual action. Progress is reported to the BFF like the web player (start, every 10 s, pause, stop).
 */
struct PlayerScreen: View {
    let titleId: String
    let episodeId: String?
    let restart: Bool
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var session: PlaybackSession?
    @State private var error: String?

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            if let session, let client = model.client {
                PlayerController(session: session, client: client) { dismiss() }
                    .ignoresSafeArea()
            } else if let error {
                VStack(spacing: 24) {
                    Text("Can’t play this right now").font(Tok.display(48)).foregroundStyle(Tok.ink)
                    Text(error).font(Tok.ui(26)).foregroundStyle(Tok.ink2).frame(maxWidth: 1100)
                    Button("Back") { dismiss() }
                }
            } else {
                ProgressView().progressViewStyle(.circular)
            }
        }
        .task {
            guard let c = model.client else { return }
            do {
                session = try await c.play(titleId: titleId, episodeId: episodeId, restart: restart)
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}

private struct PlayerController: UIViewControllerRepresentable {
    let session: PlaybackSession
    let client: BFFClient
    let onDone: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(session: session, client: client, onDone: onDone) }

    func makeUIViewController(context: Context) -> AVPlayerViewController {
        let vc = AVPlayerViewController()
        vc.appliesPreferredDisplayCriteriaAutomatically = true
        vc.delegate = context.coordinator
        context.coordinator.attach(vc)
        return vc
    }

    func updateUIViewController(_ vc: AVPlayerViewController, context: Context) {}

    static func dismantleUIViewController(_ vc: AVPlayerViewController, coordinator: Coordinator) {
        coordinator.stop()
    }

    final class Coordinator: NSObject, AVPlayerViewControllerDelegate {
        let session: PlaybackSession
        let client: BFFClient
        let onDone: () -> Void
        private var player: AVPlayer?
        private var timeObserver: Any?
        private var rateObservation: NSKeyValueObservation?
        private var endObserver: NSObjectProtocol?
        private var lastReport = Date.distantPast
        private var started = false
        private var stopped = false
        private weak var vc: AVPlayerViewController?

        init(session: PlaybackSession, client: BFFClient, onDone: @escaping () -> Void) {
            self.session = session
            self.client = client
            self.onDone = onDone
        }

        private var position: Double { player?.currentTime().seconds.isFinite == true ? player!.currentTime().seconds : 0 }

        func attach(_ vc: AVPlayerViewController) {
            self.vc = vc
            guard let url = client.url(session.url) else { return }
            let item = AVPlayerItem(url: url)
            item.externalMetadata = metadata()
            let p = AVPlayer(playerItem: item)
            player = p
            vc.player = p
            if session.startSec > 0 { p.seek(to: CMTime(seconds: session.startSec, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero) }
            rateObservation = p.observe(\.timeControlStatus, options: [.new]) { [weak self] p, _ in
                guard let self else { return }
                switch p.timeControlStatus {
                case .playing:
                    if !self.started {
                        self.started = true
                        self.report("start")
                    }
                case .paused:
                    if self.started && !self.stopped { self.report("pause") }
                default:
                    break
                }
            }
            timeObserver = p.addPeriodicTimeObserver(forInterval: CMTime(seconds: 1, preferredTimescale: 1), queue: .main) { [weak self] t in
                guard let self else { return }
                if self.started && p.timeControlStatus == .playing && Date().timeIntervalSince(self.lastReport) >= 10 { self.report("progress") }
                self.updateSkip(at: t.seconds)
            }
            endObserver = NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main) { [weak self] _ in
                self?.stop()
                self?.onDone()
            }
            p.play()
        }

        private func metadata() -> [AVMetadataItem] {
            func item(_ id: AVMetadataIdentifier, _ value: String) -> AVMetadataItem {
                let m = AVMutableMetadataItem()
                m.identifier = id
                m.value = value as NSString
                m.extendedLanguageTag = "und"
                return m
            }
            var items = [item(.commonIdentifierTitle, session.title)]
            if let s = session.subtitle { items.append(item(.iTunesMetadataTrackSubTitle, s)) }
            if let q = session.qualityPath?.line { items.append(item(.commonIdentifierDescription, q)) }
            return items
        }

        /** Skip Intro / Skip Credits / Next Episode as the system's contextual action */
        private func updateSkip(at sec: Double) {
            guard let vc else { return }
            let seg = session.segments.first { sec >= $0.startSec && sec < $0.endSec - 1 }
            guard let seg else {
                if !vc.contextualActions.isEmpty { vc.contextualActions = [] }
                return
            }
            let title: String = {
                switch seg.type {
                case "Intro": return "Skip Intro"
                case "Recap": return "Skip Recap"
                case "Outro": return "Skip Credits"
                default: return "Skip"
                }
            }()
            if vc.contextualActions.first?.title == title { return }
            vc.contextualActions = [UIAction(title: title) { [weak self] _ in
                self?.player?.seek(to: CMTime(seconds: seg.endSec, preferredTimescale: 600))
            }]
        }

        private func report(_ event: String) {
            lastReport = Date()
            let pos = position
            let s = session
            let c = client
            Task { await c.report(s, positionSec: pos, event: event) }
        }

        func stop() {
            guard !stopped else { return }
            if started { report("stop") }
            stopped = true
            if let o = timeObserver { player?.removeTimeObserver(o) }
            timeObserver = nil
            rateObservation = nil
            if let e = endObserver { NotificationCenter.default.removeObserver(e) }
            endObserver = nil
            player?.pause()
        }

        func playerViewControllerShouldDismiss(_ playerViewController: AVPlayerViewController) -> Bool {
            stop()
            onDone()
            return true
        }
    }
}
