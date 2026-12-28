// A copy found outside the arr's own search enters through POST /release/push, where the arr's quality profile decides. Its last-resort
// counterpart for the arr's own list (search-ladder.ts, best-available) can take a copy refused for its quality; a pushed one could not be
// taken at all, because the arr has no "grab anyway" for it.
// 27 Dec 2026, Naruto Shippuden 74: a healthy 1080p copy was pushed four times and refused (the anime profile allows web copies only, the
// name says no source), and the French web copy was fetched.
//
// So the title is put on a profile of the same arr that allows this copy, pushed, and put back at once. The arr makes a normal grab: history,
// queue, import and failure handling are the usual ones. One title at a time (a second change would read the borrowed profile as its own).
import type { ArrEndpoint } from '../arr/arrstatus';
import { arrCall } from '../arr/arrhttp';

interface Profile {
  id: number;
  name?: string;
  minFormatScore?: number;
  items?: ProfileItem[];
  formatItems?: { format: number; score: number }[];
}
interface ProfileItem {
  allowed?: boolean;
  quality?: { id: number };
  items?: ProfileItem[];
}
export interface RefusedRow {
  quality?: { quality?: { id?: number } };
  customFormats?: { id: number }[] | null;
}

const allows = (p: Profile, quality: number): boolean => (p.items ?? []).some((i) => i.allowed && (i.quality?.id === quality || (i.items ?? []).some((q) => q.quality?.id === quality)));

/** the profile that takes this copy, the fewest allowed qualities first (pure) */
export function profileFor(profiles: Profile[], row: RefusedRow, current: number): Profile | undefined {
  const quality = row.quality?.quality?.id;
  if (quality === undefined) return undefined;
  const score = (p: Profile): number => (row.customFormats ?? []).reduce((a, f) => a + (p.formatItems?.find((x) => x.format === f.id)?.score ?? 0), 0);
  const size = (p: Profile): number => (p.items ?? []).filter((i) => i.allowed).length;
  return profiles.filter((p) => p.id !== current && allows(p, quality) && score(p) >= (p.minFormatScore ?? 0)).sort((a, b) => size(a) - size(b) || a.id - b.id)[0];
}

const busy = new Map<string, Promise<unknown>>();

/** run `push` while the title sits on a profile that takes the copy; undefined when there is no such profile */
export async function withOpenProfile<T>(fetchImpl: typeof fetch, e: ArrEndpoint, kind: 'radarr' | 'sonarr', parentId: number, row: RefusedRow, push: () => Promise<T>, onStuck: (from: number) => void): Promise<T | undefined> {
  const key = `${e.url}:${parentId}`;
  const run = (busy.get(key) ?? Promise.resolve()).catch(() => undefined).then(async () => {
    const path = kind === 'sonarr' ? 'series' : 'movie';
    const [title, profiles] = await Promise.all([arrCall<{ qualityProfileId?: number }>(fetchImpl, e, 'GET', `/api/v3/${path}/${parentId}`, {}, undefined, 8_000), arrCall<Profile[]>(fetchImpl, e, 'GET', '/api/v3/qualityprofile', {}, undefined, 8_000)]);
    const own = title?.qualityProfileId;
    const open = own && Array.isArray(profiles) ? profileFor(profiles, row, own) : undefined;
    if (!own || !open) return undefined;
    const set = (qualityProfileId: number) => arrCall(fetchImpl, e, 'PUT', `/api/v3/${path}/editor`, {}, { [kind === 'sonarr' ? 'seriesIds' : 'movieIds']: [parentId], qualityProfileId }, 10_000);
    try {
      await set(open.id);
      return await push();
    } finally {
      // also when the change itself seemed to fail: it may have arrived
      let back = false;
      for (let i = 0; i < 4 && !back; i++) {
        if (i) await new Promise((r) => setTimeout(r, 500 * 2 ** i));
        back = await set(own).then(() => true, () => false);
      }
      if (!back) onStuck(own);
    }
  });
  busy.set(key, run);
  try {
    return await run;
  } finally {
    if (busy.get(key) === run) busy.delete(key);
  }
}
