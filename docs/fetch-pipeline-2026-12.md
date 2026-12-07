# Fetch-to-play, quality and tracks: review of 6 Dec 2026

Live system: 0.17.27-zzo on the NAS, AltMount **v0.4.0** (the older docs say v0.3.2), rclone 1.75.2, Jellyfin 12.4. Everything below marked
**NAS** was read on the NAS on 6 Dec (read-only: the state DB copy, Sonarr / Radarr / Seerr APIs, container logs). Nothing on the NAS was
changed. Older design docs: [pipeline.md](pipeline.md), [pipeline-assessment-2026-11-05.md](pipeline-assessment-2026-11-05.md),
[audio-language-switch.md](audio-language-switch.md).

## 1. Timeline of one Play of a title that is not on the NAS

Medians of the 18 preparations that finished in the last 30 days (`prepare-timings`, **NAS**). The full request to Ready:
**movie p50 17 s, p90 23 s; episode p50 13 s, p90 24 s.** Fastest 8.6 s, slowest 56 s (below).

| Stage | Who | Episode | Movie | What makes it fast |
|---|---|---|---|---|
| request | BFF | ~1 s | ~1 s | coalesced, budget checked in memory |
| adding | Sonarr direct / Seerr to Radarr | 3.8 s | 0.5 s | series added monitoring nothing; Seerr hand-off |
| searching | hedged per-indexer search, triage (NNTP STAT), ladder | 0.5 s | 6.1 s | release ledger push (no search at all), resolve-ahead (grabbed before Play), 2.5 s hedge |
| chosen | grab | 1.1 s | 3.3 s | |
| fetching | AltMount (STATs the articles, publishes virtual files) | 4.6 s | 4.4 s | nothing is downloaded; fast-fail rejects a dead copy in 2 to 5 s |
| importing | arr symlink import | 0.7 s | 0.5 s | AltMount watcher kicks the arr the moment the item completes |
| library + verifying | Jellyfin + Ready probe (3 ranged reads) | 4.4 s | 2.9 s | import webhook lifts the scan throttle, targeted 300 ms lookup |

The progress bar's fallback weights (`shared/prepare-progress.ts` SEED, used only before 3 preparations exist) were guesses of 45 s / 75 s;
they are now these medians. The live server already used history weights (`GET /api/prepare/weights`).

"Nothing on the NAS" holds (**NAS**): the library is 6 symlinks (0 broken, 0 regular video files, 233 KB) pointing into the rclone mount.
The janitor removed 16 episode files today, 2 h 14 min after import, because the person had moved past them (finished-grace rule, 2 h);
resume points and watched marks stay in the ledger.

## 2. What went wrong today, and the fixes in this branch

Replayed from Sonarr's history, AltMount's log and the BFF audit (**NAS**), one series, 6 Dec, UTC:

| Time | Event |
|---|---|
| 12:19:09 | S3E5 prepared ahead (next-episode prewarm), imported 3 s later |
| 12:19:57 | The whole show was requested; `PRIORITISE_FIRST_EPISODE` pushed **S1E1** first (first copy was a RAR set AltMount could not read, the second imported at 12:20:19) |
| 12:20:20 to 12:21:08 | Sonarr grabbed 22 more episodes: S1 and S2 as Italian-first MULTI x265 WEBRip packs, S3E1 to E6 one by one |
| 12:21:59 | The person pressed Get on **S3E6** (already grabbed at 12:21:08, waiting in AltMount's serial queue) |
| 12:22:09 | Our search found 24 results, all of them the release already grabbed; the ladder noted "not found" and the screen said **"Not found on your indexers right now"** |
| 12:22:37 | S3E6 imported. 12:23:12 the person pressed Get again |

| # | Gap | Fix | Test |
|---|---|---|---|
| 1 | A ladder "not found" overrode a status that showed the arr already had a release | `arrHasRelease()` (`shared/prepare-stage.ts`); `withNotFound` in `routes8.ts` forgets the verdict when the arr is grabbed / queued / downloading / importing / verifying | `tests/unit/fetch-pipeline-2026-12.test.ts` |
| 2 | Get on an episode already on its way searched again (indexer queries spent, false not-found) | `EpisodeGetter.inFlight`: a live queue row, or a grab in the last 2 min with no failure / import since, returns `inFlight` without a search; a read error falls through to the search | same |
| 3 | A whole-show request put S1E1 first even while the person was in season 3 | `startEpisodeIdFor`: the profile's last touched episode (resume) or the next one (season sizes from Seerr), inside the asked seasons; S1E1 only when nothing was watched or the series was finished | same |
| 4 | Series the BFF adds to Sonarr got the generic **HD-1080p** profile (no penalties), not the TRaSH **WEB-1080p** one: whichever Sonarr listed first won | `pickQualityProfile`: WEB-1080p, then HD-1080p, then the first; `SONARR_QUALITY_PROFILE_ID` still wins | same |
| 5 | Progress fallback weights were unmeasured | SEED = NAS medians | `prepare-progress`, `loader-fx` |

Gap 4 is why S1 and S2 came as Italian-first x265 WEBRips (custom format score +25 under HD-1080p; WEB-1080p scores x265 (HD),
"Language: Not Original" and bad dual groups at -10000) and S3E1 to E4 as "Bad Dual Groups" releases.

## 3. Failure modes and what catches them

| Failure | Detected by | What happens | Time cost |
|---|---|---|---|
| Release dead / incomplete on the provider | triage STAT before the grab; AltMount fast-fail after | next release; the arr blocklists the dead one | 1.5 s (triage) / 2 to 5 s (fast-fail) |
| RAR / obfuscated release (AltMount 0.4.0 now tries RARs; today's failed with "bad volume number") | AltMount import | `downloadFailed`, next copy | ~5 s |
| Nothing usable on any indexer | ladder (alt titles, year +/-1, packs) | honest "not found", retries 2 min, 10 min, 1 h, then the Researcher | ~30 s |
| The arr already grabbed it (another request) | **new**: queue / recent grab | no second search; status follows the queue | 0 |
| Indexer in failure back-off | indexer keeper | tested and re-enabled (90 s, 3, 9, 27 min) | |
| AltMount / arr not answering | degraded hold | last good state with `stale`, backoff, then a failure with a reason | |
| rclone mount stale or empty | mount guard | nothing is healed, demoted or blocklisted while it is down | |
| File imported with holes | degraded guard + healer | replaced; the screen says "replacing" | |
| Imported file unreadable | Ready probe (3 reads, 8 s cap) | not announced; replaced | |
| Jellyfin slow to list the file | import webhook + targeted lookup (15 s), status polls after | today's slowest episode (29 Nov, 56 s) sat 55 s at this step: **open**, needs a log of the next occurrence | up to 55 s |
| Whole show queued in front of the wanted episode | **new**: start episode first | the episode you will watch is grabbed first; the rest still queue serially (AltMount) | was 89 s today |
| Played file evicted, person comes back | release ledger push | same release, no search, resume point kept | ~10 s |

## 4. Best quality per device

Per-device capabilities are probed, then turned into a Jellyfin DeviceProfile (`shared/quality/caps.ts`, `profile.ts`). Direct play first;
an unsupported audio track is converted (E-AC-3 5.1 where it passes through, else AAC) with the video copied.

| Device | Video | HDR | Audio | Source of the caps |
|---|---|---|---|---|
| Fire TV 4K (sideloaded app) | HEVC Main10, AV1/VP9 if the decoder lists them, 4K | HDR10, HDR10+, DV (P5 only if `dvheStn`), HLG | passthrough of AC-3 / E-AC-3 / Atmos (JOC), TrueHD / DTS(-HD) when the HDMI sink says so | Media3 `DeviceProbe.kt` -> `Caps.kt` |
| Apple TV 4K | HEVC Main10, 4K | HDR10, DV, HLG; HDR10+ on AppleTV14,1+ | E-AC-3 Atmos (as Dolby MAT), AC-3, FLAC, LPCM; TrueHD / DTS converted to E-AC-3 5.1 | `Caps.swift` |
| Samsung Tizen | HEVC Main10, AV1, 4K (8K on 8K panels) | HDR10, HDR10+, HLG; DV plays its base layer | AC-3 / E-AC-3 / Atmos passthrough over eARC; no DTS / TrueHD | class rules + Samsung APIs |
| LG webOS (web app) | what MediaCapabilities says (usually HEVC Main10 4K) | HDR10 | Dolby only when MediaCapabilities proves it; no DV / Atmos passthrough for web apps (LG limit) | probes |
| Browsers | probes; Safari HEVC + DV, Chrome per probe | per probe | Safari decodes E-AC-3; Chrome only with a proven Dolby decoder | probes |
| iPhone | H.264 1080p (HEVC remuxes failed on device) | none | AAC stereo | class rule |

What decides the *file* is the arr profile: "Play now" is WEB-1080p (episodes) / HD Bluray + WEB (films) in Seerr's defaults, "Best quality"
goes to the 4K instances (Remux + WEB 2160p, lossless audio). The 4K lane is admin-only for single episodes (`EPISODE_GET_4K`).

## 5. Languages and subtitles

Unchanged and already guarded (see [audio-language-switch.md](audio-language-switch.md)): in-place audio switching on HLS (BFF AAC
renditions), Tizen (AVPlay tracks) and Safari direct play (`audioTracks`); a held-frame reload at the same second elsewhere. A/V sync of
the sidecar is held to 20 ms or less by tests. Subtitles are never burned in unless asked: text as WebVTT, ASS via libass, PGS drawn on a
canvas. The iPhone (TS HLS) still reloads on an audio switch; the device-only steps to change that are in that document.

## 6. Proposed changes that need Edison's OK (not made)

1. **Sonarr: move the one series it holds from HD-1080p to WEB-1080p.** New series get WEB-1080p with
   fix 4. Recommended.
2. **Sonarr: give the WEB-1080p profile the Multi-audio (+25) / Multi-subs (+10) scores** the other profiles have (WEB-2160p has them,
   WEB-1080p does not), via `config/recyclarr.yml` so recyclarr keeps it. Recommended if multi-language episodes matter.
3. **Whole-show requests: ask Seerr for the season being watched first and the rest later** (or not at all, since retention removes
   past seasons within hours anyway). Today 23 episodes were fetched for one person watching S3, and 16 were deleted 2 h later. Fix 3
   removes the delay; this would remove the churn. Needs a product decision.

## 7. Not verified here

The fixes are covered by unit tests with fakes, not yet by a live Play on the NAS. AltMount's behaviour on RAR sets in 0.4.0 was seen
once (a failure). The 56 s library step of 29 Nov has no logs left (the container was recreated since).
