# Fall, Thanksgiving and Veterans Day — seasonal plan (2026-11-01)

Already in the registry (shared/catalog/collections.ts, mirrored in the demo snapshot):
- **Fall (Sep 1 – Nov 30, theme autumn):** Cozy Autumn, Fall Mysteries, Comfort Rewatches, Falling for You, Fall Family Night (kids-safe).
- **Thanksgiving (14-day lead-in, theme harvest, priority 45):** the window opens 14 days before Thanksgiving (4th Thursday of November) and closes the day after it (`{ event: 'thanksgiving', before: 14, after: 1 }`). Thanksgiving Gatherings, The Feast, Thanksgiving Football, Thanksgiving Kids Edition (kids-safe).
- **Veterans Day (Nov 5–12, theme patriotic):** Veterans Day, In Their Own Words (documentaries), Coming Home.

How they show: the season tile on the brand shelf leads with the highest-priority live theme (Thanksgiving in November, Veterans Day wins the week of Nov 5–12); the tile page lists its collections; Home carries a rotating few; each is a normal collection page with the new covers, views and top-up rules. Windows end on the last day and drop out the next morning (America/Phoenix).

Next windows: Hanukkah/Christmas/New Year (Dec), already present. Diwali already present. Native American Heritage Month (Nov 1–30) is already present (`native-heritage`, `native-docs`).

Gaps: **Black Friday "stay home" (Nov 27–30) is not built.** Not trivial: it needs a new seasonal registry entry with a curated list or keyword source, a window that follows Thanksgiving (the fixed Nov 27–30 only holds in 2026; `{ event: 'thanksgiving', before: -1, after: 4 }` style offsets do not exist, `before` is a lead-in), a theme, the demo-snapshot mirror, and the collection-count / tile-audit tests that enumerate the registry. Do it together with the next seasonal pass.
