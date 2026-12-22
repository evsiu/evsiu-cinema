import { favKey } from '../../../shared/channel-health';
import type { LiveChannel } from '../../../shared/types';

/** the strip's tiles: every starred channel, each once (by id and by name), in guide order; never capped (the row scrolls) */
export function starredStrip(channels: LiveChannel[], starredOnly = true): LiveChannel[] {
  const seen = new Set<string>();
  const out: LiveChannel[] = [];
  for (const c of starredOnly ? channels.filter((x) => x.favorite) : channels) {
    const k = favKey(c.name) || c.id;
    if (seen.has(c.id) || seen.has(`n:${k}`)) continue;
    seen.add(c.id);
    seen.add(`n:${k}`);
    out.push(c);
  }
  return out;
}

export type StarStatus = { id: string; dead: boolean }[];

/** the guide with the newer marks on its starred channels; the same array back when nothing differs (the guide is memoised on it) */
export function withStarStatus(channels: LiveChannel[], status: StarStatus | undefined): LiveChannel[] {
  if (!status?.length) return channels;
  const by = new Map(status.map((s) => [s.id, s.dead]));
  let any = false;
  const out = channels.map((c) => {
    const dead = by.get(c.id);
    if (dead === undefined || dead === !!c.dead) return c;
    any = true;
    return { ...c, dead };
  });
  return any ? out : channels;
}

/** the starred channels are not the ones this guide holds (starred on another device, or a channel got a new id): it has to be read again */
export const starsDiffer = (channels: LiveChannel[], status: StarStatus): boolean => {
  const mine = channels.filter((c) => c.favorite).map((c) => c.id).sort().join();
  return mine !== status.map((s) => s.id).sort().join();
};
