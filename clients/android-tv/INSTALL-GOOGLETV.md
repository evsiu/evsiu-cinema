# Installing evsiu Media on Google TV

Covers TVs with Google TV built in (Hisense, TCL, Sony, Philips) and Google TV boxes (Google TV Streamer, Chromecast with Google
TV). It is the same app as the Fire TV one: the Fire-only parts (Amazon's install screen, Alexa media commands) switch themselves
off, and the player measures what this TV and soundbar can do (Dolby Vision, HDR10+, Atmos passthrough) when it starts.

You need the TV on the home network and the NAS serving the app (open `http://<NAS-IP>:8473/get/googletv` on your computer: it
should download `evsiu-cinema-androidtv.apk`).

## 1. Allow installs (once)

1. **Settings → System → About**. Scroll to **Android TV OS build** and press **OK 7 times** until it says you are a developer.
   (On some Hisense models: **Settings → Device Preferences → About → Build**.)
2. Install **Downloader** by AFTVnews from the Google Play Store on the TV (search "Downloader").
3. **Settings → Apps → Security & restrictions → Unknown sources → Downloader → On.**

## 2. Install evsiu Media

1. Open Downloader, select the address box and type `http://<NAS-IP>:8473/get/googletv`, then **Go**.
2. When the installer asks, choose **Install**, then **Done** (Downloader offers to delete the file: yes).
3. The app is in **Apps → Your apps**. To put it on the home screen: highlight it, hold **OK**, **Add to favourites**.

No Downloader? Install **Send Files to TV** on the TV and your phone and send the APK from the phone instead.

## 3. First start

The app asks for the server address (`http://<NAS-IP>:8473`). It checks the server and refuses the Cloudflare tunnel address,
because video only streams on the home network. Then it's the usual profile picker.

## Best picture and sound

- **Settings → Display & Sound → Advanced display settings → Match content frame rate → Always** (Google's default "Seamless only"
  skips the switch to 24p on most TVs). On the Google TV Streamer also turn on **Match content dynamic range**.
- **Settings → Display & Sound → Audio → Surround sound → Auto** (or Manual with Dolby Digital Plus / Atmos ticked) so the soundbar
  gets Atmos untouched. If the rear speakers crackle, the player's **Info → Soundbar audio** has the same Dolby Digital 5.1 fallback
  as the Fire TV.
- A TV with Google TV built in plays through its own panel, so Dolby Vision and HDR10+ show up when the panel has them.

## Updates

The app checks the NAS for a newer build (at most every 6 hours, never while a video plays) and offers it on screen. The first
update asks once to **allow this source**: choose **Settings**, switch **evsiu Media** on, press Back, then **Install**. After that
updates are two presses. **Settings → This TV → Check for updates** checks right away.

## Remote

D-pad and OK move and select, **Back** goes back (on the profile picker it leaves the app), Play/Pause, Rewind and Fast-forward work in
the player, and the **Captions** key (on remotes that have one) opens subtitles. Holding the Assistant button and saying
"Play <title> on evsiu Media" works on devices that pass voice searches to apps.

## Tested

The same build runs on the Google TV (Android 14) and Android TV 11 emulator images in CI on every change to the app
(`.github/workflows/tv-emulators.yml`: install, home-screen entry, server screen, profile picker, D-pad, a play, the
"Install unknown apps" screen). It has not been on a real Hisense or Google TV Streamer yet.
