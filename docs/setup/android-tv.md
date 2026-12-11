# Google TV, Android TV, NVIDIA Shield

Covers TVs with Google TV built in (Hisense, TCL, Sony, Philips), Google TV boxes (Google TV Streamer, Chromecast with Google TV),
Android TV sets and the NVIDIA Shield. It's the same app as the Fire TV one.

## Install (once)

1. **Turn on developer options:** **Settings › System › About**, scroll to **Android TV OS build** and press **OK** 7 times.
   (Some Hisense models: **Settings › Device Preferences › About › Build**.)
2. Install **Downloader** (by AFTVnews) from the Play Store.
3. **Settings › Apps › Security & restrictions › Unknown sources › Downloader › On.**
4. Open Downloader, type your server's address followed by `/get/googletv` (for example
   `http://192.168.1.50:8095/get/googletv`) and choose **Go**, then **Install**.
5. Open **evsiu Media** (in **Apps › Your apps**; hold **OK** › **Add to favourites** to pin it) and type the address the
   installer printed, with its port, e.g. `192.168.1.50:8095` (without the port it can't find the server). Pick your profile.

No Downloader? Install **Send Files to TV** on the TV and on your phone and send the APK from the phone.

Updates arrive by themselves: **Settings › This TV › Check for updates**.

## Best picture and sound

- **Settings › Display & Sound › Advanced display settings › Match content frame rate › Always.** Google's default
  ("Seamless only") skips the switch to 24p on most TVs. On the Google TV Streamer also turn on **Match content dynamic range**.
- **Settings › Display & Sound › Audio › Surround sound › Auto** (or Manual with Dolby Digital Plus / Atmos ticked), so a
  soundbar gets Dolby Atmos untouched.
- Soundbar trouble (crackling rear speakers, no sound)? See [Soundbar](README.md#soundbar).

Dolby Vision and HDR10+ show up when the TV's panel has them.
