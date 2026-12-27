# Edison's server and a friend's server

A friend's install (`deploy/home`) should do everything Edison's server does, except where the difference is on purpose. This page
says which differences those are. The machine-readable list is [`parity.json`](parity.json).

## How it stays that way
- `deploy/setup/src/home.ts` holds the choices friends get. Setup applies them on a new install and again after every update.
- **A friend's own changes stay.** Setup remembers the values it left in Radarr, Sonarr, Seerr, Jellyfin and Bazarr
  (`<data>/config/setup/choices.json`). A setting that no longer has that value was changed by the owner: it is kept, and the setup log says so.
  Addresses, keys, folders and what the hardware needs are not choices, so those are always put right (`deploy/setup/src/choices.ts`).
- `tests/unit/server-parity.test.ts` fails when a friend's value moves away from the list, or when a new choice is not on it.
- The tests can't see Edison's server. After changing something there by hand, run
  `sudo python3 settings-dump.py --check parity.json home-compose.yml` on it (read only; copy `deploy/home/compose.yml` beside it under that name).
  It names every app setting friends don't have and every listed value that changed. Then give friends the same, or add a line with the reason.
  The list's `appDefaults` are settings Edison's server spells out though the app does the same without them. Friends don't need those, and the
  script names one as soon as its value on Edison's server is no longer the default.

## Different on purpose
| What | Edison | A friend | Why |
|---|---|---|---|
| VPN, re-streamed channels, trailer proxy | on | not there | needs a paid VPN; those channels stay hidden without one |
| Web address, Cloudflare sign-in, guest address | own domain | none | each owner's own |
| Torrents, remote paths | on | not there | Usenet only: no VPN |
| Maintainerr | on | not there | the app's own clean-up does it |
| Usenet accounts and connections, subtitle account | own | own | each owner's plan |
| Cache and memory sizes, openings kept in memory | large | by disk and memory | Settings > Setup > Storage and speed |
| Graphics used to convert video | Intel | found by itself | hardware |
| Radarr and Sonarr | one of each | a second pair for 4K | both work; the app uses the main pair |
| File names | own | TRaSH's | only seen in the folders |
| Intro Skipper plugin | no | yes | friends have more here |
| Loudness scan in Jellyfin | on | off | it reads whole films through Usenet |
| Subtitles inside films (Bazarr `embeddedsubtitles`) | on | off | reads whole films; the app reads those tracks itself |
| Pause before converting stops | 90 s | 180 s | 180 is Jellyfin's own; no gain measured |
| Backups kept | 30 | 14 | disk space |
| Phone notifications, GIF key, party link page | own | none | personal keys |
