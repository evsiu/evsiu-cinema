# What is checked, on what

Every feature against every device, connection and kind of file, and what no automatic check can prove. Add a row with a new feature.
How a change reaches each device: [every-device.md](every-device.md).

**Where the checks run.** *Chromium* = `playwright.config.ts` (about 150 specs, desktop and TV layout). *Safari, Firefox* =
`playwright.features.config.ts` (the everyday features) and `playwright.xbrowser.config.ts` (player, pages, speed). *Phones, Edge,
Samsung* = `playwright.xbrowser.config.ts` (iPhone and iPad size on Safari's engine, Android phone, real Edge, Samsung's Chromium 85).
*TV apps* = `tv-emulators.yml` (Fire TV level Android 11, Google TV 14, the Zidoo app) and `e2e-engines/` (every page on the Zidoo's engine).

| Feature | Chromium | Safari, Firefox | Phones, Edge, Samsung | TV apps |
|---|---|---|---|---|
| Play, pause, skip, drag the bar, chapters | yes | yes | yes | play, pause, skip, resume |
| Sound and subtitle languages (what is heard and drawn) | yes | yes | yes | yes |
| Quality, speed, sleep, volume | yes | yes | quality, speed, sleep | no |
| Next episode, mini player, resume, start over | yes | yes | yes | resume |
| Live channels, guide, favourites, rewind | yes | play, guide, search | play, guide, search | open a channel |
| Search, title, person, collections, tiles | yes | yes | pages open, search | pages open |
| My List, Continue Watching, manage, remove | yes | yes | My List | no |
| Getting a title, the Preparing screen, cancel | yes | cancel | no | no |
| Saving on the device, playing it offline, deleting it | yes | yes, where the browser can store a film | no | no (the TV app has its own code, unit tests only) |
| Sports, leagues, recording a game | yes | yes | pages open | pages open |
| Watch party, two homes | yes | yes | no | no |
| Settings, profiles, Setup | yes | yes | one setting, pages open | pages open |
| Casting | yes (Google Cast) | the button is not offered (Google makes it for Chrome and Edge only; Safari has AirPlay) | no | no need |
| Remote control: every page reachable, Back | yes | no need | Home on Samsung | Back, open, play |

**Traps the test browsers taught us (24 Dec 2026).** A press during a page fade lands on `<html>` (`fadePress.ts` hands it on). Firefox lays
its own "Pop out" button on a video and takes the presses under it. A page that is closing is refused locks at once, so never ask again in a
loop. Code that arrives late must not wrap what is already on the page: it is made anew and loses the keyboard. Reload in a test with
`e2e/support/reload.ts`.

## Speed and looks

| What | Chromium | Every browser | Real devices |
|---|---|---|---|
| Play to picture, skip to a loaded and an unloaded spot | yes | limit per browser, at home and over a phone's connection (`speed.xbrowser.spec.ts`) | timed by the app itself, `GET /api/feel` |
| Not slower than the version before | 30 presses, phone at home and away, TV, desktop, on every pull request (`speed.yml`, `scripts/speed-gate.mjs`); integration against the last release | no | |
| Page to content, button to change | `b9-perf`, `b7-perf` | limit per browser | timed by the app itself |
| Headings, long names, dots and cards look right on every page | `page-looks.spec.ts`, phone to TV | no | |
| One slow part never holds a page | `slow-part.live.spec.ts`, every page and every request | no need | |
| Frames while moving with the remote | `b7-perf` | no | the TV's own report |

## Connection

| | Checked |
|---|---|
| Home network | every spec |
| Phone's connection (150 ms, 6 Mbit/s) | start and skips on every browser |
| Away, through the tunnel or Tailscale | which quality and address is picked (unit and contract tests); real speed only by the app's own timing |
| Connection lost and back | player recovery, offline downloads (Chromium, Safari, Firefox) |

## Kind of file

| | Checked |
|---|---|
| H.264, HEVC, AV1, VP9; 1080p, 4K, 8K; SDR, HDR10, HLG, Dolby Vision 5, 7, 8 | what each device is sent: played as it is, repacked or converted (`matrix.test.ts`, every device class) |
| AAC, AC3, E-AC3, Atmos, DTS, TrueHD, FLAC; mono to 7.1.4 | the same, and the level of every speaker after a conversion (`speakers.test.ts`) |
| Text, styled and Blu-ray subtitles | drawn on every browser (`tracks.xbrowser.spec.ts`) |
| Picture and sound in step | `av-sync.yml`, every path, 20 ms |

## Only a real device can prove

- **iPhone and iPad:** Safari's own video decoder and full-screen player, AirPlay, low-power mode, a phone moving between Wi-Fi and cellular. The checks use Safari's engine on Linux.
- **Samsung and LG sets:** their video decoders, HDR, and how smooth the pages are on the set's processor.
- **Fire TV and Zidoo:** Dolby Vision, Dolby and DTS sound going out to the soundbar, the display switching to 24 Hz, frames per second on the real chip.
- **Any TV or soundbar:** what the room hears (a soundbar that needs a moment after a skip).
- **Cellular:** the real speed and delay. An iPhone does not tell a page which connection it is on.
- **The live library:** real titles, artwork and channel lists have shapes the made-up ones lack. Look at every page of a running server at phone, iPad, desktop and TV size after a large change to the pages.

---

[← Docs index](README.md) · [Project README](../README.md)
