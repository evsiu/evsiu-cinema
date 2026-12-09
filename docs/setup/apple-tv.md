# Apple TV

The Apple TV app has to be installed from a Mac with Xcode (Apple doesn't allow downloading it from a server).

1. On a Mac: install **Xcode**, open `clients/apple-tv` from this repository, and sign in with your Apple ID
   (Xcode › Settings › Accounts).
2. On the Apple TV: **Settings › Remotes and Devices › Remote App and Devices**, then pair it in Xcode
   (Window › Devices and Simulators).
3. Pick the Apple TV as the run target and press **Run**. Enter your server's address once.

A free Apple ID keeps the app for 7 days (then press Run again); a paid developer account keeps it a year.
Details: [clients/apple-tv/APPLE-TV.md](../../clients/apple-tv/APPLE-TV.md). No Mac? Use Infuse or Swiftfin with the
Jellyfin address instead (`http://<your server>:8096`).
