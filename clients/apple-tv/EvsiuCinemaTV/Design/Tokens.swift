// Taliesin tokens (web/src/styles/tokens.css, Midnight theme) and the app's typefaces (Jost display, IBM Plex Sans UI).
import SwiftUI

extension Color {
    init(hex: UInt32, alpha: Double = 1) {
        self.init(.sRGB, red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255, blue: Double(hex & 0xFF) / 255, opacity: alpha)
    }
}

enum Tok {
    static let bg = Color(hex: 0x0E0F14)
    static let bg2 = Color(hex: 0x13141A)
    static let surface = Color(hex: 0x1B1C23)
    static let well = Color(hex: 0x24252D)
    static let line = Color(hex: 0x2D2E37)
    static let ink = Color(hex: 0xF5F1EA)
    static let ink1 = Color(hex: 0xE6E1D7)
    static let ink2 = Color(hex: 0xAFA99B)
    static let ink3 = Color(hex: 0x6E6F77)
    static let seal = Color(hex: 0xDB8675)
    static let media = Color(hex: 0x4DA6B5)
    static let ok = Color(hex: 0x9DA073)
    static let wait = Color(hex: 0xE3B270)
    static let err = Color(hex: 0xCB484C)
    /** 4rem at 1080p = 64 pt on tvOS (1920×1080 points) */
    static let gutter: CGFloat = 64
    static let radius: CGFloat = 14
    static let radiusLarge: CGFloat = 22

    static func display(_ size: CGFloat) -> Font { .custom("Jost-Medium", size: size) }
    static func displayLight(_ size: CGFloat) -> Font { .custom("Jost-Regular", size: size) }
    static func ui(_ size: CGFloat) -> Font { .custom("IBMPlexSans-Regular", size: size) }
    static func uiBold(_ size: CGFloat) -> Font { .custom("IBMPlexSans-SemiBold", size: size) }
}

/** availability as mark + word, like the web app (never colour alone) */
struct AvailabilityBadge: View {
    let availability: Availability

    var body: some View {
        let (word, color): (String, Color) = {
            switch availability.state {
            case "ready", "partial": return ("Ready", Tok.ok)
            case "preparing": return ("Preparing", Tok.wait)
            case "requested": return ("Requested", Tok.wait)
            case "unavailable": return ("Unavailable", Tok.err)
            default: return ("On demand", Tok.media)
            }
        }()
        HStack(spacing: 8) {
            Circle().fill(color).frame(width: 10, height: 10)
            Text(word).font(Tok.uiBold(20)).foregroundStyle(Tok.ink1)
        }
    }
}

/** poster / backdrop / still from a BFF ImageRef (signed /api/img links), with a token-coloured placeholder */
struct ArtView: View {
    let image: ImageRef?
    let client: BFFClient?
    var label: String = ""

    var body: some View {
        switch image {
        case .url(let u):
            AsyncImage(url: client?.url(u)) { phase in
                switch phase {
                case .success(let img): img.resizable().scaledToFill()
                default: placeholder
                }
            }
        default:
            placeholder
        }
    }

    private var placeholder: some View {
        ZStack {
            LinearGradient(colors: [Tok.well, Tok.surface], startPoint: .topLeading, endPoint: .bottomTrailing)
            Text(label).font(Tok.display(22)).foregroundStyle(Tok.ink2).multilineTextAlignment(.center).padding(12)
        }
    }
}
