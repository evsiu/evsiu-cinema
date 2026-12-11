# LG TVs (webOS)

The easiest way is a Google TV or Fire TV stick in the TV's HDMI port ([android-tv.md](android-tv.md),
[fire-tv.md](fire-tv.md)). It also plays Dolby Vision and DTS, which LG's web apps can't.

LG's own app goes in through **Developer Mode** and needs a computer on the same network, once. After that it updates by
itself: the app shows your server's own pages, so every server update reaches the TV.

## Install (once)

1. Make a free **LG developer account** at webostv.developer.lge.com.
2. On the TV: **LG Content Store › search "Developer Mode" › Install**. Open it, sign in with that account and turn on
   **Dev Mode Status** (the TV restarts). Open it again and turn on **Key Server**. Note the TV's IP address and the
   passphrase it shows.
3. On the computer, in a copy of this repository: download `com.evsiu.cinema_<version>_all.ipk` from the
   [tv-latest release](https://github.com/evsiu/evsiu-cinema/releases/tag/tv-latest), then run:
   ```bash
   npm ci --prefix clients/webos
   npx --prefix clients/webos ares-setup-device -a tv -i "host=<TV-IP>" -i "port=9922" -i "username=prisoner"
   npx --prefix clients/webos ares-novacom --device tv --getkey      # type the passphrase from the TV
   npx --prefix clients/webos ares-install --device tv com.evsiu.cinema_<version>_all.ipk
   npx --prefix clients/webos ares-launch --device tv com.evsiu.cinema
   ```
4. On the TV, type the address the installer printed, with its port (e.g. `http://192.168.1.50:8095`), press **OK** and pick
   your profile.

To change server later: **Settings › Server address**.

## Keep Developer Mode on (about once a month)

LG ends Developer Mode after **1000 hours (about 41 days) and then removes the app**. Before then, open the Developer Mode
app on the TV and choose **Extend**, or run from the computer:

```bash
npx --prefix clients/webos ares-launch --device tv com.palmdts.devmode -p '{"extend":true}'
```

If it lapses, turn Dev Mode on again and repeat step 3.

## Best picture and sound

- 4K, HDR10 and HLG play on UHD models. Dolby Vision titles play in HDR10 (LG doesn't give web apps Dolby Vision).
- Dolby Digital and Dolby Digital Plus (Atmos) go to the soundbar untouched: set the TV's **Sound › Digital Sound Out** to
  **Passthrough** for an eARC soundbar.
- Soundbar trouble? See [Soundbar](README.md#soundbar).

More detail (remote keys, how the app works): [clients/webos/README.md](../../clients/webos/README.md).
