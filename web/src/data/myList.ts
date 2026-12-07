// My List membership, one answer for every + / ✓ in the app (hero, title page, Hold-Select menu).
//
// The BFF keeps the list in two places (Jellyfin favourites for titles on the NAS, the Seerr watchlist for the rest), and
// only the Jellyfin half travels on row and hero tiles (`user.inMyList`). So a title on the watchlist used to show "+"
// everywhere, and pressing it asked Seerr to add it again. Here the profile's list is read once (GET /api/mylist,
// cached 15 s on the BFF), refreshed when pages refresh or after a minute, and a toggle shows at once and rolls back if
// the write fails.
import { useSyncExternalStore } from 'react';
import type { CinemaSource, TitleSummary } from '../../../shared/types';

type Listable = Pick<TitleSummary, 'id' | 'kind' | 'tmdbId' | 'jellyfinId' | 'user'>;

const MAX_AGE_MS = 60_000;
let keys: Set<string> | null = null;
let scope = '';
let at = 0;
let src: CinemaSource | null = null;
let inflight: Promise<void> | null = null;
let gen = 0;
/** local toggles not yet confirmed by a fresh read (win over an older list) */
const pending = new Map<string, boolean>();
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

/** every name a title goes by: its id, its TMDB identity (a Jellyfin and a TMDB tile of one film match), its Jellyfin item */
export function listKeys(t: Listable): string[] {
  const out = [t.id];
  if (t.tmdbId) out.push(`${t.kind === 'show' ? 'tv' : 'movie'}:${t.tmdbId}`);
  if (t.jellyfinId) out.push(`jf:${t.jellyfinId}`);
  return out;
}

export function setMyListItems(profileId: string, items: readonly Listable[]): void {
  if (profileId !== scope) pending.clear();
  scope = profileId;
  keys = new Set(items.flatMap(listKeys));
  at = Date.now();
  pending.clear();
  emit();
}

/** read the list (again) when it is older than `maxAge`; one request at a time */
export function refreshMyList(source: CinemaSource, profileId: string | undefined, maxAge = 0): Promise<void> {
  src = source;
  if (!profileId) {
    keys = null;
    scope = '';
    pending.clear();
    emit();
    return Promise.resolve();
  }
  if (profileId !== scope) {
    keys = null;
    pending.clear();
    scope = profileId;
    at = 0;
    emit();
  }
  if (inflight) return inflight;
  if (keys && Date.now() - at < maxAge) return Promise.resolve();
  const g = gen;
  inflight = source
    .getMyList()
    .then((items) => {
      // a toggle while the read was on the wire: its answer may predate the write, so the toggle stays on top
      if (scope !== profileId) return;
      keys = new Set(items.flatMap(listKeys));
      at = Date.now();
      if (g === gen) pending.clear();
      emit();
    })
    .catch(() => undefined)
    .finally(() => (inflight = null));
  return inflight;
}

/** is this title on the profile's list? (falls back to the tile's own flag until the list has been read) */
export function isListed(t: Listable): boolean {
  const ks = listKeys(t);
  for (const k of ks) {
    const p = pending.get(k);
    if (p !== undefined) return p;
  }
  if (keys) {
    if (src && scope && Date.now() - at > MAX_AGE_MS) void refreshMyList(src, scope, MAX_AGE_MS);
    return ks.some((k) => keys!.has(k));
  }
  return !!t.user?.inMyList;
}

/** add / remove: shown at once, rolled back (and the error passed on) when the write fails */
export async function toggleMyList(source: CinemaSource, t: TitleSummary, on: boolean): Promise<void> {
  const ks = listKeys(t);
  gen++;
  for (const k of ks) pending.set(k, on);
  emit();
  try {
    await source.setMyList(t, on);
  } catch (e) {
    for (const k of ks) pending.delete(k);
    emit();
    throw e;
  }
  if (keys) for (const k of ks) on ? keys.add(k) : keys.delete(k);
}

export function useListed(t: Listable | undefined): boolean {
  return useSyncExternalStore(
    (f) => (subs.add(f), () => subs.delete(f)),
    () => (t ? isListed(t) : false),
    () => (t ? isListed(t) : false),
  );
}

/** tests */
export function resetMyListStore(): void {
  keys = null;
  scope = '';
  at = 0;
  src = null;
  inflight = null;
  pending.clear();
  emit();
}
