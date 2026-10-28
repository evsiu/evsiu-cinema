// Ad helpers: reading ad-break markers out of an HLS fragment's tags, and choosing which of your ads plays next.

/** what a fragment's playlist tags say about an ad break: `out` = a break starts (its length in seconds when known, else true), `inn` = it ends, `cont` = still inside one */
export interface CueState { out?: number | true; inn?: boolean; cont?: boolean; /** the relay tagged this segment as a stitched-in ad */ ad?: boolean }

export function cueFromTags(tags: readonly (readonly string[])[] | undefined): CueState {
  const c: CueState = {};
  for (const t of tags ?? []) {
    const name = (t[0] ?? '').replace(/^#/, '').toUpperCase();
    const val = t[1] ?? '';
    if (name === 'EXT-X-CUE-OUT') {
      const n = Number.parseFloat(/DURATION=([\d.]+)/i.exec(val)?.[1] ?? val);
      c.out = Number.isFinite(n) && n > 0 ? n : true;
    } else if (name === 'EXT-X-CUE-OUT-CONT') c.cont = true;
    else if (name === 'EXT-X-EVSIU-AD') c.ad = true;
    else if (name === 'EXT-X-CUE-IN') c.inn = true;
    else if (name === 'EXT-X-DATERANGE') {
      if (/SCTE35-OUT=/i.test(val)) {
        const d = Number.parseFloat(/(?:PLANNED-)?DURATION=([\d.]+)/i.exec(val)?.[1] ?? '');
        c.out = Number.isFinite(d) && d > 0 ? d : true;
      } else if (/SCTE35-IN=/i.test(val)) c.inn = true;
    } else if (name === 'EXT-OATCLS-SCTE35' || name === 'EXT-X-SCTE35') {
      // splice_insert / time_signal payloads are base64; the CUE-OUT/IN tags next to them carry the meaning, so nothing to do here
    }
  }
  return c;
}

/** `n` ads in random order, never the same one twice in a row (also across calls, via `last`) */
export function pickAds<T extends { id: string }>(list: readonly T[], n: number, last?: string, rnd: () => number = Math.random): T[] {
  const out: T[] = [];
  let prev = last;
  for (let i = 0; i < n && list.length; i++) {
    const pool = list.length > 1 ? list.filter((a) => a.id !== prev) : list;
    const a = pool[Math.floor(rnd() * pool.length)]!;
    out.push(a);
    prev = a.id;
  }
  return out;
}

export const adClock = (sec: number): string => `${Math.floor(Math.max(0, sec) / 60)}:${String(Math.floor(Math.max(0, sec) % 60)).padStart(2, '0')}`;
