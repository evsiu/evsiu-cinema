// Catalog audit: builds every top-level page (Movies, Shows, each streaming service) and every curated collection the way a
// signed-in admin sees them, runs the shared page validator, and keeps the latest report: thin rows, repeats beyond the cap,
// empty collections, pages that failed to build. Run on demand (/api/admin/catalog-audit) and nightly.
import { COLLECTIONS, sampleDayInWindow } from '../../shared/catalog/collections';
import { SERVICES } from '../../shared/catalog/services';
import { validatePage } from '../../shared/catalog/validate';
import type { HomeData, Row, ServicePage } from '../../shared/types';
import type { LiveCatalog, Session } from './catalog';

export interface AuditReport {
  at: string;
  ms: number;
  pages: { page: string; rows: number; titles: number; thinRows: string[]; problems: string[]; error?: string }[];
  collections: { id: string; titles: number }[];
  thinCollections: string[];
  /** every seasonal / holiday collection read on a day inside its own window: what its tile page would show */
  seasonal: { id: string; title: string; day: string; titles: number; sample: string[] }[];
  thinSeasonal: string[];
  summary: string;
}

let last: AuditReport | null = null;
let running: Promise<AuditReport> | null = null;
let progress: { phase: string; done: number; total: number; startedAt: number } | null = null;
export const lastAudit = (): AuditReport | null => last;
export const auditProgress = () => (running && progress ? { ...progress, elapsedMs: Date.now() - progress.startedAt } : null);
export const auditRunning = (): boolean => !!running;

/** runs `fn` over `items` with at most `n` in flight, in order of the list (results keep the list's order) */
async function pool<T, R>(items: readonly T[], n: number, fn: (x: T, i: number) => Promise<R>, tick?: () => void): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    for (let i = next++; i < items.length; i = next++) {
      out[i] = await fn(items[i]!, i);
      tick?.();
    }
  }));
  return out;
}

export function runCatalogAudit(catalog: LiveCatalog, s: Session): Promise<AuditReport> {
  if (running) return running;
  const t0 = Date.now();
  progress = { phase: 'pages', done: 0, total: 0, startedAt: t0 };
  running = (async () => {
    const pages: AuditReport['pages'] = [];
    const targets = [
      ...(['movie', 'show'] as const).map((k) => ({ name: k === 'movie' ? 'Movies' : 'Shows', key: `kind:${k}`, kind: k })),
      ...SERVICES.map((v) => ({ name: v.label, key: `svc:${v.id}`, kind: undefined })),
    ];
    const defs = COLLECTIONS.filter((c) => !c.window);
    const seasonalDefs = COLLECTIONS.filter((x) => x.window);
    progress!.total = targets.length + defs.length + seasonalDefs.length;
    const tick = () => { progress!.done++; };
    // pages: three at a time (each build fans out its own upstream reads); the report keeps the list's order
    const pageResults = await pool(targets, 3, async (t) => {
      try {
        const r = (await catalog.pageWithMeta(s, t.key)).value as HomeData | ServicePage;
        const rep = validatePage(r.rows, { page: t.name, kind: t.kind, hero: r.hero, isPlaceholder: (x) => !x.id.startsWith('tmdb-') && !x.id.startsWith('jf-'), maxRowGroups: t.kind ? 2 : 3 });
        return {
          page: t.name, rows: r.rows.length, titles: new Set(r.rows.flatMap((x) => x.items.map((i) => i.title.id))).size,
          thinRows: r.rows.filter((x) => x.items.length < 8 && x.layout !== 'top10' && x.id !== 'coming-soon').map((x) => `${x.id} (${x.items.length})`),
          problems: [...rep.page_problems, ...rep.rows.flatMap((x) => (x.problems ?? []).map((p) => `${x.id}: ${p}`))].slice(0, 20),
        } as AuditReport['pages'][number];
      } catch (e) {
        return { page: t.name, rows: 0, titles: 0, thinRows: [], problems: [], error: e instanceof Error ? e.message : String(e) } as AuditReport['pages'][number];
      }
    }, tick);
    pages.push(...pageResults);
    progress!.phase = 'collections';
    // Every collection (and every holiday at a day inside its own window) is read once, six at a time. A cold read is cut short by the page budget
    // (partial: few or no titles): that is a slow cache, not an empty collection. So only the thin or partial ones are read again, together, after a pause
    // that lets the upstream caches fill (two more rounds) - the same accuracy as reading each one four times, in a fraction of the time.
    type Job = { id: string; thin: number; limit: number; date?: Date; n: number; settled: boolean; row: Row | null };
    const year = new Date().getFullYear();
    const jobs: Job[] = [
      ...defs.map((c) => ({ id: c.id, thin: 12, limit: 120, n: 0, settled: false, row: null as Row | null })),
      ...seasonalDefs.map((c) => ({ id: c.id, thin: 8, limit: 60, date: new Date(`${sampleDayInWindow(c, year)}T19:00:00Z`), n: 0, settled: false, row: null as Row | null })),
    ];
    const readAll = (list: Job[], count: boolean) => pool(list, 6, async (j) => {
      const r = await catalog.collectionRow(s, j.id, { limit: j.limit, date: j.date }).catch(() => null);
      j.n = r?.row?.items.length ?? 0;
      j.row = r?.row ?? null;
      j.settled = j.n >= j.thin && !r?.partial;
    }, count ? tick : undefined);
    await readAll(jobs, true);
    for (const wait of [3_000, 10_000]) {
      const again = jobs.filter((j) => !j.settled);
      if (!again.length) break;
      progress!.phase = `re-reading ${again.length} thin or partial`;
      await new Promise((res) => setTimeout(res, wait));
      await readAll(again, false);
    }
    const collections: AuditReport['collections'] = jobs.slice(0, defs.length).map((j) => ({ id: j.id, titles: j.n }));
    const seasonal: AuditReport['seasonal'] = jobs.slice(defs.length).map((j, i) => {
      const c = seasonalDefs[i]!;
      return { id: c.id, title: c.title, day: sampleDayInWindow(c, year), titles: j.n, sample: (j.row?.items ?? []).slice(0, 14).map((it) => `${it.title.title} (${it.title.year || '?'})`) };
    });
    const thinSeasonal = seasonal.filter((c) => c.titles < 8).map((c) => `${c.id} (${c.titles})`);
    const fixedSize = new Set(COLLECTIONS.filter((c) => c.group === 'franchises' && c.source.seeds?.length).map((c) => c.id)); // a film series is as long as it is (Middle-earth is six films)
    const curated = new Set(COLLECTIONS.filter((c) => (c.source as { titles?: readonly unknown[] }).titles?.length).map((c) => c.id)); // a hand-made list is as long as it is; only an empty one is a problem
    const thinCollections = collections.filter((c) => (curated.has(c.id) || fixedSize.has(c.id) ? c.titles < 4 : c.titles < 12)).map((c) => `${c.id} (${c.titles})`); // a series or hand-made list is as long as it is, but a page needs 4 to show at all
    const bad = pages.filter((p) => p.error || p.problems.length).length;
    last = {
      at: new Date().toISOString(), ms: Date.now() - t0, pages, collections, thinCollections, seasonal, thinSeasonal,
      summary: `${pages.length} pages (${bad} with problems), ${collections.length} collections (${thinCollections.length} under 12 titles), ${seasonal.length} seasonal (${thinSeasonal.length} under 8)`,
    };
    return last;
  })().finally(() => { running = null; progress = null; });
  return running;
}
