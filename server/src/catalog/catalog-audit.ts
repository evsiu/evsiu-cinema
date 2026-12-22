// Catalog audit: builds every top-level page (Movies, Shows, each streaming service) and every curated collection the way a
// signed-in admin sees them, runs the shared page validator, and keeps the latest report: thin rows, repeats beyond the cap,
// empty collections, pages that failed to build. Run on demand (/api/admin/catalog-audit) and nightly.
import { COLLECTIONS, sampleDayInWindow } from '../../../shared/catalog/collections';
import { SERVICES } from '../../../shared/catalog/services';
import { validatePage } from '../../../shared/catalog/validate';
import { THEMES } from '../../../shared/search/themes';
import { allowedForProfile } from '../../../shared/filters';
import type { HomeData, Row, ServicePage, TitleSummary } from '../../../shared/types';
import type { LiveCatalog, Session } from './catalog';

export interface AuditReport {
  at: string;
  ms: number;
  pages: { page: string; rows: number; titles: number; thinRows: string[]; problems: string[]; error?: string }[];
  collections: { id: string; titles: number }[];
  thinCollections: string[];
  /** completeness: every collection whose first page came back full is read again twice as deep. It must grow (the page's "Show more"
   * reaches the rest); one that does not grow while TMDB has more is cut short. `deeper` is what the second read held. */
  recall: { id: string; first: number; deeper: number }[];
  recallIssues: string[];
  /** every seasonal / holiday collection read on a day inside its own window: what its tile page would show */
  seasonal: { id: string; title: string; day: string; titles: number; sample: string[] }[];
  thinSeasonal: string[];
  /** "See all" links that lead nowhere (empty list), or that widen a service page's list to every title */
  seeAllIssues: string[];
  /** search: every theme (in or out of season) and a set of everyday words, with how many titles each returns; the thin or empty ones are listed in searchIssues */
  searchIssues: string[];
  searchChecked: number;
  /** per service: what TMDB lists there (movies, shows), how many distinct titles the service page shows, and how many the page's own rows hold */
  serviceTotals: { service: string; tmdbMovies: number; tmdbShows: number; onPage: number; reachable: boolean; seeAllTotal: number; searchTotal: number }[];
  /** the NAS library as search sees it: what Jellyfin reports, what is searchable, and anything that does not add up */
  library: { jellyfin: number; searchable: number; notes: string[] } | null;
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

/** `pace` scales the pauses before a second look (1 on a real server, whose caches need the time; near 0 in tests, whose fakes answer at once) */
export function runCatalogAudit(catalog: LiveCatalog, s: Session, pace = 1): Promise<AuditReport> {
  if (running) return running;
  const t0 = Date.now();
  progress = { phase: 'pages', done: 0, total: 0, startedAt: t0 };
  running = (async () => {
    const pages: AuditReport['pages'] = [];
    // pages are judged after the catalog's own warm-up (which also fetches the certifications a children's page needs), not while it is still filling
    progress!.phase = 'warming';
    await Promise.resolve().then(() => catalog.warmCatalog?.()).catch(() => undefined);
    progress!.phase = 'pages';
    // the same pages as a children's profile sees them (the audit session with the kids ceiling): a page that is empty or thin there is a bug too
    const kidsSession: Session | undefined = await Promise.resolve().then(() => catalog.auditSession?.('kids')).catch(() => undefined);
    const base = [
      ...(['movie', 'show'] as const).map((k) => ({ name: k === 'movie' ? 'Movies' : 'Shows', key: `kind:${k}`, kind: k })),
      ...SERVICES.map((v) => ({ name: v.label, key: `svc:${v.id}`, kind: undefined })),
    ];
    const targets = [
      ...base.map((t) => ({ ...t, who: s, kids: false })),
      ...(kidsSession ? base.map((t) => ({ ...t, name: `Kids · ${t.name}`, who: kidsSession, kids: true })) : []),
    ];
    const defs = COLLECTIONS.filter((c) => !c.window);
    const seasonalDefs = COLLECTIONS.filter((x) => x.window);
    progress!.total = targets.length + defs.length + seasonalDefs.length;
    const tick = () => { progress!.done++; };
    // pages: three at a time (each build fans out its own upstream reads); the report keeps the list's order
    const seeAllLinks = new Map<string, string>(); // link -> page it was found on
    const pageResults = await pool(targets, 3, async (t) => {
      try {
        // a page cut short by its time budget (partial), or a children's page that is thin while the certification lookups are still filling,
        // is read again after a pause: what matters is what the page settles to, not what a cold cache gave in the first second
        let out: AuditReport['pages'][number] | undefined;
        for (let attempt = 0; attempt < 3; attempt++) {
          if (attempt) await new Promise((res) => setTimeout(res, pace * (attempt === 1 ? 4_000 : 12_000)));
          const meta = await catalog.pageWithMeta(t.who, t.key);
          const r = meta.value as HomeData | ServicePage;
          for (const x of r.rows) if (x.seeAll && /^\/(browse\?|theme\/|collections\/)/.test(x.seeAll) && !seeAllLinks.has(x.seeAll)) seeAllLinks.set(x.seeAll, `${t.key}|${t.name}/${x.id}`);
          const rep = validatePage(r.rows, { page: t.name, kind: t.kind, hero: r.hero, isPlaceholder: (x) => !x.id.startsWith('tmdb-') && !x.id.startsWith('jf-'), maxRowGroups: t.kind ? 2 : 3 });
          // every title on the page, one by one: the facts a tile and a title page are built from
          const seenT = new Map<string, TitleSummary>();
          for (const x of r.rows) for (const i of x.items) seenT.set(i.title.id, i.title);
          const bad = { name: [] as string[], year: [] as string[], poster: [] as string[], kind: [] as string[], released: [] as string[] };
          const today = new Date().toISOString().slice(0, 10);
          for (const ti of seenT.values()) {
            if (!ti.title?.trim()) bad.name.push(ti.id);
            if (!ti.unreleased && !(ti.year >= 1900 && ti.year <= new Date().getFullYear() + 2)) bad.year.push(ti.title);
            if (!ti.poster || (ti.poster.kind === 'proc' && ti.id.startsWith('tmdb-'))) bad.poster.push(ti.title);
            if (ti.kind !== 'movie' && ti.kind !== 'show') bad.kind.push(ti.title);
            if (ti.unreleased && ti.releaseDate && ti.releaseDate <= today) bad.released.push(ti.title);
            if (!ti.unreleased && ti.releaseDate && ti.releaseDate > today) bad.released.push(ti.title);
          }
          // a children's profile: every title on every page is within its ceiling, with a known rating (the rule the server applies; this proves the pages obey it)
          if (t.kids && t.who.profile.maxCert) {
            const over = [...seenT.values()].filter((ti) => !allowedForProfile(ti, t.who.profile));
            if (over.length) rep.page_problems.push(`${over.length} titles above this children's ceiling or unrated (${over.slice(0, 3).map((x) => `${x.title} ${x.cert ?? '?'}`).join(', ')})`);
          }
          const names = (l: string[]) => l.slice(0, 3).join(', ');
          if (bad.name.length) rep.page_problems.push(`${bad.name.length} titles with no name (${names(bad.name)})`);
          if (bad.year.length) rep.page_problems.push(`${bad.year.length} titles with an implausible year (${names(bad.year)})`);
          if (bad.kind.length) rep.page_problems.push(`${bad.kind.length} titles that are neither movie nor show (${names(bad.kind)})`);
          if (bad.released.length) rep.page_problems.push(`${bad.released.length} titles whose release date and Coming-soon state disagree (${names(bad.released)})`);
          if (bad.poster.length > Math.max(2, seenT.size * 0.02)) rep.page_problems.push(`${bad.poster.length} of ${seenT.size} titles have no real poster (${names(bad.poster)})`);
          if (t.kids && r.rows.length < 2) rep.page_problems.push(`only ${r.rows.length} rows for a children's profile`);
          out = {
            page: t.name, rows: r.rows.length, titles: new Set(r.rows.flatMap((x) => x.items.map((i) => i.title.id))).size,
            thinRows: r.rows.filter((x) => x.items.length < 8 && x.layout !== 'top10' && x.id !== 'coming-soon').map((x) => `${x.id} (${x.items.length})`),
            problems: [...rep.page_problems, ...rep.rows.flatMap((x) => (x.problems ?? []).map((p) => `${x.id}: ${p}`))].slice(0, 20),
          };
          if (!meta.partial && !(t.kids && out.problems.length)) break;
        }
        return out!;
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
      await new Promise((res) => setTimeout(res, pace * wait));
      await readAll(again, false);
    }
    const collections: AuditReport['collections'] = jobs.slice(0, defs.length).map((j) => ({ id: j.id, titles: j.n }));
    const seasonal: AuditReport['seasonal'] = jobs.slice(defs.length).map((j, i) => {
      const c = seasonalDefs[i]!;
      return { id: c.id, title: c.title, day: sampleDayInWindow(c, year), titles: j.n, sample: (j.row?.items ?? []).slice(0, 14).map((it) => `${it.title.title} (${it.title.year || '?'})`) };
    });
    const thinSeasonal = seasonal.filter((c) => c.titles < 8).map((c) => `${c.id} (${c.titles})`);
    // completeness, not just "not thin": a full first page (a cap, not the end of the list) must lead to more
    progress!.phase = 'completeness';
    const full = jobs.filter((j) => j.n >= j.limit - 10);
    const recall: AuditReport['recall'] = [];
    const recallIssues: string[] = [];
    await pool(full, 4, async (j) => {
      const deeper = await catalog.collectionRow(s, j.id, { limit: j.limit * 2, date: j.date }).then((r) => r.row?.items.length ?? 0, () => -1);
      recall.push({ id: j.id, first: j.n, deeper });
      if (deeper <= j.n) recallIssues.push(`${j.id}: ${j.n} titles at ${j.limit}, still ${deeper < 0 ? 'failed' : deeper} at ${j.limit * 2}`);
    });
    recall.sort((a, b) => a.id.localeCompare(b.id));
    const fixedSize = new Set(COLLECTIONS.filter((c) => c.group === 'franchises' && c.source.seeds?.length).map((c) => c.id)); // a film series is as long as it is (Middle-earth is six films)
    const curated = new Set(COLLECTIONS.filter((c) => (c.source as { titles?: readonly unknown[] }).titles?.length).map((c) => c.id)); // a hand-made list is as long as it is; only an empty one is a problem
    const thinCollections = collections.filter((c) => (curated.has(c.id) || fixedSize.has(c.id) ? c.titles < 4 : c.titles < 12)).map((c) => `${c.id} (${c.titles})`); // a series or hand-made list is as long as it is, but a page needs 4 to show at all
    // every "See all" that opens Browse is followed once: it must list something, and on a service page it must stay on that service
    progress!.phase = 'see-all links';
    const seeAllIssues: string[] = [];
    await pool([...seeAllLinks], 4, async ([link, found]) => {
      const where = found.slice(found.indexOf('|') + 1);
      // a theme or collection page: it must list something (how full a theme is, is the search probes' floor below)
      if (!link.startsWith('/browse?')) {
        const id = decodeURIComponent(link.split('/')[2] ?? '');
        const n = link.startsWith('/theme/')
          ? (catalog.searchSvc ? await Promise.resolve().then(() => catalog.searchSvc.search(s, { q: '', theme: id, pageSize: 60 })).then((r) => r.total, () => -1) : 8)
          : await Promise.resolve().then(() => catalog.collectionRow(s, id, { limit: 40 })).then((r) => r.row?.items.length ?? 0, () => -1);
        if (n < 1) seeAllIssues.push(`${where}: ${link} lists nothing${n < 0 ? ' (failed)' : ''}`);
        return;
      }
      const q = new URLSearchParams(link.slice(link.indexOf('?') + 1));
      if (found.startsWith('svc:') && !q.get('service')) seeAllIssues.push(`${where}: ${link} is not limited to its service`);
      const num = (k: string) => (q.get(k) ? Number(q.get(k)) : undefined);
      const r = await Promise.resolve().then(() => catalog.browse(s, { kind: (q.get('kind') as 'movie' | 'show' | null) ?? 'all', genre: q.get('genre') ?? undefined, decade: num('decade'), minScore: num('minScore'), language: q.get('language') ?? undefined, where: (q.get('where') as 'all' | 'nas' | 'ondemand' | null) ?? 'all', service: q.get('service') ?? undefined, sort: (q.get('sort') as 'popular' | 'newest' | null) ?? 'popular' })).catch(() => null);
      if (!r || r.items.length < 1) seeAllIssues.push(`${where}: ${link} lists nothing`);
    });
    // search: every theme the app offers, and everyday words, each must return real titles (themes need a floor, words need at least a few)
    progress!.phase = 'search';
    const searchIssues: string[] = [];
    const themeIds = THEMES.map((t) => t.id);
    const words = ['batman', 'christmas', 'space', 'heist', 'zombie', 'romcom', 'cooking', 'anime', 'documentary', 'superhero', 'a24', 'kids'];
    const probes = [...themeIds.map((id) => ({ label: `theme ${id}`, q: { q: '', theme: id } as const, floor: 8 })), ...words.map((w) => ({ label: `"${w}"`, q: { q: w } as const, floor: 5 })), ...SERVICES.map((v) => ({ label: `service "${v.label}"`, q: { q: v.label } as const, floor: 60 }))];
    if (catalog.searchSvc) await pool(probes, 4, async (p) => {
      let n = -1;
      for (let attempt = 0; attempt < 2 && n < p.floor; attempt++) {
        if (attempt) await new Promise((res) => setTimeout(res, pace * 3_000));
        const r = await Promise.resolve().then(() => catalog.searchSvc.search(s, { ...p.q, pageSize: 60 })).catch(() => null);
        n = r ? r.total : -1;
      }
      if (n < p.floor) searchIssues.push(`${p.label}: ${n < 0 ? 'failed' : n + ' titles'}`);
    });
    const searchChecked = catalog.searchSvc ? probes.length : 0;
    const totals = await Promise.resolve().then(() => catalog.merged?.providerTotals()).catch(() => undefined);
    const serviceTotals: AuditReport['serviceTotals'] = [];
    for (const v of SERVICES) {
      const t = totals?.[v.id];
      if (!t) continue;
      const page = pages.find((x) => x.page === v.label);
      const b = await Promise.resolve().then(() => catalog.browse(s, { kind: 'all', where: 'all', service: v.id, sort: 'popular' })).catch(() => null);
      // the same catalogue counted three ways (See all, a search of the service's name, TMDB's own list) must agree: a person sees each of them
      const sr = catalog.searchSvc ? await Promise.resolve().then(() => catalog.searchSvc.search(s, { q: v.label, pageSize: 10 })).catch(() => null) : null;
      const searchTotal = sr?.sources.upstreamTotal ?? 0;
      const seeAllTotal = b?.total ?? 0;
      if (searchTotal && seeAllTotal && Math.abs(searchTotal - seeAllTotal) > Math.max(25, searchTotal * 0.04)) searchIssues.push(`${v.label}: See all says ${seeAllTotal}, search says ${searchTotal}`);
      serviceTotals.push({ service: v.label, tmdbMovies: t.movies, tmdbShows: t.shows, onPage: page?.titles ?? 0, reachable: !!b && b.items.length > 0, seeAllTotal, searchTotal });
    }
    const cov = await Promise.resolve().then(() => catalog.coverage(s)).catch(() => null);
    const library = cov ? { jellyfin: cov.library.jellyfinReports.total, searchable: cov.library.searchable.total, notes: cov.notes } : null;
    const bad = pages.filter((p) => p.error || p.problems.length).length;
    last = {
      at: new Date().toISOString(), ms: Date.now() - t0, pages, collections, thinCollections, recall, recallIssues, seasonal, thinSeasonal, seeAllIssues, searchIssues, searchChecked, serviceTotals, library,
      summary: `${pages.length} pages (${bad} with problems), ${collections.length} collections (${thinCollections.length} under 12 titles), ${recall.length} full collections read deeper (${recallIssues.length} cut short), ${seasonal.length} seasonal (${thinSeasonal.length} under 8), ${seeAllLinks.size} See-all links (${seeAllIssues.length} with problems), ${searchChecked} searches (${searchIssues.length} thin)`,
    };
    return last;
  })().finally(() => { running = null; progress = null; });
  return running;
}
