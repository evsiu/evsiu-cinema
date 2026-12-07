# Fetch-to-play, quality and tracks: review of 6 Dec 2026

Live system: 0.17.27-zzo on the NAS, AltMount **v0.4.0** (the older docs say v0.3.2), rclone 1.75.2, Jellyfin 12.4. Everything below marked
**NAS** was read on the NAS on 6 Dec (read-only: the state DB copy, Sonarr / Radarr / Seerr APIs, container logs). Nothing on the NAS was
changed. Older design docs: [pipeline.md](../pipeline.md), [pipeline-assessment-2026-11-05.md](pipeline-assessment-2026-11-05.md),
[audio-language-switch.md](../audio-language-switch.md).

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
| Bytes differ from what the uploader published (damaged release, or a corrupt cache layer) | **new**: PAR2 integrity check after Ready (`integrity.ts`) | damaged release: healed (next release); cache layer: audit `integrity.cache` + log | none: runs in the background, paused while anyone waits on Preparing |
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

What decides the *file* is the arr profile. **7 Dec finding: every file ever fetched was 1080p SDR.** Seerr's defaults were the 1080p
profiles (WEB-1080p / HD Bluray + WEB) and there are no 4K instances on the NAS (no radarr4k / sonarr4k containers, no 4K server in Seerr),
so the "Best quality" lane has nothing behind it and the Dolby Vision / HDR10+ / Atmos handling above never had a source to work with.
The arrs do have TRaSH 2160p profiles ("UHD Bluray + WEB", "WEB-2160p"); nothing used them.

`deploy/truenas/best-quality-profile.py` builds one **"Best available (4K first)"** profile per arr from the 2160p and 1080p TRaSH profiles:
any acceptable 2160p release beats any 1080p one (the arrs rank quality before scores); 1080p only when no 4K exists; upgrades on.
Dolby Vision without an HDR10 base (profile 5) is -10000, because it shows green/purple on the Samsung TV; DV Boost and HDR10+ Boost are
+1000 each, so a DV + HDR10 / HDR10+ hybrid wins and every TV gets its best layer (DV on Fire TV / Apple TV, HDR10+ on Samsung). TRaSH audio
scores (TrueHD Atmos > DTS:X > DD+ Atmos > ... > DD) were added to Sonarr, which had none. `--set-default` makes it Seerr's default (backup
of the old defaults kept for `--undo`); the BFF's own Sonarr adds pick it by name. Remuxes stay opt-in (`--remux`): 40-80 GB, peaks near
80 Mbps, which the TVs' 100 Mbps Ethernet and Wi-Fi do not always sustain, and their TrueHD / DTS:X is converted to E-AC-3 on every TV
here except a Shield-class box, so DD+ Atmos WEB releases sound better on these devices.

Cost and speed: files are virtual, so a 4K file uses no disk and imports like a 1080p one (grab and import are metadata). Devices that
can't show 4K / HDR (the iPhone gets H.264 1080p) get a hardware conversion: the NAS has an Intel Iris Xe (QSV, HEVC 10-bit decode,
tone mapping on). 8K: the app already plays 8K on 8K panels (Samsung 8K / Shield caps), but almost no 8K releases exist, so no profile asks
for it (the optional `8K (4320p)` custom format is in `config/`).

### Request -> Ready on 7 Dec (live, last 25 preparations)
The newest episode was Ready 7.1 s after Play (search 1.9 s, grab -> mounted 2.4 s, library + Ready probe 2.9 s). Typical: search 2-4 s
(NZBgeek answers in 1.3 s on average; Usenet-Crawler 0.45 s), AltMount import 2.5-5 s (2 workers, 5 % segment sample), library + probe 3-4 s.
What is left is the indexer and AltMount's own work; nothing in the app waits on a timer in that path. The open outlier is still the 56 s
library step of 29 Nov (no logs).

## 5. Languages and subtitles

Unchanged and already guarded (see [audio-language-switch.md](../audio-language-switch.md)): in-place audio switching on HLS (BFF AAC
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

## 7. Byte-level damage (7 Dec): what happened and what checks it now

A Percy Jackson episode stopped the Fire TV player 22 minutes in, every time. The release on Usenet was intact: its PAR2 slice MD5s and
every article's yEnc CRC agreed (checked straight against the provider). The damage was added on the NAS by AltMount v0.4.0's NNTP
library (nntppool v5.0.0, [kipsilabs/altmount#1089](https://github.com/kipsilabs/altmount/issues/1089)): when the first bytes of an
article arrive at the edge of an attempt timer, the retry writes the whole article after the first chunk; the CRC covers only the second
copy, so it passes, and AltMount's segment cache stores the spliced buffer and serves it forever. rclone's VFS cache then keeps a copy of
whatever was read. A scan of AltMount's cache found 14 of 41,420 segments spliced (5 episodes, written on 4, 6 and 7 Dec under load).

Fixes: AltMount rebuilt with nntppool v5.0.2 (`deploy/truenas/altmount-fix/`, live since 7 Dec 15:36 UTC), the 14 entries removed, the
affected release's rclone cache dropped. Nothing before playback looked at bytes (triage STAT, fast-fail, the Ready probe all test
availability), so `server/src/pipeline/integrity.ts` now checks each Ready file once against the release's own PAR2: the NZB comes from AltMount's
store (`/altmount-nzbs`, no indexer request), the PAR2 index is 1-2 articles, the file is read through the mount at up to 320 Mbit/s and
pauses while someone waits on Preparing. A differing slice is fetched straight from Usenet to tell a damaged release (healed) from a
corrupt cache layer (reported). Status: `integrity` in the pipeline stats.

## 8. Not verified here

The fixes are covered by unit tests with fakes, not yet by a live Play on the NAS. AltMount's behaviour on RAR sets in 0.4.0 was seen
once (a failure). The 56 s library step of 29 Nov has no logs left (the container was recreated since).
