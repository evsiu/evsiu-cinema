// What the person set for this sitting (the web player's sitting.ts, the Android app's core/Sitting.kt): the next episode, a language
// or quality switch and a reconnect all start a new session, and none of them may lose it.
import Foundation

/** Streaming quality, the web app's ladder (shared/quality/caps.ts) */
enum Quality: String, CaseIterable {
    case auto, original
    case q2160 = "2160p", q1080 = "1080p", q720 = "720p", q480 = "480p"

    struct Step {
        let width: Int
        let height: Int
        let mbps: Double
    }

    var step: Step? {
        switch self {
        case .auto, .original: return nil
        case .q2160: return Step(width: 3840, height: 2160, mbps: 40)
        case .q1080: return Step(width: 1920, height: 1080, mbps: 20)
        case .q720: return Step(width: 1280, height: 720, mbps: 8)
        case .q480: return Step(width: 854, height: 480, mbps: 3)
        }
    }

    var label: String {
        switch self {
        case .auto: return "Auto"
        case .original: return "Original"
        case .q2160: return "4K"
        default: return rawValue
        }
    }
}

@MainActor
final class Sitting {
    static let shared = Sitting()

    enum Sleep: Equatable {
        case off
        case at(Date, minutes: Int)
        /** belongs to the episode or film it was set on */
        case endOf(itemId: String)
    }

    var sleep: Sleep = .off
    private var speeds: [String: Float] = [:]

    /** the speed belongs to a title: every episode of the show has it, another film starts at normal speed */
    func speed(titleId: String) -> Float { speeds[titleId] ?? 1 }
    func setSpeed(_ value: Float, titleId: String) { speeds[titleId] = value > 0 ? value : 1 }

    func opened(itemId: String) {
        if case .endOf(let id) = sleep, id != itemId { sleep = .off }
    }

    /** true once, when the timer has run out */
    func due(_ now: Date = Date()) -> Bool {
        guard case .at(let end, _) = sleep, now >= end else { return false }
        sleep = .off
        return true
    }

    /** kept between launches, like the web app's settings */
    var quality: Quality {
        get { Quality(rawValue: UserDefaults.standard.string(forKey: "quality") ?? "") ?? .auto }
        set { UserDefaults.standard.set(newValue.rawValue, forKey: "quality") }
    }

    /** the subtitle language last picked; nil = off */
    var subtitleLanguage: String? {
        get { UserDefaults.standard.string(forKey: "subtitleLanguage") }
        set { UserDefaults.standard.set(newValue, forKey: "subtitleLanguage") }
    }
}
