// WebVTT over the picture. AVPlayer can't load a subtitle file beside a stream, so the app reads the server's cues and draws them.
import UIKit

struct Cue: Equatable {
    let start: Double
    let end: Double
    let text: String
}

enum VTT {
    /** "01:02:03.450" or "02:03.450" */
    static func seconds(_ s: Substring) -> Double? {
        let parts = s.split(separator: ":")
        guard (2...3).contains(parts.count) else { return nil }
        var total = 0.0
        for p in parts {
            guard let n = Double(p.replacingOccurrences(of: ",", with: ".")) else { return nil }
            total = total * 60 + n
        }
        return total
    }

    static func parse(_ file: String) -> [Cue] {
        var cues: [Cue] = []
        let blocks = file.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n\n")
        for block in blocks {
            let lines = block.split(separator: "\n", omittingEmptySubsequences: true)
            guard let at = lines.firstIndex(where: { $0.contains("-->") }) else { continue }
            let times = lines[at].components(separatedBy: "-->")
            guard times.count == 2,
                  let from = seconds(Substring(times[0].trimmingCharacters(in: .whitespaces))),
                  let toText = times[1].split(separator: " ", omittingEmptySubsequences: true).first,
                  let to = seconds(toText) else { continue }
            let text = lines[(at + 1)...].joined(separator: "\n")
                .replacingOccurrences(of: "<[^>]+>", with: "", options: .regularExpression)
                .replacingOccurrences(of: "&lt;", with: "<")
                .replacingOccurrences(of: "&gt;", with: ">")
                .replacingOccurrences(of: "&nbsp;", with: " ")
                .replacingOccurrences(of: "&amp;", with: "&")
            if !text.isEmpty { cues.append(Cue(start: from, end: to, text: text)) }
        }
        return cues.sorted { $0.start < $1.start }
    }

    /** the lines on screen at `t` */
    static func text(_ cues: [Cue], at t: Double) -> String {
        cues.lazy.filter { $0.start <= t && t < $0.end }.map(\.text).joined(separator: "\n")
    }
}

final class SubtitleLabel: UILabel {
    init(in host: UIView) {
        super.init(frame: .zero)
        numberOfLines = 0
        textAlignment = .center
        font = UIFont(name: "IBMPlexSans-SemiBold", size: 46) ?? .systemFont(ofSize: 46, weight: .semibold)
        textColor = .white
        layer.shadowColor = UIColor.black.cgColor
        layer.shadowOpacity = 1
        layer.shadowRadius = 5
        layer.shadowOffset = CGSize(width: 0, height: 2)
        accessibilityIdentifier = "subtitle"
        translatesAutoresizingMaskIntoConstraints = false
        host.addSubview(self)
        NSLayoutConstraint.activate([
            centerXAnchor.constraint(equalTo: host.centerXAnchor),
            widthAnchor.constraint(lessThanOrEqualTo: host.widthAnchor, multiplier: 0.8),
            bottomAnchor.constraint(equalTo: host.bottomAnchor, constant: -90),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("not used") }
}
