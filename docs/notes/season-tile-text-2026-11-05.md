# Season / holiday tile: label text on the art, no box (2026-11-05)

## In 3 lines
1. The glass plate is gone. The label now sits directly on the scene, centred at the bottom, white, Roboto 400/500.
2. Readability = a **text-hugging eased scrim** (strength solved per picture from its brightest pixels) + a **layered shadow** on the glyphs. No `backdrop-filter`, no `mix-blend-mode`.
3. Measured on the rendered pixels behind the glyphs, all 29 arts x 3 viewports: **worst 5th-percentile contrast 7.58:1, worst single pixel 5.41:1** (gate 4.5:1). The old plate failed on 84 of 87 tiles.

## What changed in the code
| File | Change |
|---|---|
| `web/src/components/Brands.tsx` | `SeasonTileView`: `.bt-plate` and `.bt-shade` removed. Markup is `svg.bt-photo` + `.bt-orn` (corner mark) + `.bt-text` (title, sub). After the scene mounts it is read once and `--st-a` set on the tile. |
| `web/src/components/seasonTone.ts` (new) | Pure maths: brightness of the label zone (97th percentile) -> smallest scrim alpha that gives the label >= 3.4:1 **on its own**. `readSceneTone` serialises the live `<svg>`, draws it on a 128x72 canvas (works in Chromium 85), cached per theme. `SAFE_ALPHA` 0.5 is safe on pure white and is the value until the read lands or if canvas is unavailable. |
| `web/src/components/SeasonScene(.Lazy).tsx` | `onReady(svg)` ref callback so the tile can read the art it actually shows (works for any future art too). |
| `web/src/styles/brands.css` | New `.bt-text` (absolute, bottom, centred, `max-height:100%`), `.bt-text::before` scrim (eased over 1.9rem above the text, full under it, colour `--st-rgb` or black), shadow stack, title clamp 2 lines, sub clamp 2 lines. |
| `web/src/styles/layout-floors.css` | TV title clamp 3 -> 2 (3 lines + a 2-line sub overflowed the 137px tile at the 22px TV floor). |
| `tests/unit/season-tile-text.test.ts` (new) | Rasterises every scene (sharp) and asserts the solved scrim gives >= 3.4:1 on its brightest pixels; white / snow / yellow solved below the ceiling; monotonic; `SAFE_ALPHA` safe on white. |
| `e2e/r13-brands.spec.ts` | Asserts no `.bt-plate`, white title, no backdrop-filter, scrim var set, text box inside the tile. |
| `scripts/season-text-lab/*` | The lab (below). |

No test referenced the plate by class. Collection tiles (`SeasonalHub.tsx` `.collection-tile`) never had a plate: their text already sits on the cover over a bottom shade, so they are unchanged.

## Research (what the big players do, and what it means here)
Honest note: Apple, Netflix, Disney+ and Spotify publish little about this. What is documented or commonly observed:
- **Apple tvOS HIG** (via a summary of it): light text on dark, WCAG AA 4.5:1 body / 3:1 large, avoid thin weights (Medium or heavier), 60pt safe area. It does not prescribe scrims; Apple TV tiles in practice use a dark gradient rising from the bottom edge and, on shelves, progressive blur.
- **Netflix** key art: text-safe areas and "title treatments" baked into the artwork, plus a bottom gradient on cards; artwork is chosen so the lower third is calm. (Netflix techblog on AVA / artwork personalisation covers choosing art, not legibility maths.)
- **Spotify**: a dark gradient overlay (~50% black, from the text edge) on photos, and colour-extracted (dominant-colour) tints behind text; commenters also cite subtle shadows and backdrop blur.
- **Smashing Magazine, accessible text over images**: full overlay, **scrim**, blur, **copy space**, placement; every one must be checked at the pixels where the text actually lands; 4.5:1 / 3:1.
Sources: [tvOS design guidelines summary](https://skills.cat/skills/ehmo/platform-design-skills/tvos-design-guidelines), [Smashing: accessible text over images](https://smashingmagazine.com/2023/08/designing-accessible-text-over-images-part1), [r/webdev: how Spotify makes text on images readable](https://redlib.hackliberty.org/r/webdev/comments/lq7k11/how_spotify_makes_text_on_images_readable/gof2q57/?context=3), [Ishadeed: handling text over images](https://ishadeed.com/article/handling-text-over-image-css/), [Netflix AVA](https://medium.com/netflix-techblog/ava-the-art-and-science-of-image-discovery-at-netflix-a442f163af6).

## How it was tested
- Lab: `scripts/season-text-lab/` (`build-lab.tsx` -> pages, `run-lab.mjs` -> screenshots + measurement, `summarize.mjs` -> table). It loads the **real built app CSS**, so TV floors (22px at 1920, 15px at 1280, 14px phone sub) and fonts are the app's. Inter stands in for Roboto here (Inter is a little wider: conservative).
- Arts: all 25 scenes + 4 stress arts (pure white with a 34-character name, bright snow with flakes, a busy multicolour checker, bright yellow). Each at 1920x1080 (TV, DPR1), 1280x720 (TV, DPR1.5), 390 wide (phone, DPR2).
- Per tile, 4 screenshots: normal; "ghost" (glyphs transparent, scrim and shadows kept) = what is behind the text; "raw" (art only); "mask" (black ink on white). Contrast = WCAG ratio between the **rendered glyph colour** and the **ghost pixel** at every glyph-core pixel. Gate on the **5th percentile** of glyph pixels (ignores antialiasing noise) and also report the absolute minimum. Applied the small-text 4.5:1 to every label (a 22px/500 title is not WCAG "large"), so the 3:1 large-text allowance is never used.
- Screenshots (`docs/season-tile-text/`, JPEG): `tN-v1920.jpg` for all treatments; `-v1280` and `-v390` for T0, T3, T8, T10, T12.

## Ranking (all numbers over 87 tile renders = 29 arts x 3 viewports)
| Rank | Treatment | Tiles < 4.5 (p5) | Worst p5 | Abs. min | Median p5 | Art brightness kept* | Verdict |
|---|---|---|---|---|---|---|---|
| **1** | **T12 text-hugging adaptive scrim (3.4 alone) + shadow stack** | **0** | **7.58** | **5.41** | 9.99 | 0.52 | **Shipped.** Best margin, scrim only where the text is, per-art strength, looks like tvOS / Netflix lower-third. |
| 2 | T11 text-hugging adaptive TINTED scrim (5.2 alone) | 0 | 4.62 | 2.86 | 6.90 | 0.50 | Passes with thin margin; the tint makes bright art muddy-green; needs a higher alpha than black. |
| 3 | T10 text-hugging adaptive black scrim (5.2 alone) | 0 | 4.64 | 2.82 | 7.08 | 0.48 | Passes but darker than needed; T12 gets more margin for less darkening. |
| 4 | T8 hard 8-way outline + soft shadow | 0 | 8.83 | 2.99 | 10.94 | 0.87 | Numbers pass, but it looks like a sticker / karaoke caption, ugly on pale art. Good fallback for tiny text. |
| 5 | T2 shadow stack only (no scrim) | 0 | 5.99 | 3.37 | 9.74 | 0.85 | Passes, but a grey smudge on white / snow (see `t2-v1920.jpg`); passes on the edge case only because the shadow is huge. |
| 6 | T3 adaptive black scrim anchored to the tile (8%-34% fade) | 2 | 2.85 | 1.44 | 6.74 | 0.38 | Fails on phone: the text block is taller than the fixed fade band. Hence "hug the text". |
| 7 | T9 calm-region placement (top or bottom per art) + adaptive scrim | 3 | 2.85 | 1.44 | 6.66 | 0.43 | Same failure as T3, and labels jump between top and bottom across the shelf: not "consistent". Hides the art's subject when placed top. |
| 8 | T1 fixed eased black scrim 0.62 | 2 | 2.52 | 1.37 | 8.35 | 0.26 | Too dark on dark art, and not enough in the band on phone. |
| 9 | T6 adaptive tinted scrim, tile-anchored | 5 | 2.68 | 1.44 | 6.29 | 0.41 | Same band problem. |
| 10 | T7 progressive blur + light scrim | 29 | 1.50 | 1.16 | 6.91 | 0.48 | Fails on bright art; backdrop-filter is also disabled in `glass-lite` (TVs) and costs a blurred layer per tile. Rejected. |
| 11 | T4 radial vignette (fixed) | 24 | 1.29 | 1.09 | 7.09 | 0.58 | Fixed strength cannot cover bright art. |
| 12 | T5 `mix-blend-mode: difference` | 71 | 1.01 | 1.00 | 2.16 | 1.00 | Unreadable on any mid-tone; colour-inverted text. Rejected. |
| (baseline) | T0 current frosted plate | 84 | 1.00 | 1.00 | 2.70 | 0.94 | White text on a *lightened* glass plate over bright art: median 2.7:1, 1:1 on white. It also hid the lower third of every scene. |

*Mean luminance of the tile relative to the untouched art (lower = darker). It is dominated by bright art, where the scrim must work hardest.

Not tried as separate rows (judged on paper): dark text on bright art (breaks the "same white label on every tile" look and the focus-ring contrast); a per-scene hand-composed lockup (best looking, 25 scenes of art work, no automatic safety net).

## Design decisions
- **Position**: centred horizontally, anchored to the bottom with a fixed 0.6rem inset, so every tile's label sits at the same place; title above sub. One-line labels are never vertically centred (that would put them on the art's subject).
- **Sizes** unchanged (title 1.12rem, 22px TV floor / 15px at 1280; sub 14px phone, 22 / 15 TV). Title max 2 lines, sub max 2 lines, then ellipsis; nothing overflows the tile (lab "clipped" flag: only the 34-character stress name is ellipsised on phone, by design).
- **Why shadow + scrim, not either alone**: the scrim alone has to be very dark (T10: alpha up to 0.57, art kept 0.48) to reach 5.2:1; the shadow alone smudges pale art (T2). Together a 3.4:1 scrim (alpha 0.34-0.46 on most art) plus the shadow measured 7.58:1 worst-case.
- **Per-tile luminance fallback**: `seasonTone.ts` reads the *rendered* SVG, so any art (a new scene, an image later) gets a scrim solved from its own brightest pixels. Unknown / unreadable -> `SAFE_ALPHA`, safe on white. The unit test fails if a scene ever needs more than the ceiling.
- **Corner mark** (`.bt-orn`) moved out of the label row to the top-left with a drop-shadow; it is decoration, not text.

## Known limits / not done
- The scrim gets 3.4:1 *by maths* and 4.5:1+ only *with* the shadow, measured in the lab. If the shadow were removed the unit test would still pass but readability would not: the lab numbers are the real gate (rerun `scripts/season-text-lab`).
- Several scenes put props at the bottom (pumpkins, menorah, basketball). The label now sits over them (the plate used to hide them). It is readable, but a nicer end state is to recompose those scenes so the lower-centre is calm; that is art work.
- "Coming up · in 11 days" wraps to two lines at the TV floor sizes; shortening the string (for example "In 11 days") would free height.
- Lab font is Inter, not Roboto; Roboto is narrower so wraps no worse.
- Chromium 85 constraints respected: `calc()` inside `rgba()`, `-webkit-line-clamp`, `isolation`, no `backdrop-filter`, no `text-wrap`, no weights >= 600.
