// The one order every channel list uses (the guide, the Channels tiles, channel up / down): by channel number, nothing else.
// Edison (15 Dec 2026): "can we not reorganize things, can we keep them ordered by channel number". A favourite, a channel with no guide
// and a channel that is down right now all stay at their number (greyed where they can't play); the ★ filter shows favourites alone.

/** "7.1" -> [7, 1], "1004" -> [1004]; undefined when the channel has no number */
function parts(n: number | string | undefined | null): number[] | undefined {
  if (typeof n === 'number') return Number.isFinite(n) ? [n] : undefined;
  const s = (n ?? '').trim();
  if (!/^\d+(?:[.-]\d+)*$/.test(s)) return undefined;
  return s.split(/[.-]/).map(Number);
}

/** antenna sub-channels by their over-the-air number (2.1 < 2.2 < 7.1), then the streaming lineup (100, 200, ... 5000); no number last, by name */
export function compareChannelNumber(a: { number?: number | string; name?: string }, b: { number?: number | string; name?: string }): number {
  const x = parts(a.number);
  const y = parts(b.number);
  if (x && y) {
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const d = (x[i] ?? -1) - (y[i] ?? -1);
      if (d) return d;
    }
  } else if (x || y) return x ? -1 : 1;
  return (a.name ?? '').localeCompare(b.name ?? '');
}

/** the list in channel-number order; the same array back when it already is (callers memoise on it) */
export function orderByNumber<T extends { number?: number | string; name?: string }>(channels: T[]): T[] {
  for (let i = 1; i < channels.length; i++) if (compareChannelNumber(channels[i - 1]!, channels[i]!) > 0) return [...channels].sort(compareChannelNumber);
  return channels;
}
