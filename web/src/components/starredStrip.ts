import type { LiveChannel } from '../../../shared/types';

/** the strip's tiles: every starred channel, each once (by id and by name), in guide order; never capped (the row scrolls) */
export function starredStrip(channels: LiveChannel[], starredOnly = true): LiveChannel[] {
  const seen = new Set<string>();
  const out: LiveChannel[] = [];
  for (const c of starredOnly ? channels.filter((x) => x.favorite) : channels) {
    const k = c.name.toLowerCase().replace(/[^a-z0-9]+/g, '') || c.id;
    if (seen.has(c.id) || seen.has(`n:${k}`)) continue;
    seen.add(c.id);
    seen.add(`n:${k}`);
    out.push(c);
  }
  return out;
}
