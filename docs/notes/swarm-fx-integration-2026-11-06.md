# Swarm FX wired into the app + Stage ledger (2026-11-06)

Branch `zk-swarmfx` (from `rel-zj` 4fa31ef, `swarm-fx` merged without conflicts). Not deployed.

## What is the default now
| where | what |
|---|---|
| `fx/prepareFx.ts` (new, pure, unit-tested) | maps what PrepareView knows to the swarm's `fx` input; `BASE_FX` = hybrid stage colour, lively 0.6, hue drift 5; `FX_MIN_PX` = 80 |
| `PrepareView` | passes `fx` (always, canvas is 250 px or more) and `onFinished` |
| `components/ui.tsx` `GlassLoader` | loaders of 80 px of canvas and up get `BASE_FX` (Player Loading / Checking / Starting, 90 px); smaller ones (route Spinner 60 px, Reconnecting 70 px) stay solid and unadorned |
| `App.tsx` | the fx chunk (~6 KB gz) is imported together with the Player chunk, so its loaders do not wait for it |
| `Player.tsx` | on `ready` the player waits for the swarm's hand-off (`onFinished` = P.done, about 3.6 s: 0.35 lead + 1.5 form + 0.9 hold + 0.8 fade) with a 6 s safety timer; with reduced motion / fx off it is the old 0.4 s |

Look by state (Preparing):
* **ready**: the swarm speeds up and forms `check2` (two capsules), no green disc; the colour glides to the ready colour; hold 0.9 s; fades; unmount on P.done.
* **transient source failure** (`view.retries`): `errSeq = retries - 1`, so the first retry is quiet (lab gating note), from the second the crown flashes reddish and relaxes (each flash lives a little longer: the engine's wear).
* **failed**: persistent crown (`fatal`, muted red) + exclamation mark.
* quiet: no release = `nofound` (amber spread), cancelling = `cancelled` (grey released), offline = `offline` (grey-blue) with the wifi-off glyph at 200 px+ (the caption becomes "You're offline"), not out yet = hourglass glyph (no error), paused download ("Source found · paused") = pause glyph. Stalled and timeout have no look of their own. Disk-full has no signal in the app yet, so no disk look.
* approved glyph set only: pause, hourglass, exclamation, question, cross (+ wifi-off). No padlock, no digit codes.

## The error crown (reworked after the user's ferrofluid reference photo)
First version: a shader that grew fat cones on one round body. The user did not want a ball with spikes, so it was replaced: **the swarm's own blobs are the spikes** (`crownBalls` in `swarmFx.ts`).
* 8 cones. Each orbiter becomes the base (capsule r 0.05 from ring radius 0.20 to 0.26) and a spare slot becomes its tip (capsule r 0.02 out to 0.41): fat base, thin point, bases touching so the ring is one liquid body. The ring turns with the engine's orbit phase `P.a` (the same phase and speed as the swarm), so nothing pauses.
* No central ball: the core ball becomes the stem of an exclamation mark and a spare slot its dot. 8 x 2 + 2 = 18 of the 20 balls. Droplets 10 and 11 fold away; orbiters are kept out of the symbol's way.
* Gloss: the shader (uniform `gloss`) adds a specular streak on the lit flank of each cone and a darker core, from the field gradient.
* Reduced motion / fx off: no cones, a static outline ring and the exclamation mark.
* Vector (no WebGL) fallback: the cones and the symbol are balls, so they draw; the outline ring is stroked on the contour.
* A flash has to read, so the cone amount is `smoothstep(2.4 x spike)`: the short flash reaches full cones.

## Stage ledger (Prepare layout)
Rows come from the progress model's own stage ids (`WORK_STAGES` + ready, including `verifying`): Resolving, Searching sources, Grabbing, Importing, Checking it plays, Ready. Done = check, active = dot (tinted with the art's main colour, `--prep-tint`) and the live figure (percent and bytes while measured), time when the stage was reached; not reached = dimmed. Testids kept (`prepare`, `prepare-cancel`, `data-step`, `prepare-pct`, `prepare-eta`, ...); the old trail rows are now `step-resolve ...`. `data-layout="hero"` while nothing but waiting is known (not on a TV under 900 px tall). TV: swarm at least 440 px, 22 / 28 px floors (15 / 19 at 720p). Phone: swarm on top, compact list, actions pinned.

## Seen (real renders, headless Chromium, software WebGL)
See the report in the task result. Not seen on a Fire TV.
