# Collections redesign — design review (2026-11-01)

Brief: the hub and every collection page looked like "a bunch of generic blocks", text overlapped the Back control, and shelves looked thin. Goal: creative, optimal, great on a Fire TV remote (10-foot, D-pad) and phone.

Scoring (1–5): Creativity · TV/D-pad fit · Works with no network art · Scales to 150 collections · Effort/risk. Weighted 3·2·2·2·1.

## Hub (/collections) — options
| # | Idea | Cr | TV | NoArt | Scale | Eff | Score |
|---|------|----|----|-------|-------|-----|-------|
| A | Uniform tile grid (what shipped) | 1 | 4 | 5 | 5 | 5 | 41 |
| B | Poster-wall: each collection a collage of its real posters | 5 | 4 | 1 | 1 | 2 | 41 (150 collections × poster fetches; slow, empty cold) |
| C | Magazine: numbered chapters + lead feature | 4 | 4 | 5 | 5 | 4 | 56 |
| D | Film-case spines, vertical titles | 5 | 3 | 5 | 4 | 3 | 49 (vertical text hurts legibility) |
| E | Constellation / graph map | 5 | 1 | 5 | 3 | 1 | 37 (D-pad nightmare) |
| F | Generative "cover" posters (unique SVG art per collection) in horizontal shelves | 5 | 5 | 5 | 5 | 3 | 61 |
| G | F inside C: numbered chapters, a wide spotlight cover leading each shelf | 5 | 5 | 5 | 5 | 3 | 61 → **chosen** |

Why G: every collection gets its own recognisable cover from a deterministic pattern (8 motifs × group hue × id hash), so 150 shelves read as a wall of distinct album/poster covers with zero image loading. Horizontal shelves are native to the remote (Left/Right walks a shelf, Up/Down changes chapter) and keep the page short; chapters are numbered with oversized numerals for an editorial rhythm.

## Collection page (/collections/:id) — options
| # | Idea | Cr | TV | Notes | Score |
|---|------|----|----|-------|-------|
| 1 | Wash header + flat grid (shipped earlier today) | 3 | 4 | no structure | 44 |
| 2 | Full-bleed backdrop hero like brand pages | 3 | 5 | duplicates brand look | 46 |
| 3 | Sticky side panel + scrolling grid | 4 | 2 | focus jumps between panels on a remote | 44 |
| 4 | Timeline by decade with dividers | 4 | 4 | great for eras/franchises, odd for moods | 50 |
| 5 | Franchise strips: related titles/sequels grouped in release order under a series label | 5 | 5 | answers "sequels together" directly | 58 |
| 6 | Ranked numerals list | 3 | 4 | only meaningful for charts | 42 |
| 7 | Header = the collection's own cover (continuity from the hub tile) + poster fan + stat chips, then views 5 + 4 as switchable chips | 5 | 5 | **chosen** (5 + 4 + cover continuity) |

Views offered: Curated (franchise-adjacent order) · Series (strips) · Decades · Newest · Top rated, plus All/Movies/Shows and search. Fullness: server top-up (same-genre relaxed query ranked after exact matches, 80 titles) so a collection is never a sparse shelf.

Rejected on principle: anything needing per-collection image fetches at hub load, vertical text, graph navigation.
