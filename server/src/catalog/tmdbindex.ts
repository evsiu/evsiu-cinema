// TMDB id → Jellyfin items. One TMDB id can map to several items (the same film in two libraries); the one to play is
// Seerr's own pointer (mediaInfo.jellyfinMediaId) when Jellyfin has it, else the first indexed copy.

export interface IndexedItem {
  id: string;
  path?: string;
}

export interface ItemPointers {
  jellyfinMediaId?: string | null;
}

export class TmdbIndex {
  constructor(readonly map = new Map<string, IndexedItem[]>()) {}

  static key(kind: 'movie' | 'tv', tmdbId: number | string): string {
    return `${kind}:${tmdbId}`;
  }

  all(key: string): IndexedItem[] {
    return this.map.get(key) ?? [];
  }

  has(key: string): boolean {
    return this.all(key).length > 0;
  }

  /** the item to play for a TMDB id */
  get(key: string): string | undefined {
    return this.all(key)[0]?.id;
  }

  /** for fromSeerr: the Play-now item, or `null` = checked, not on the NAS (the index is the truth, not Seerr's record) */
  lib(key: string): string | null {
    return this.get(key) ?? null;
  }

  add(key: string, id: string, path?: string): void {
    const xs = this.all(key);
    if (!xs.some((x) => x.id === id)) this.map.set(key, [...xs, { id, path }]);
  }

  /** the item to play, preferring Seerr's pointer when Jellyfin has it (or when nothing is indexed yet) */
  pick(key: string, p: ItemPointers = {}): string | undefined {
    const xs = this.all(key);
    if (p.jellyfinMediaId && (xs.some((x) => x.id === p.jellyfinMediaId) || !xs.length)) return p.jellyfinMediaId;
    return xs[0]?.id;
  }
}
