# Finding the ad breaks of CNN (no signalling) from the picture

Branch `break-detect`. Question: can a RELIABLE server-side detector be built for CNN-like channels whose playlist carries no break marker
(docs/ads-timing-audit.md section 6), so our fake ads cover the channel's real breaks at their real start and stop?

**Short answer.** Not in general, and not provably for CNN either: there is no signal in the stream itself (audio, encoder, timestamps,
aspect ratio), and the picture-based signals are template-specific. What the measurements do support is a narrow, conservative detector that
recognises the two CNN feeds' *own break templates* (CNN drops its lower-third graphics while a break runs). On 2 h 10 min of real
recordings it found all 8 breaks and covered no programme except a few seconds of a break's closing bumper, but all of it is one day of
election coverage, so it ships **opt-in per feed, off for every other channel, with a kill switch**, and it is documented below exactly where it
will be late, early or silent. A missed break costs nothing; the rules are built so that doubt means "no ad".

## What was measured

Recordings on the NAS (relay-side fetch of the real streams, 2026-11-03 09:07-10:34 MST; segments kept in a ring buffer, brought back through
the file bridge and analysed offline; everything on the NAS deleted afterwards):

| recording | feed | length | breaks (hand-labelled) |
|---|---|---|---|
| F-old | CNN FAST (CloudFront, 6.006 s segments, 640x360) | 19 min 32 s | 1 |
| F-new | CNN FAST (1080p rendition) | 42 min 56 s | 3 |
| U-old | CNN on p13.usnlive.com (3 s segments, 960x540) | 21 min 36 s | 1 + 1 cut off by the end of the recording |
| U-new | CNN on p13.usnlive.com | 45 min 29 s | 2 |

Ground truth came from looking at the pictures (contact sheets every 8-10 s, then every 1-2 s around each boundary), not from any tag: there
is none. A "break" is everything from the first non-programme item (promo, ad, CNN's "Headlines International" bumper) to the return of the programme.
What the breaks look like:

* **FAST feed**: a "CNN Headlines International" bumper (2 s), then full-screen 16:9 ads (trailers, a music video, Martha Stewart) with only the thin
  ticker strip and a small bug, then another bumper and "30 seconds of calm" filler (CNN's own stock footage with a black band under the picture) when the pod is not sold.
  There is no letterbox. The same bumper also appears between two *programme* clips (11 times in the recordings it sat between two programme clips with no ad).
* **USN feed**: a "CNN Election Day in America" sting, then the ad in a window (x~0.27-0.96, y~0.07-0.72) next to a static side column, the lower third
  reduced to its ticker row and **its red LIVE tag gone**; ends with another sting and the anchor. Programme squeeze-backs (a live shot in a
  window beside the anchor) look nearly the same geometry, which is why a pure "squeeze window" detector fires on programme (the previous agent's false positive).

## Signals tried (6 s windows, ROC AUC of the best single threshold; 0.5 = no information, 1.0 = perfect)

| signal | F-old | F-new | U-old | U-new | verdict |
|---|---|---|---|---|---|
| Audio loudness (EBU R128 momentary mean) | 0.50 | 0.52 | - | 0.53 | useless: CNN normalises ads to the programme (mean -26.4 vs -26.9 LUFS; -23.0 vs -23.1) |
| Loudness spread / silence share in window | 0.61 / 0.54 | 0.51 / 0.51 | - | 0.62 / 0.52 | useless; 35-139 silence gaps in programme too |
| Loudness jump at the labelled boundaries (median of 6 s means) | | 0.8-6.9 LU | | 1.8-7.0 LU | random programme times: median 1.0-1.2, p90 4.6-5.7 LU: overlaps |
| Video bitrate | 0.51 | 0.57 | 0.78 | 0.61 | CBR on FAST (800 vs 803 kbps); weak on USN |
| I-frame size | 0.96 | 0.62 | 0.79 | 0.62 | good in one recording, collapses in the next (depends on what the ads are) |
| Keyframe cadence, SPS/PPS, resolution, frame rate, PTS, ADTS, PIDs | | | | | constant through breaks (2.002 s on FAST, 3.0 s on USN) |
| Black frames (blackdetect) | | | | | none at any splice (0 hits in 40 min) |
| Letterbox / aspect (cropdetect) | | | | | none: 16:9 full frame in programme and ads on both feeds |
| EXT-X-PROGRAM-DATE-TIME | | | | | one per playlist head, no per-segment value: no jump to see |
| Cut rate / centre motion | 0.88 | 0.78 | 0.81 | 0.70 | ads cut 3-5x faster, but too soft alone (programme: 10 cuts/min, ads 17-67) |
| Side column static while the centre moves | 0.88 | 0.80 | 0.86 | 0.93 | good as a second test on USN; programme squeeze-backs overlap it |
| Ticker band black (filler's black band) | 0.92 | 0.69 | 0.92 | 0.97 | only meaningful for the FAST filler |
| **Lower-third bar white share** | **1.00** | **0.95** | **1.00** | **0.99** | the best single signal; fails when an ad is white-backed or when a programme item has no bar |
| **LIVE tag red (USN)** | 0.73 | 0.71 | **1.00** | **1.00** | USN: >= 0.31 on every programme picture, <= 0.12 on 95 % of break pictures (F columns: that feed has no such tag position, ignore) |
| Logo plate white (lower right) | 0.77 | 0.52 | 0.59 | 0.54 | no: the "calm" filler carries the same plate |

Nothing at the transport or audio level tells a CNN break apart (the splice is invisible in the bitstream), so the picture is the only trace, and
every picture signal is a property of CNN's own graphics package.

## Why "any unmarked news channel" is not reachable

* Programme items without the channel's lower third exist (the FAST "Headlines" layout: no bar for 7-8 s, repeating every 15 s; full-screen
  packages, tweets, the 2 s bumpers). A detector keyed on "graphics absent" fires on them unless it also needs a minimum run (12 s here) and
  a motion test (the "Headlines" layout is frozen). Different programming on another day can contain a longer full-screen package.
* Programme squeeze-backs have the same window geometry as USN ad squeeze-backs (live shot beside the anchor). Only the missing LIVE tag and the
  static side column separate them, and both are CNN's choices.
* White-backed ads defeat white-based tests (the FAST break of 550-606 s starts 14 s late), and white "calm" cards defeat them in the other
  direction.
* A taped (not live) CNN package also has no LIVE tag. The USN profile separates it from a break only through the second test (static side
  column with a moving centre). That did not occur in the 67 min of USN recording (election-day coverage is live almost throughout), so
  **the USN false-positive rate on ordinary taped programming is not measured**.
* An alternative that would generalise, fingerprinting repeated ad creatives, needs hours of history per channel and is not built.

## What was built

`server/src/ads/breakdetect.ts` (pure state machine + per-segment sampler, wired into the existing `adsWanted` path in `server/src/app.ts`, after
`AdTracker`, so channels with real markers are untouched):

* One decode per new segment, on the relay: `ffmpeg -threads 1 -vf fps=2,scale=320:180` to rgb24, shared by every viewer of the channel, started
  only while a player that asked for ads (`?ads=1`) polls the media playlist. Nobody watching = no ffmpeg, nothing kept beyond 10 min.
  Cost (NAS container, i5-1235U, one thread): USN 960x540 3 % of a core; FAST 1080p rendition 11 %; FAST 360p rendition ~3 %.
* Per picture, a look: **E** (break look), **P** (programme look) or **U** (unknown, counts as neither), per feed profile:
  * `usn` (URL `usnlive.com/...cnn`): E = LIVE red < 0.15, P = LIVE red >= 0.30; confirm 9 s; second test over the run: the side column is static
    (median change < 3) while the centre moves (> 5).
  * `fast` (URL `cc-bocx3i7bjz0dg` / segments `CNNFAST`): E = (no logo plate and no white bar) or (black band under the picture and no bar), while the centre moves;
    P = white bar + logo plate with its red logo and no black band; confirm 12 s; second test: the centre moves (median change > 5).
* A break is declared after the confirm time of unbroken E (unknown pictures tolerated up to 4 s), its start is backdated to the first E picture, it ends
  at the first of 3 consecutive P pictures (1.5 s), is cut at 420 s (then locked until P is seen), and is dropped (ended where last seen) on an undecodable
  segment or a playlist that jumped past everything read. Tags are the existing `#EXT-X-EVSIU-AD[:OFFSET=,END=]`, so the players cover from the
  real start to the real end inside segments (shared/ad-spans.ts unchanged).
* Config: `BREAK_DETECT=off` disables; `BREAK_DETECT=usn`, `fast` or `usn,fast` (default) selects feeds. Other channels never match a profile.
* Tests: `tests/unit/break-detect.test.ts` runs the state machine over the recorded feature streams (`tests/fixtures/break-detect/cnn-features.json`, 15.5 k
  pictures), synthetic pictures through `frameFeatures`, and the playlist tagging with a fake decoder. The real ffmpeg path was run end to end on the USN
  segments (110 segments sliding window): the break came out as `516157.ts:OFFSET=0.500 ... 516232.ts:END=2.500` = 501.5 s to 728.5 s.

## Measured accuracy (frame level, 0.5 s pictures, thresholds as shipped)

| feed | breaks | programme scanned | break seconds | detector: TP / FP / FN seconds | precision | recall |
|---|---|---|---|---|---|---|
| USN (U-old + U-new) | 4 (one cut off) | 3300 s | 724 s | 700 / 0 / 24 | 1.000 | 0.967 |
| FAST (F-old + F-new) | 4 | 3280 s | 467 s | 386 / 12 / 80 | 0.970 | 0.828 |

Every false-positive second is in the 2-5 s bumper that closes a break (after the last ad, before the anchor); no programme second away from a break
was ever covered, and the programme-only stretches (everything outside labelled breaks +-10 s: about 6,000 s) triggered nothing. Per break:

| break | hand label | detected | start error | end error | confirmed after |
|---|---|---|---|---|---|
| F-old #1 | 365.5-540.5 | 366.0-542.5 | +0.5 | +2.0 | 12 s |
| F-new #1 | 172-250 | 172.0-255.0 | 0.0 | +5.0 (bumper) | 12 s |
| F-new #2 | 550-606 | 564.5-609.5 | **+14.5 late** (white-backed first ad) | +3.5 | 12 s |
| F-new #3 | 1272-1430 | 1337.0-1431.5 | **+65 late** (a 64 s branded "Quest's Destinations" item with the logo plate: only the black-band filler is recognised) | +1.5 | 16 s |
| U-old #1 | 497-728.5 | 501.5-728.5 | +4.5 | 0.0 | 14 s |
| U-old #2 (cut off) | 1275- | 1282.5- | +7.5 | open | 9 s |
| U-new #1 | 485-720 | 485.5-716.0 | +0.5 | -4.0 (the label includes the 8 s closing sting) | 9 s |
| U-new #2 | 1932-2170 | 1938.0-2168.0 | +6.0 | -2.0 | 9 s |

Honest limits of these numbers:

* One day, one programming mode (election-day special, live almost throughout), 4 + 4 breaks. The USN thresholds were set on the old recordings and
  held unchanged on the new ones (2 breaks, 0 false seconds); the FAST rules were refined with the new recording, so they are not held out.
* The hand labels are +-2 s at the bumper edges.
* Start errors are late, never early (the confirm time and the unknown-gap rule can only start a break late), so a miss shows as a late cover, not a cover over news.
* Timing against the player: the tag is known 9-16 s after the break starts. The web player plays about 5 segments behind live (30 s on FAST,
  15 s on USN), so FAST is always in time; on USN the margin is 1-6 s, and when it is not enough the cover starts a few seconds late (the player already joins a
  break that is running).

## Audit trail, review page and auto-safety (week-long logging)

Step 1 below is now built: `server/src/ads/breaklog.ts` (log + pure helpers), `server/src/ads/breakroutes.ts` (admin API), `BreakAuditSection` in
`web/src/pages/profiles5.tsx` (Settings, admin only, "Live TV ad breaks (detector log)").

* **What is logged.** Every span the detector declares, ends, cuts at 420 s, drops (undecodable segment / playlist jump), or abandons (channel unwatched
  for 10 min, or the feed switched off) is one JSON line in `events.jsonl`: time, feed, segment names, start / declared / end offsets on the relay
  timeline, durations, the picture measures that triggered it (medians over the confirming run; the picture that ended it) and the reason it ended.
  Label changes and feed switches are lines too. Files rotate by size and the total is capped.
* **Pictures.** 320x180 JPEGs from the decode that already runs (one extra cheap `ffmpeg` run per picture on the raw frame): the first break picture
  (the span's start), one around the middle (refreshed at 1.5x the span's age, so it ends up around the middle of the span) and the first programme
  picture (the end). FIFO-evicted by count and bytes; evicting pictures keeps the span record. Nothing is decoded or saved unless a `?ads=1` player is
  polling the channel (unchanged).
* **API** (admin session, same guard as the janitor: Kids/guests 403, no session 401): `GET /api/admin/breaks?feed=&label=unlabelled|good|fp&limit=&before=`,
  `GET /api/admin/breaks/summary`, `GET /api/admin/breaks/:id/shot/(start|mid|end)` (JPEG), `POST /api/admin/breaks/:id/label {label:"good"|"fp"|null}`,
  `POST /api/admin/breaks/feed/:feed {enabled:true|false}`. The summary has, per feed and in total: spans, open, covered seconds, good / false / not reviewed,
  labelled false-positive rate (false / (good + false)) and whether the feed is switched off, by whom and why.
* **Auto-safety.** When `BREAK_FP_DISABLE_N` (default 2) spans of one feed declared within the last `BREAK_FP_WINDOW_H` (default 24) hours are labelled
  false-positive, that feed's detector is switched off: its playlists are no longer read or tagged (a running span ends as `disabled`), the state is
  persisted in `disabled.json` across restarts, and the summary and the Settings section show it. Re-enable it with the feed button in the Settings section
  or `POST /api/admin/breaks/feed/:feed {enabled:true}`. Labelling a week later does not count spans older than the window, so review each day.
* **Config** (all optional):

| variable | default | meaning |
|---|---|---|
| `BREAK_LOG` | on | `off` keeps the detector but writes nothing, saves no pictures and removes the API and the Settings section |
| `BREAK_LOG_DIR` | `<dir of STATE_FILE>/breakdetect` | where `events*.jsonl`, `spans.json`, `disabled.json`, `shots/` live |
| `BREAK_LOG_MAX_MB` | 20 | cap of all `events*.jsonl` together (10 files of a tenth each) |
| `BREAK_SPANS_MAX` | 500 | span records kept in the review index |
| `BREAK_SHOTS_MAX` / `BREAK_SHOTS_MAX_MB` | 900 / 25 | pictures kept (about 8-15 KB each) |
| `BREAK_FP_DISABLE_N` / `BREAK_FP_WINDOW_H` | 2 / 24 | the auto-safety |

* **Review routine for the week.** Open Settings, "Review spans", open each span, look at the three pictures: Good if the start picture is already an ad / bumper
  and the end picture is the programme, False if any of the three shows news. The spans not reviewed yet are listed first by default.
* Caveats: the log lives wherever `STATE_FILE`'s directory is (the state volume); a span still open when the server stops is closed as `abandoned` on the next start.

## Recommended next steps (not done)

1. Enable for a week with logging of every declared span and a screenshot at its start/end on a weekday daytime schedule (taped packages, ordinary
   studio layouts) before trusting it (the logging, review page and auto-safety are built: section above); a single declared span over programme means
   labelling it False, which with the default settings needs a second one to switch the feed off, or `BREAK_DETECT=off`.
2. If the player's `?ads=1` rendition is the 1080p FAST one, point the relay's detector at the 360p rendition's segments (3x cheaper); the tags are by playlist, so
   this needs the same break timeline mapped onto the other rendition (same MEDIA-SEQUENCE).
3. Repeated-creative fingerprinting (audio + video hashes of 6 s windows seen >= 2 times across the day) would generalise beyond CNN's graphics.
