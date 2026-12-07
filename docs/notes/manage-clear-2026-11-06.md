# Manage and clear: Up Next, Recently played, Manage storage (2026-11-06)

Branch `zk-manage` (from `rel-zj`). Not deployed.

## What already existed (found first)

| Thing | Where | State |
|---|---|---|
| Remove one title from Up Next | `DELETE /api/continue/:id`, Hold-Select "Remove from Up Next", the card's `...` button | existed |
| Clear Recently played (whole row) | `POST /api/recent/clear`, Settings > Recently played | existed |
| Storage on the NAS list, Clean up now, per-title Remove | `server/src/pipeline/janitor.ts`, Settings > Storage | existed |
| Clear all downloaded media (two-step, token, `JANITOR=on` + `FULL_CLEAR_DELETE=on`) | `POST /api/admin/clear-media` | existed, key still off |
| NAS Cleaner / Cloud Cleaner dashboards, the cloud deletion pipeline | separate dashboard service | NOT in this repo |

The media app has no trash of its own. The only recoverable path is the Radarr / Sonarr Recycle Bin (Settings > Media Management).

## New controls

### Up Next and Recently played (every profile, own lists only)
- **Manage** on the row header. In Manage mode every tile wears a red "Remove" badge and OK removes that title from the list. **Clear all** asks in an in-app panel (Keep is first, so a stray OK keeps everything), then empties the list. **Done** leaves the mode.
- Hold-Select on a tile also offers **Remove** (Up Next: existing; Recently played: new).
- A removal shows an **Undo** toast for 6 s. It is a pointer / touch button; a remote cannot reach a toast, so on the TV the safety net is the confirm panel on Clear all, and the fact that watching a title again brings it back.
- What it does: stores a per-profile "dismissed" marker (`kv_cache`, `dismiss-upnext` / `dismiss-recent`) on the server. It never deletes media, ledger rows, watched marks or resume points. Server side, so it survives a refresh and is the same on every device of the profile. Another profile is never touched. A title returns as soon as the profile plays it again after the removal. Up Next also un-hides the ledger row on Undo.
- Reversible: yes, fully (Undo, or just watch it).
- Limits: a My List / "Just arrived" suggestion removed from Up Next stays out until Undo (My List itself is unchanged). A Jellyfin-only title with no TMDB id is keyed by its id.
- Routes: `POST /api/recent/remove`, `/api/recent/restore`, `/api/continue/clear`, `/api/continue/restore`; `POST /api/recent/clear` now also returns `prevClearedAt` so Undo can put the cut-off back. Audit: `recent.remove`, `recent.clear`, `recent.restore`, `continue.clear`, `continue.restore`.

### Up Next pictures
Tiles show the episode's own frame (TMDB still, or the Jellyfin Primary / Thumb image), the movie backdrop for films, series backdrop only as the last fallback, never the portrait poster. Before, "Next" items built from the progress ledger used the series backdrop.

### Manage storage (Settings > Storage on the NAS, admin profiles only)
Lazy chunk (`web/src/pages/ManageStorage.tsx`). Lists every film and show the arrs hold inside the NAS media folders: size, added, last watched, kept-because. Sort: size, added, last watched, name. Filter: all, films, shows, not watched in 30 days, free to delete. Select several or press Delete on one row.
- Delete is always **preview, then confirm**: the server returns exactly which titles, how many bytes, what is skipped and whether the Recycle Bin keeps the files, plus a one-time token (10 minutes, bound to that exact list). Only the confirm with the token deletes.
- Uses the janitor's own executor: arr delete with files, un-monitor, Jellyfin item removal, Seerr reset (the title can be requested again), library scan, cache drop. The progress ledger is never touched.
- Protected: titles someone is part-way through, titles still downloading, and anything outside `JANITOR_ROOTS` (personal media is counted, never listed). The screen cannot select them. (The API has `includeWatching`; the screen does not offer it.)
- At most `MANAGE_DELETE_MAX` (25) titles per delete; use "Clear all downloaded media" beyond that.
- Works in any `JANITOR` mode (like the older per-title Remove). Rate limit: 6 confirmed deletes a minute per admin.
- **Clear all downloaded media** is shown at the bottom of the panel, disabled with the reason ("Off on the server: set FULL_CLEAR_DELETE=on ...") until the key is set. It then opens the existing count-first flow.
- Caches (pictures, lookups) are listed read-only with sizes. Pictures are never deleted here.
- Audit: `janitor.manage.preview`, `janitor.manage.delete` (summary), `janitor.manage.delete-movie` / `delete-series` / `unmonitor` / `jellyfin.delete` / `seerr.reset` (per item).
- Routes: `GET /api/admin/manage`, `POST /api/admin/manage/delete`.

## Reversibility

| Action | Undo |
|---|---|
| Remove / Clear all in Up Next or Recently played | yes (Undo toast, or watch again) |
| Manage storage delete, Recycle Bin set in Radarr / Sonarr | files can be restored from the Recycle Bin until it empties; the screen says so |
| Manage storage delete, no Recycle Bin | not from the app: the title can be requested again, everyone's place in it is kept |
| Clear all downloaded media | same as the row above, and off until `FULL_CLEAR_DELETE=on` |

## Env flags

| Flag | Default | Effect |
|---|---|---|
| `FULL_CLEAR_DELETE` | off | second key for "Clear all downloaded media". Shown disabled with the reason while off. Manage storage per-title delete does not need it. |
| `JANITOR` | on | `on`, `dry`, `off`. The full clear needs `on`. |
| `JANITOR_ROOTS` | `/media/movies,/media/tv` | the only folders anything is ever deleted from |
| `MANAGE_DELETE_MAX` | 25 | titles per Manage delete |
| `RECENT_PLAYED_DAYS` | 30 | Recently played expiry (unchanged) |

## What Edison must decide

1. **Retention / trash**: turn on the Recycle Bin in Radarr and Sonarr (Media Management > Recycle Bin path, cleanup days, suggest 7 to 14) so Manage deletes are recoverable. Without it every delete is permanent. Should the app refuse to delete while no Recycle Bin is set? (Easy to add; default today: allow, say so on screen.)
2. **Who may delete**: today any admin profile, no extra 2FA beyond the existing admin step-up. Kids and guests never see it. Add a second admin confirmation?
3. **`FULL_CLEAR_DELETE=on`**: leave off until you want the full clear.
4. Whether titles someone is watching may ever be deleted from the screen (API supports `includeWatching`, UI does not).
5. The NAS Cleaner / Cloud Cleaner dashboards and the cloud deletion safety pipeline live in the separate dashboard service; nothing here replaces them. Archive-before-delete is not in this app.

## Not verified
- Against the real Radarr / Sonarr Recycle Bin config endpoint (`/api/v3/config/mediamanagement`): tested against the fake only.
- Undo toast on a TV remote (not reachable by D-pad).
- A real Fire TV run.
