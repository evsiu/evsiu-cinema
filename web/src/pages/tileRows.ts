import type { Row } from '../../../shared/types';

/** how long a tile's page waits for all of its lists before it shows the ones it has */
export const TOGETHER_MS = 900;
/** how long the film series may take once the page's own lists are in */
export const SERIES_MS = 5_000;

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * A tile page's rows, as they arrive. Quick answers (the usual case) come back as one list, in the page's order, and `show` is never
 * called. When something is slow, `show` gets what is there after TOGETHER_MS and again for each list that follows, always UNDER the rows
 * already shown, so nothing the person is looking at moves. The film series are extra: they get SERIES_MS after the page's own lists and
 * are then left for the next visit. (24 Dec 2026: Crunchyroll's anime lists answered in 15 ms, its film series in 25 s, and the page
 * stayed grey for all of it.)
 */
export async function arrivingRows(o: { lead: Row[]; own: Promise<Row[]>[]; series: Promise<Row[]> | null; show: (rows: Row[]) => void; togetherMs?: number; seriesMs?: number }): Promise<Row[]> {
  const got: (Row[] | null)[] = o.own.map(() => null);
  let series: Row[] | null = o.series ? null : [];
  let shown: Row[] | null = null;
  const flat = () => [...o.lead, ...got.flatMap((r) => r ?? []), ...(series ?? [])];
  const add = (rows: Row[]) => {
    if (!rows.length) return;
    shown = [...(shown ?? []), ...rows];
    o.show(shown);
  };
  const own = Promise.all(o.own.map((p, i) => p.catch(() => [] as Row[]).then((r) => {
    got[i] = r;
    if (shown) add(r);
  })));
  let closed = false;
  const last = o.series?.catch(() => [] as Row[]).then((r) => { if (!closed) series = r; });
  const all = Promise.all([own, last]);
  const quick = await Promise.race([all.then(() => true), wait(o.togetherMs ?? TOGETHER_MS).then(() => false)]);
  if (quick) return flat();
  shown = [];
  // the series wait for the page's own lists, so they always sit below them
  add([...o.lead, ...got.flatMap((r) => r ?? [])]);
  await own;
  // no lists, no film series (they are worked out from the films in those lists): an empty page says so at once
  if (!series && shown.length) await Promise.race([last, wait(o.seriesMs ?? SERIES_MS)]);
  closed = true;
  return [...shown, ...(series ?? [])];
}
