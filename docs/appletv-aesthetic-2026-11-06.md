# Apple TV Liquid Glass pass (branch zk-appletv, from zk-look)

User: "except the sports page ... movies and shows etc feel a little too sporty, in boldness of text, fonts. Make it more Apple TV Liquid Glass."

## Audit (before, ranked by how sporty it reads)
Measured with an in-page scan at 1920x1080 layout=tv (Home, Title, Search, Settings, Live, My List) plus CSS grep.
1. Solid near-white fills with dark text: active top-bar tab, Play/Resume capsule, focused chips/buttons/guide cell, selected segment of every rail (`glass.css` "lit pill" = white .95 gradient), focused search key. Strongest contrast on the screen, scoreboard-like.
2. White strokes: `.glass::before` 1px gradient rim (white .45) on the top bar, icon buttons, toasts, menus, player bar; glass-lite `inset 0 0 0 1px rgba(255,255,255,.1)`; white `::after` ring (3px ink + 2px black) on focused cards; boxed outline tags (4K, HDR10+, NETFLIX stamp).
3. Uppercase + tracked labels: `.kicker`, `.side-h` (Recent searches / Try), `.info-grid h3`, `.details-col h3`, sheet/menu headers, prepare kicker, poster fallback titles (0.08-0.24em caps with a rule), brand lettering variants.
4. Weight 500 on almost everything (tabs, card titles, chips, badges), large 2.4rem light row titles, mono numerals (guide channel numbers and times, player times).
5. Hard bars/dividers: 1px guide row rules, hairline pills, solid-ish settings tracks, 3px focus bar.
6. Focus = scale 1.04-1.08 + 4px ring.
Already fine: no weights above 500 in the non-sports sheets, system UI font via studio.css, Jost 300 titles (look-glass).

## Decisions (recommended direction, all taken)
- Sentence case everywhere; quiet kickers (400, ink2). Row titles 1.55rem / 500 / UI font. Page and hero titles stay Jost 300. Weight ceiling 500 (Fire TV Roboto has 400/500/700).
- Selected state = tinted glass segment, never white. Focus = brighter tinted glass + scale 1.05-1.06 + soft cool glow, no outline ring. Card focus = lift + glow + specular wash.
- Plates (settings rows, downloads rows, episode rows) = translucent tint + top light; frosted tinted gradient with no blur on layout-tv / glass-lite / data-lite / no backdrop-filter.
- Radii 22 (cards) / 28 (plates) / 20 (rows). Calmer card shadow. Hero info plate = edge-less left wash (a boxed plate grew into the top bar at 720p).
- Muted slate-blue tint `--atv-tint: 160,182,224` is the one accent (the page backdrop already carries art colour).
- Guide cells: tinted plates, no row rules, NOW chip tinted.

## What changed
- New `web/src/styles/appletv.css`, imported last in `main.tsx`. Tokens `--atv-*` (tint, radii, shadows, glow, plate, plate-hi, ctl, primary). Old shared tokens (--radius, --shadow, --font-ui) are re-pointed only inside `.page:not(.sx2)` and chrome, so sports (which shares :root) is untouched.
- Scoping: every page rule is `.page:not(.sx2)`; controls use non-sports contexts (pages, player, Prepare, profiles, menus, sheets). No sports*.css / sports-studio*.css / athlete / f1 / league / olympics / venue file was edited.
- The file contains no `:is()/:where()` (Chromium 85 drops such a rule whole): the committed CSS is generated from a `:is`-sugar source by expanding selector lists.
- Shared chrome (top bar, toasts, menus, player bar) is restyled app-wide on purpose, so those pixels change on sports pages too.

## Verification
Screens: scripts/appletv-shots.ts (before = zk-look build on :6383, after = this build on :6384), 1920x1080 tv, 1280x720 tv, 390x844. Sports pixel-diff (element shots of `.page.sx2`, chrome hidden, 8 pages x tv1080/phone): identical except <=1.2k px of time-varying text (cricket / olympics / scores clocks).

## Unverified on a real Fire TV
Roboto metrics (shots use Inter/Jost system fonts), Fire TV GPU cost of the 1.05 scale + glow box-shadows (kept to transform and box-shadow, no filters), Tizen 6.5 rendering, day theme (only token-level), Safari/WebKit lens tier.

## Known, not caused here
- b5 tv1080: `.bt-title` "Native American Heritage Month" clips by 4px (also fails on zk-look).
- Settings sub-tab strip overlaps the top bar when scrolled (carried over from look-gap).
- Downloads page text sits at x=0 in the mock when downloads are unsupported (carried over).
