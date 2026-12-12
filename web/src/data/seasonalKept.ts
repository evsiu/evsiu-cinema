// The last "which in-season collections have titles" answer, kept on the device for its (profile|day) key (components/SeasonalDecor.tsx).
// The next start of the app draws the season tiles with the page instead of holding their place empty until the server answers
// (12 Dec 2026, Fire TV: the tiles came in on their own after Home). The server is still asked; a different answer updates the tiles.
import { load, save } from './store';

const KEY = 'seasonalFilled';

export function keptFilled(key: string): ReadonlySet<string> | undefined {
  const kept = load<{ key?: unknown; ids?: unknown } | null>(KEY, null);
  if (!kept || kept.key !== key || !Array.isArray(kept.ids)) return undefined;
  return new Set(kept.ids.filter((x): x is string => typeof x === 'string'));
}

export function keepFilled(key: string, ids: readonly string[]): void {
  save(KEY, { key, ids });
}
