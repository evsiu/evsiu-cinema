// One player for as long as the person watches: it moves through episodes, language and quality switches and reconnects by swapping
// the stream under the same AVPlayerViewController, so the picture never drops back to a page in between.
//
// The rules are the web player's (web/src/player/Player.tsx): every switch keeps the spot, the pause, the speed, the subtitles and the
// sleep timer; of several quick picks only the last one plays.
import AVKit
import Combine

struct PlayRequest: Identifiable {
    let id = UUID()
    let titleId: String
    var episodeId: String?
    var restart = false
}

@MainActor
final class PlaybackController: NSObject, ObservableObject {
    @Published private(set) var error: String?
    /** nothing to show yet (the first start); a switch keeps the system player's own spinner */
    @Published private(set) var loading = true
    /** the next episode is on its way: the server's words for how far it is */
    @Published private(set) var preparing: String?

    let vc = AVPlayerViewController()
    var onDone: () -> Void = {}

    private let client: BFFClient
    private let sitting = Sitting.shared
    private let player = AVPlayer()
    private var session: PlaybackSession?
    private var episodeId: String?
    /** the audio track picked in the menu (nil = the server's choice) */
    private var audio: Int?
    private var burned: Int?
    private var subtitle: Track?
    private var cues: [Cue] = []
    private var label: SubtitleLabel?

    /** the newest switch wins: an answer that comes back for an older one is stopped, not shown */
    private var ask = 0
    private var started = false
    private var closed = false
    private var lastReport = Date.distantPast
    private var retries = 0
    private var healthySince: Date?
    private var timeObserver: Any?
    private var watching: Set<AnyCancellable> = []
    private var itemWatching: Set<AnyCancellable> = []

    init(client: BFFClient) {
        self.client = client
        super.init()
        vc.player = player
        vc.delegate = self
        // "Match Content" frame rate and dynamic range
        vc.appliesPreferredDisplayCriteriaAutomatically = true
        player.publisher(for: \.timeControlStatus)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] s in MainActor.assumeIsolated { self?.statusChanged(s) } }
            .store(in: &watching)
        timeObserver = player.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 5), queue: .main) { [weak self] t in
            MainActor.assumeIsolated { self?.tick(t.seconds) }
        }
    }

    private var position: Double {
        let t = player.currentTime().seconds
        return t.isFinite ? max(0, t) : 0
    }

    private var isLive: Bool { session?.live != nil }

    // MARK: - starting, switching, going on

    func start(_ r: PlayRequest) {
        episodeId = r.episodeId
        burned = nil
        audio = nil
        open(titleId: r.titleId, at: r.restart ? 0 : nil, playing: true)
    }

    /** a new session of what is on: the same spot, still paused if it was */
    private func swap() {
        guard let s = session else { return }
        let playing = player.rate > 0 || player.timeControlStatus == .waitingToPlayAtSpecifiedRate
        open(titleId: s.titleId, at: isLive ? nil : position, playing: playing)
    }

    private func open(titleId: String, at sec: Double?, playing: Bool) {
        ask += 1
        let mine = ask
        let ep = episodeId
        let burn = burned
        let track = audio
        Task {
            do {
                let s = try await client.play(titleId: titleId, episodeId: ep, startSec: sec, audioIndex: track, burnSubtitle: burn, quality: sitting.quality)
                guard mine == ask, !closed else {
                    await client.report(s, positionSec: s.startSec, event: "stop")
                    return
                }
                load(s, at: sec ?? s.startSec, playing: playing)
            } catch {
                guard mine == ask, !closed else { return }
                // a switch that failed leaves what was playing alone; without a stream there is only the message
                if session == nil || player.currentItem?.status == .failed { fail(error.localizedDescription) } else { rebuildMenus() }
            }
        }
    }

    private func load(_ s: PlaybackSession, at sec: Double, playing: Bool) {
        if let old = session { stopReport(old) }
        guard let url = client.url(s.url) else { return fail("The server sent no stream.") }
        session = s
        started = false
        healthySince = nil
        sitting.opened(itemId: s.itemId)

        let item = AVPlayerItem(url: url)
        item.externalMetadata = metadata(s)
        itemWatching = []
        item.publisher(for: \.status)
            .receive(on: DispatchQueue.main)
            .sink { [weak self, weak item] st in
                MainActor.assumeIsolated { if st == .failed { self?.broke(item?.error?.localizedDescription ?? "failed") } }
            }
            .store(in: &itemWatching)
        let center = NotificationCenter.default
        center.publisher(for: .AVPlayerItemFailedToPlayToEndTime, object: item)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] n in
                let e = n.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? Error
                MainActor.assumeIsolated { self?.broke(e?.localizedDescription ?? "stream ended early") }
            }
            .store(in: &itemWatching)
        center.publisher(for: .AVPlayerItemDidPlayToEndTime, object: item)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in MainActor.assumeIsolated { self?.ended() } }
            .store(in: &itemWatching)

        player.replaceCurrentItem(with: item)
        if s.live == nil, sec > 0 {
            player.seek(to: CMTime(seconds: sec, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
        }
        vc.speeds = s.live == nil ? AVPlaybackSpeed.systemDefaultSpeeds : []
        player.defaultRate = s.live == nil ? sitting.speed(titleId: s.titleId) : 1
        if playing { player.play() } else { player.pause() }
        loading = false
        preparing = nil
        error = nil
        pickSubtitle()
        rebuildMenus()
        vc.contextualActions = []
    }

    /** the stream broke: the same film again from the same spot, a little later each time; after five in a row, say so */
    private func broke(_ why: String) {
        guard !closed, let s = session else { return }
        let at = position
        Task { await client.fault(s, detail: why, positionSec: at) }
        retries += 1
        guard retries <= 5 else { return fail("The stream stopped and didn’t come back.") }
        let mine = ask
        let playing = player.rate > 0 || !started || player.timeControlStatus != .paused
        let spot = started || at > 0 ? at : s.startSec
        Task {
            try? await Task.sleep(nanoseconds: UInt64(retries - 1) * 1_500_000_000)
            guard mine == ask, !closed else { return }
            open(titleId: s.titleId, at: s.live == nil ? spot : nil, playing: playing)
        }
    }

    private func fail(_ message: String) {
        loading = false
        preparing = nil
        error = message
    }

    private func ended() {
        guard let s = session, s.live == nil else { return broke("live stream ended") }
        // a stream cut short also "ends": only the real end counts as watched
        if s.durationSec > 0, position < s.durationSec - max(60, s.durationSec * 0.05) { return broke("ended early") }
        report("stop", at: s.durationSec > 0 ? s.durationSec : position)
        started = false
        if case .endOf(let id) = sitting.sleep, id == s.itemId {
            sitting.sleep = .off
            return done()
        }
        if s.next != nil { playNext() } else { done() }
    }

    private func playNext() {
        guard let n = session?.next else { return }
        keepSpeed()
        burned = nil
        audio = nil
        guard BFFClient.notHere(n.episodeId) else {
            episodeId = n.episodeId
            return open(titleId: n.titleId, at: nil, playing: true)
        }
        // not here yet: ask for it and go on as soon as it is
        ask += 1
        let mine = ask
        player.pause()
        preparing = "Getting \(n.label) ready…"
        Task {
            do {
                let at = BFFClient.numbers(n.episodeId)
                let id = try await client.getReady(titleId: n.titleId, season: at?.season, number: at?.number, episodeId: n.episodeId) { [weak self] m in
                    if self?.ask == mine { self?.preparing = m }
                }
                guard mine == ask, !closed else { return }
                episodeId = id
                open(titleId: n.titleId, at: nil, playing: true)
            } catch {
                if mine == ask, !closed { fail(error.localizedDescription) }
            }
        }
    }

    private func done() {
        close()
        onDone()
    }

    /** leaving the player: the server gets the last position, the stream ends */
    func close() {
        guard !closed else { return }
        closed = true
        ask += 1
        keepSpeed()
        if let s = session { stopReport(s) }
        if let o = timeObserver { player.removeTimeObserver(o) }
        timeObserver = nil
        watching = []
        itemWatching = []
        player.pause()
        player.replaceCurrentItem(with: nil)
    }

    private func keepSpeed() {
        if let s = session, s.live == nil { sitting.setSpeed(player.defaultRate, titleId: s.titleId) }
    }

    // MARK: - the clock

    private func statusChanged(_ s: AVPlayer.TimeControlStatus) {
        guard !closed, session != nil else { return }
        switch s {
        case .playing:
            healthySince = healthySince ?? Date()
            report(started ? "progress" : "start")
            started = true
        case .paused:
            healthySince = nil
            if started { report("pause") }
        default:
            healthySince = nil
        }
    }

    private func tick(_ sec: Double) {
        guard !closed, let s = session, sec.isFinite else { return }
        if player.timeControlStatus == .playing {
            if Date().timeIntervalSince(lastReport) >= 10 { report("progress") }
            // a minute without trouble: the next break starts counting from one again
            if let h = healthySince, Date().timeIntervalSince(h) > 60 { retries = 0 }
        }
        let line = VTT.text(cues, at: sec)
        if label?.text ?? "" != line { label?.text = line }
        if sitting.due() {
            player.pause()
            rebuildMenus()
        }
        updateActions(s, at: sec)
    }

    private func updateActions(_ s: PlaybackSession, at sec: Double) {
        let seg = s.segments.first { sec >= $0.startSec && sec < $0.endSec - 1 }
        var wanted: [(String, () -> Void)] = []
        if let seg {
            if seg.type == "Outro", s.next != nil { wanted.append(("Next Episode", { [weak self] in self?.playNext() })) }
            let name = ["Intro": "Skip Intro", "Recap": "Skip Recap", "Outro": "Skip Credits"][seg.type] ?? "Skip"
            wanted.append((name, { [weak self] in self?.player.seek(to: CMTime(seconds: seg.endSec, preferredTimescale: 600)) }))
        }
        guard vc.contextualActions.map(\.title) != wanted.map(\.0) else { return }
        vc.contextualActions = wanted.map { name, run in UIAction(title: name) { _ in run() } }
    }

    private func report(_ event: String, at sec: Double? = nil) {
        guard let s = session else { return }
        lastReport = Date()
        let pos = sec ?? position
        Task { await client.report(s, positionSec: pos, event: event) }
    }

    private func stopReport(_ s: PlaybackSession) {
        let pos = position
        // a session that never played still ends: its stream on the server stops
        let at = started || pos > 0 ? pos : s.startSec
        Task { await client.report(s, positionSec: at, event: "stop") }
    }

    // MARK: - subtitles

    private func pickSubtitle() {
        cues = []
        label?.text = ""
        subtitle = nil
        guard burned == nil, let s = session, let lang = sitting.subtitleLanguage else { return }
        showSubtitle(s.subtitleTracks.first { $0.language == lang && $0.format == "vtt" && $0.dup != true })
    }

    private func showSubtitle(_ t: Track?) {
        subtitle = t
        cues = []
        label?.text = ""
        guard let t, let path = t.url, let s = session else { return }
        if label == nil, let host = vc.contentOverlayView { label = SubtitleLabel(in: host) }
        Task {
            guard let file = try? await client.text(path) else { return }
            let parsed = await Task.detached { VTT.parse(file) }.value
            // still the same film and the same choice
            if session?.playSessionId == s.playSessionId, subtitle == t { cues = parsed }
        }
    }

    private func choose(subtitle t: Track?) {
        sitting.subtitleLanguage = t?.language
        let wasBurned = burned != nil
        if let t, t.format != "vtt" {
            burned = t.index
            showSubtitle(nil)
            swap()
        } else {
            burned = nil
            showSubtitle(t)
            if wasBurned { swap() }
        }
        rebuildMenus()
    }

    // MARK: - the menus beside the scrub bar

    private func rebuildMenus() {
        guard let s = session else { return }
        var menus: [UIMenuElement] = []
        if s.live == nil {
            if s.audioTracks.count > 1 {
                menus.append(menu("Language", "waveform", s.audioTracks.filter { $0.dup != true }.map { t in
                    (t.label, t.index == audio ?? s.audioIndex, { [weak self] in
                        self?.audio = t.index
                        self?.swap()
                    })
                }))
            }
            let subs = s.subtitleTracks.filter { $0.dup != true }
            if !subs.isEmpty {
                let off: (String, Bool, () -> Void) = ("Off", subtitle == nil && burned == nil, { [weak self] in self?.choose(subtitle: nil) })
                menus.append(menu("Subtitles", "captions.bubble", [off] + subs.map { t in
                    (t.label, t.index == burned || t == subtitle, { [weak self] in self?.choose(subtitle: t) })
                }))
            }
        }
        menus.append(menu("Quality", "slider.horizontal.3", Quality.allCases.map { q in
            (q.label, q == sitting.quality, { [weak self] in
                guard let self, self.sitting.quality != q else { return }
                self.sitting.quality = q
                self.swap()
            })
        }))
        menus.append(sleepMenu(s))
        vc.transportBarCustomMenuItems = menus
    }

    private func sleepMenu(_ s: PlaybackSession) -> UIMenu {
        var choices: [(String, Bool, () -> Void)] = [("Off", sitting.sleep == .off, { [weak self] in self?.setSleep(.off) })]
        if s.live == nil {
            choices.append((s.next == nil ? "End of film" : "End of episode", sitting.sleep == .endOf(itemId: s.itemId), { [weak self] in self?.setSleep(.endOf(itemId: s.itemId)) }))
        }
        for m in [15, 30, 60] {
            var on = false
            if case .at(_, let mins) = sitting.sleep { on = mins == m }
            choices.append(("\(m) minutes", on, { [weak self] in self?.setSleep(.at(Date().addingTimeInterval(Double(m) * 60), minutes: m)) }))
        }
        return menu("Sleep timer", "moon", choices)
    }

    private func setSleep(_ v: Sitting.Sleep) {
        sitting.sleep = v
        rebuildMenus()
    }

    private func menu(_ title: String, _ symbol: String, _ choices: [(String, Bool, () -> Void)]) -> UIMenu {
        UIMenu(title: title, image: UIImage(systemName: symbol), options: .singleSelection, children: choices.map { name, on, run in
            UIAction(title: name, state: on ? .on : .off) { _ in run() }
        })
    }

    private func metadata(_ s: PlaybackSession) -> [AVMetadataItem] {
        func item(_ id: AVMetadataIdentifier, _ value: String) -> AVMetadataItem {
            let m = AVMutableMetadataItem()
            m.identifier = id
            m.value = value as NSString
            m.extendedLanguageTag = "und"
            return m
        }
        var items = [item(.commonIdentifierTitle, s.title)]
        if let t = s.subtitle { items.append(item(.iTunesMetadataTrackSubTitle, t)) }
        if let q = s.qualityPath?.line { items.append(item(.commonIdentifierDescription, q)) }
        return items
    }
}

extension PlaybackController: AVPlayerViewControllerDelegate {
    func playerViewControllerShouldDismiss(_ playerViewController: AVPlayerViewController) -> Bool {
        done()
        return true
    }
}
