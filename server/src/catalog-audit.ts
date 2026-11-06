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
export const lastAudit = (): AuditReport | null => last;

export function runCatalogAudit(catalog: LiveCatalog, s: Session): Promise<AuditReport> {
  if (running) return running;
  running = (async () => {
    const t0 = Date.now();
    const pages: AuditReport['pages'] = [];
    const targets = [
      ...(['movie', 'show'] as const).map((k) => ({ name: k === 'movie' ? 'Movies' : 'Shows', key: `kind:${k}`, kind: k })),
      ...SERVICES.map((v) => ({ name: v.label, key: `svc:${v.id}`, kind: undefined })),
    ];
    for (const t of targets) {
      try {
        const r = (await catalog.pageWithMeta(s, t.key)).value as HomeData | ServicePage;
        const rep = validatePage(r.rows, { page: t.name, kind: t.kind, hero: r.hero, isPlaceholder: (x) => !x.id.startsWith('tmdb-') && !x.id.startsWith('jf-'), maxRowGroups: t.kind ? 2 : 3 });
        pages.push({
          page: t.name, rows: r.rows.length, titles: new Set(r.rows.flatMap((x) => x.items.map((i) => i.title.id))).size,
          thinRows: r.rows.filter((x) => x.items.length < 8 && x.layout !== 'top10' && x.id !== 'coming-soon').map((x) => `${x.id} (${x.items.length})`),
          problems: [...rep.page_problems, ...rep.rows.flatMap((x) => (x.problems ?? []).map((p) => `${x.id}: ${p}`))].slice(0, 20),
        });
      } catch (e) {
        pages.push({ page: t.name, rows: 0, titles: 0, thinRows: [], problems: [], error: e instanceof Error ? e.message : String(e) });
      }
    }
    const collections: AuditReport['collections'] = [];
    const defs = COLLECTIONS.filter((c) => !c.window);
    // a cold collection read is cut short by the page budget (partial: few or no titles). That is a slow cache, not an empty collection, so a thin or partial result is read again
    // (the first pass warmed the upstream caches) up to three more times before it is reported thin
    const settle = async (read: () => Promise<{ row: { items: unknown[] } | null; partial: boolean } | null>, thin: number): Promise<number> => {
      let n = 0;
      for (let k = 0; k < 4; k++) {
        const r = await read().catch(() => null);
        n = r?.row?.items.length ?? 0;
        if (n >= thin && !r?.partial) break;
        if (k < 3) await new Promise((res) => setTimeout(res, k === 0 ? 3_000 : 15_000));
      }
      return n;
    };
    for (const c of defs) collections.push({ id: c.id, titles: await settle(() => catalog.collectionRow(s, c.id, { limit: 120 }), 12) });
    const seasonal: AuditReport['seasonal'] = [];
    const year = new Date().getFullYear();
    for (const c of COLLECTIONS.filter((x) => x.window)) {
      const day = sampleDayInWindow(c, year);
      const when = new Date(`${day}T19:00:00Z`);
      const got: { row: Row | null }[] = [];
      const n = await settle(async () => { const x = await catalog.collectionRow(s, c.id, { limit: 60, date: when }); got.push(x); return x; }, 8);
      const row = got[got.length - 1]?.row;
      seasonal.push({ id: c.id, title: c.title, day, titles: n, sample: (row?.items ?? []).slice(0, 14).map((i) => `${i.title.title} (${i.title.year || '?'})`) });
    }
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
  })().finally(() => { running = null; });
  return running;
}
