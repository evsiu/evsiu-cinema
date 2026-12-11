import SwiftUI

/** First run: the home-network server address (same copy and rules as the Samsung/LG packages). */
struct ServerSetupView: View {
    @EnvironmentObject var model: AppModel
    @State private var address = "http://"
    @State private var message: String?
    @State private var busy = false

    var body: some View {
        VStack(alignment: .leading, spacing: 28) {
            Text("Connect to your evsiu Media server").font(Tok.display(56)).foregroundStyle(Tok.ink)
            Text("Use the address on your home network, e.g. http://192.168.1.20:8095, or https://media.evsiu.com if your router’s DNS points it at your server. The Cloudflare tunnel address won’t stream video.")
                .font(Tok.ui(26)).foregroundStyle(Tok.ink2).frame(maxWidth: 1100, alignment: .leading)
            HStack(spacing: 24) {
                TextField("Server address", text: $address)
                    .textContentType(.URL)
                    .keyboardType(.URL)
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
                    .frame(width: 760)
                Button(busy ? "Checking…" : "Connect") {
                    busy = true
                    Task {
                        message = await model.connect(address)
                        busy = false
                    }
                }
                .disabled(busy)
            }
            if let message {
                Text(message).font(Tok.ui(24)).foregroundStyle(Tok.err).frame(maxWidth: 1100, alignment: .leading)
            }
        }
        .padding(Tok.gutter)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
}
