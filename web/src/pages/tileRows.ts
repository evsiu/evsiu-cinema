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

/** a collection's answer, as the server gives it: `partial` = still being built, what is there so far */
export type CollectionAnswer = { row: Row | null; partial?: boolean };
/** a list with fewer titles than this makes no row */
export const MIN_ROW = 4;

/**
 * One collection's row for a tile page. "No row" is only believed from a finished read: one that failed, or that the server was still
 * building (25 Dec 2026: just after midnight and a restart, all five Christmas lists hit the server's 12 s limit and the Christmas page
 * said it had not enough titles, on Christmas Day), is asked again a few times. `unfinished` = it never got a real answer.
 */
export async function readRow(read: () => Promise<CollectionAnswer>, o: { tries?: number; waitMs?: number } = {}): Promise<{ rows: Row[]; unfinished: boolean }> {
  const tries = o.tries ?? 4;
  for (let n = 1; ; n++) {
    const r = await read().catch(() => null);
    if (r?.row && r.row.items.length >= MIN_ROW) return { rows: [r.row], unfinished: false };
    if (r && !r.partial) return { rows: [], unfinished: false };
    if (n >= tries) return { rows: [], unfinished: true };
    await wait(o.waitMs ?? 1_500);
  }
}
