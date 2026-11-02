# Live TV start-up (time to first frame)

Branch `live`, 2026-11-02. Code: `server/src/livestart.ts` (pure core), the relay in `server/src/app.ts` (`liveRelay`, `startChannel`,
`POST /api/live/warm`), `server/src/iptvorg.ts` (history, codec check), `web/src/player/Player.tsx`, `web/src/pages/live.tsx`,
`shared/live/warm.ts`, `scripts/live-bench.mjs`, `scripts/live-sim.ts`.

## 1. What a tile press cost before (file:line at commit a183616)

| # | Step | Wait | Where |
|---|------|------|-------|
| 1 | `POST /api/play` -> `avcUrlFor`: codec check (full master fetch) of the channel's first stream, **before** the token exists and before the relay starts | up to **8 s** on a slow origin, once per 6 h per stream, lost on every restart (cache was memory only), result cached even when it was a timeout | `catalog.ts:1523`, `iptvorg.ts avcUrlFor`, `streamrank.ts:50` |
| 2 | hls.js lib chunk, `loadSource` | one lazy chunk | `player/hls.ts` |
| 3 | Master request -> relay race. The remembered winner was per **play token** (`catalog.liveChosen`), so every new tune-in started the best-ranked stream again, however dead it was | a dead-but-hanging best stream costs **2.5 s** per tune-in, forever; a stream that answered 404 in 80 ms still made the next one wait the **fixed 2.5 s** stagger | `app.ts:1217-1241` |
| 4 | The race counted a stream as the winner when its playlist **headers** arrived (`r.ok`): no body check, no look at renditions or segments | a stream whose playlist answers but whose segments never come was handed to the player: it waited `fragLoadingTimeOut` 25 s x 4 retries | `app.ts:1234` |
| 5 | Master -> rendition playlist -> first segment, three sequential origin round trips behind the player | 2 extra origin RTTs + a browser <-> BFF hop each | hls.js |
| 6 | Read-ahead cached "the newest three" segments of a playlist, but hls.js starts `liveSyncDurationCount` (5) behind the edge, i.e. the 5th from last: the first segment was always a cache **miss** (verified with hls.js 1.7.3 in Chromium against a fake origin) | one more origin round trip + download | `app.ts:1272` |
| 7 | `startLevel: -1` in the live config: hls.js then starts on the **lowest** rendition (to test bandwidth), shows it, then loads the best rendition's playlist and the first segment again (verified in Chromium) | an extra playlist + segment, and a soft first picture | `Player.tsx:741` |
| 8 | Dead channel: every candidate fails -> 504; hls.js retries the manifest 5 x, then the recovery policy retries 3 x, then up to 6 new sessions, each re-running the race | minutes of spinner, then "Lost the connection to the NAS" | `Player.tsx` config, `shared/player-recovery.ts` |
| 9 | undici closes idle connections after 4 s; a live playlist is polled every 6-10 s, so every poll through the VPN proxy paid a new CONNECT + TLS | ~100-400 ms per poll | `egress.ts:10` |
| 10 | The sweep probed every channel again every refresh | wasted sweep time | `iptvorg.ts probeAll` |

## 2. What changed

* **One pass on the server** (`resolveCandidate`): playlist -> the rendition the player starts on (best H.264 up to ~19 Mbit/s) -> that
  rendition's playlist -> the segment hls.js starts on, which lands in the segment cache. The master still lists **every** rendition; the
  rendition playlist and the first segment reach the player from RAM. A candidate only wins when its first segment actually arrived.
* **Race** (`planRace`/`raceCandidates`): a failed candidate starts the next one at once (fail-fast); the stream that delivered last time
  (persisted, `live-history.json`, 12 h) starts at once and the best-ranked one still starts with it, and a better-ranked stream that is
  running gets 1 s (3 s when its playlist already answered) after a worse one finished, so quality is not traded for a few hundred ms.
  Head start for the others: 2.5 s as before when nothing is known, `1.25 x last time + 0.5 s` (2.5-6.5 s) when the channel is known.
  Losers are aborted. A stream that had not delivered after 3 s while another did is tried last for 10 minutes.
* **Fallback, not failure**: if no candidate delivers a first segment in 12 s the best playlist-only answer is returned (as before).
  No candidate at all -> `503 channel_unavailable`; the player shows "This channel isn't on air right now" within seconds instead of retrying
  for minutes; the relay answers retries at once for 12 s.
* **Prewarm** (`POST /api/live/warm`, `shared/live/warm.ts`): the guide asks when the focus has rested 0.5 s on a channel (D-pad tile or
  guide row). One at a time, 1.5 s apart, 10 a minute, a channel once per 8 s, nothing while any stream was served in the last 5 s;
  the result lives 10 s. Client side has its own caps (2.5 s gap, 9 s per channel).
* **Player**: `startLevel: -1` removed (start on the best rendition; `liveSafeStart` makes a channel whose best rendition took > 2.5 s to its
  first segment last time start low and step up, as before), `startFragPrefetch`, manifest retries 5 -> 2, and a 503 from the relay ends in the
  "not on air" message.
* **Smaller**: codec check capped at 2.5 s on the play path (continues in the background, now persisted), proven-alive streams skipped by the
  next sweep for 3 h, 30 s keep-alive to origins through the proxy.

## 3. Measuring

`scripts/live-sim.ts` is a simulation on a fake origin (not the real service). `scripts/live-bench.mjs` measures the real one:
`node scripts/live-bench.mjs --session <token> --all` (about an hour for ~1500 channels at the default pace; `--sample 100` for a quick one).
