# Known gaps and unverified areas

What is not built yet, and what has only been tested against fakes rather than the real services or hardware.

- **AVPlay** engine for Tizen HDR/DV/Atmos passthrough ([tizen.md](tizen.md)). Voice search uses the Web Speech API, which Tizen does not
  provide; the Samsung voice framework is not wired.
- **Leaving Soon** in live mode reads Maintainerr's API (`MAINTAINERR_URL`, round 8); contract-tested against a fake,
  not yet against a real Maintainerr.
- **Downloads** (offline): fully simulated in MockSource. Live mode only records the intent; real offline playback needs a
  native shell (iOS/Android) or a Cache Storage downloader for Jellyfin's `/Items/{id}/Download`.
- **Notifications**: "Notify me when it's ready" is watched by the BFF and delivered in-app and as Web Push (VAPID, round 8);
  push delivery to a real phone / browser push service is unverified here.
- **Sports** in live mode lists Jellyfin items in a Sports genre, links them to Live TV programmes by title and time, and
  adds Sportarr's upcoming fixtures (`SPORTARR_URL`, round 8; contract-tested against a fake only).
- **Round 5, unverified against the real services:** Jellyfin's user admin endpoints (create, policy, password, the
  base64 `POST /UserImage` body), the parental-rating scores used for kids limits, Jellyfin Live TV with a real
  HDHomeRun / M3U tuner (timers, recordings, `LiveStreams/Close`), reusing a cached PlaybackInfo with a fresh
  PlaySessionId, Seerr's user import / quota settings, Radarr/Sonarr tag edits as Maintainerr sees them, and every
  constant in the start-path simulation except the storage tiers (measured locally). All were exercised against fakes
  checked against `@jellyfin/sdk` 1.0.0 paths and the Seerr / Radarr / Sonarr OpenAPI specs.
- **Live TV in a desktop browser**: ATSC 1.0 is MPEG-2 + AC-3, which browsers can't decode — Jellyfin transcodes it
  (1080i → deinterlace). The TV's native player could direct-play the TS through AVPlay, which isn't wired yet.
- **Ratings** for titles that aren't on the NAS are kept in the state DB (round 8); Jellyfin `Likes` for owned titles.
- **Kids profile + TMDB**: Seerr results carry no certification, so kids profiles only see TMDB results in Family or Animation
  genres. Owned items are filtered by Jellyfin's own parental controls.
- **Audio track switching**: hls.js switches renditions when the stream has several. On direct play the BFF re-requests
  PlaybackInfo with `AudioStreamIndex` at the current position. MockSource has a single real audio track.
- QuickConnect login is not exposed in the UI (the SDK supports it).
- **Sessions** (round 10) are durable: an update or a restart signs nobody out (state DB, Jellyfin token sealed with the
  install secret). A session that really ended (logout elsewhere, password change, idle > `SESSION_IDLE_DAYS`) signs in
  again in place: silently for a profile without a PIN, through an inline PIN / password sheet otherwise.
- **Round 4, unverified against the real services:** TMDB from the browser, Seerr's handling of `watchProviders` /
  certification range params, the real provider names in `/watchproviders`, and Netflix's live TSVs were all exercised
  against fakes built from their documented formats (Seerr's OpenAPI spec, Netflix's TSV headers, tmdb-ts types); none of
  them was reachable from this build environment. Trakt (optional in the spec) is not implemented. The search page's
  empty state shows recent searches and suggestions, not live "trending searches". Previews (hero, title page, expanded
  tile) play a Jellyfin local trailer when the NAS has one, else TMDB's YouTube trailer through the IFrame API (round 9/10:
  shown only after 3 s of clean playback, sound on by default after a user activation, volume slider on desktop); the
  real YouTube player's chrome timing is unverified here (the e2e uses a stubbed API).
- **Needs real hardware/services to validate:** the warming rate against a real AltMount/rclone mount, ffprobe on a real
  remux head, AVPlay-free HEVC/HDR playback and the two-decoder check on the S95, PGS/ASS rendering cost on the TV, the
  Maintainerr rule, and Cloudflare Access headers. The tests use fakes built from older Jellyfin source (10.11.11), jellyfin-web,
  Seerr and Maintainerr sources (TESTING.md lists what was checked against what).
- **Lossless audio on the S95:** Samsung apps can't bitstream TrueHD and Samsung has no DTS, so Best quality on the TV
  gets E-AC-3 5.1 (no Atmos objects); the explainer offers Send to Shield. Verifying passthrough needs the real TV.
- **Watch Together** in mock mode syncs tabs of one browser (BroadcastChannel); live mode uses Jellyfin SyncPlay over the
  BFF (REST + an SSE relay of the SyncPlay WebSocket messages).

---

[← Docs index](README.md) · [Project README](../README.md)
