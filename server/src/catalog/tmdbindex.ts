// TMDB id → Jellyfin items. One TMDB id can map to several items: Seerr's 4K server (Radarr-4K / Sonarr-4K) imports
// into a separate library, so the remux of a film is its own Jellyfin item next to the WEB-DL. Lanes are resolved
// from Seerr's own pointers (mediaInfo.jellyfinMediaId / jellyfinMediaId4k) first, then from configured 4K library
// roots — never from "whichever is bigger".
import type { Lane } from '../../../shared/types';

export interface IndexedItem {
  id: string;
  path?: string;
}

export interface LanePointers {
  jellyfinMediaId?: string | null;
  jellyfinMediaId4k?: string | null;
}

export class TmdbIndex {
  constructor(readonly map = new Map<string, IndexedItem[]>(), private bestRoots: string[] = []) {}

  static key(kind: 'movie' | 'tv', tmdbId: number | string): string {
    return `${kind}:${tmdbId}`;
  }

  all(key: string): IndexedItem[] {
    return this.map.get(key) ?? [];
  }

  has(key: string): boolean {
    return this.all(key).length > 0;
  }

  private isBest(it: IndexedItem): boolean {
    return !!it.path && this.bestRoots.some((r) => it.path!.startsWith(r));
  }

  /** The "Play now" item (the standard library copy when both exist). */
  get(key: string): string | undefined {
    const xs = this.all(key);
    return (xs.find((x) => !this.isBest(x)) ?? xs[0])?.id;
  }

  /** for fromSeerr: the Play-now item, or `null` = checked, not on the NAS (the index is the truth, not Seerr's record) */
  lib(key: string): string | null {
    return this.get(key) ?? null;
  }

  add(key: string, id: string, path?: string): void {
    const xs = this.all(key);
    if (!xs.some((x) => x.id === id)) this.map.set(key, [...xs, { id, path }]);
  }

  /**
   * Pick the Jellyfin item for a lane. `best` never falls back to the Play-now copy: if there is no 4K item, there is
   * no Best-quality version yet (undefined).
   */
  forLane(key: string, lane: Lane, p: LanePointers = {}): string | undefined {
    const xs = this.all(key);
    if (lane === 'best') {
      if (p.jellyfinMediaId4k) return p.jellyfinMediaId4k;
      const byRoot = xs.find((x) => this.isBest(x));
      if (byRoot) return byRoot.id;
      if (xs.length > 1 && p.jellyfinMediaId) return xs.find((x) => x.id !== p.jellyfinMediaId)?.id;
      return undefined;
    }
    if (p.jellyfinMediaId && (xs.some((x) => x.id === p.jellyfinMediaId) || !xs.length)) return p.jellyfinMediaId;
    const notBest = xs.filter((x) => x.id !== p.jellyfinMediaId4k && !this.isBest(x));
    return (notBest[0] ?? xs.find((x) => x.id !== p.jellyfinMediaId4k) ?? xs[0])?.id;
  }
}
