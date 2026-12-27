// The other versions of a film: extended, director's ... (Edison, 26 Dec 2026: one page per film, the theatrical cut first).
//
// Radarr keeps ONE file per film, so a second version never goes through it: like an extra audio language (companions.ts) it goes straight
// into AltMount's "Default" category (<mount>/complete/<name>/<video>), and a small Jellyfin library of its own ("Film version <name>", hidden from the
// catalogue: jellyfin.ts isNonCatalogFolder) makes it playable. The film's library file is never touched.
//
// Which versions exist comes from the release names a search already returned when the film's page was opened (resolve-ahead.ts `onHits`); a
// film in the library, which that search skips, is looked up once and remembered for KNOWN_MS. Nothing is fetched before Play.
// A copy leaves on the replays' clock (shared/replay-retention.ts); the place in it is the app's own ledger's and stays.
import { mountFs } from '../playback/mountio';
import { join } from 'node:path';
import { THEATRICAL, cutLabel, cutOfRelease, cutOrder, cutTitleId, looseCut } from '../../../shared/cuts';
import { replayLeavesAt } from '../../../shared/replay-retention';
import type { PrepareEvent } from '../../../shared/types';
import { fetchText } from '../usenet/nzb-source';
import { biggestVideo, type CompanionConfig } from './companions';
import type { HedgedSearch, HedgeQuery, Hit } from './hedged-search';
import { homeFirst, type Market } from './release-market';
import { hardcodedSubs, theatreCopy, type ReleaseRanker } from './release-rank';
import { triageSig, type ReleaseTriage, type TriageCandidate } from './release-triage';

const DAY = 86_400_000;
/** how long "these versions exist" is believed */
const KNOWN_MS = 14 * DAY;
/** hits with their download links stay in memory only (the links carry a key) */
const HITS_MS = 6 * 3_600_000;
const MAX_TRIES = 4;
/** a version said to be the theatrical one must have the film's listed length, give or take */
const SAME_LENGTH = 0.04;

/** on wherever a second copy of a film can be fetched at all */
export const cutsOn = (c: CompanionConfig, env: NodeJS.ProcessEnv = process.env): boolean => !!c.prowlarr && !!c.altmount && !/^(off|0|false|no)$/i.test((env.CUTS ?? '').trim());

export interface CutsKnown { at: number; counts: Record<string, number>; plain: number; /** the version the film's own Play would fetch, when its best copy is not the theatrical one */ first?: string }
export interface CutCopy {
  tmdbId: number;
  cut: string;
  status: 'working' | 'ready' | 'failed';
  stage?: 'searching' | 'fetching' | 'library';
  name?: string;
  nzoId?: string;
  path?: string;
  itemId?: string;
  runtimeSec?: number;
  release?: string;
  why?: string;
  at: number;
}
/** the film a version belongs to */
export interface CutFilm { tmdbId: number; query: HedgeQuery; /** the length TMDB lists */ runtimeMin?: number; /** its own language and the viewer's: a copy made for another country goes last */ market?: Market }

export interface CutsDeps {
  fetchImpl: typeof fetch;
  /** two small tables: what is known to exist, and the copies held */
  known: CutStore;
  copies: CutStore;
  hedge?: Pick<HedgedSearch, 'search'>;
  ranker?: Partial<Pick<ReleaseRanker, 'rank' | 'lowQuality'>>;
  triage?: () => Pick<ReleaseTriage, 'enabled' | 'select' | 'freshNzb' | 'holdForGrab'> | undefined;
  /** make Jellyfin list the file in this folder of `root`; its item id and length */
  listItem: (root: string, folder: string) => Promise<{ itemId: string; runtimeSec?: number } | undefined>;
  /** have Jellyfin forget these folders, or every version's folder but those */
  unlist?: (o: { folders: string[] } | { keep: string[] }) => Promise<void>;
  /** last play of an item, and whether someone is playing it */
  playing?: (itemId: string) => Promise<{ now: boolean; last: number | null }>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (msg: string, d?: Record<string, unknown>) => void;
}
export interface CutStore { all: () => { key: string; value: string }[]; put: (key: string, value: string) => void; remove: (key: string) => void }

const load = <T>(s: CutStore): Map<string, T> => {
  const m = new Map<string, T>();
  for (const r of s.all()) try { m.set(r.key, JSON.parse(r.value) as T); } catch { /* a broken row */ }
  return m;
};
const keyOf = (tmdbId: number, cut: string) => `${tmdbId}~${cut}`;
class Cancelled extends Error {}

export class Cuts {
  private known: Map<string, CutsKnown>;
  private copies: Map<string, CutCopy>;
  private hits = new Map<number, { at: number; list: Hit[] }>();
  private looking = new Map<number, Promise<void>>();
  private running = new Map<string, { cancelled: boolean }>();

  constructor(readonly cfg: Pick<CompanionConfig, 'enabled' | 'prowlarr' | 'altmount' | 'mount'>, private d: CutsDeps) {
    this.known = load<CutsKnown>(d.known);
    this.copies = load<CutCopy>(d.copies);
    // a fetch cut short by a restart: Play starts it again
    for (const [k, c] of this.copies) if (c.status === 'working') this.drop(k);
  }

  attach(o: Pick<CutsDeps, 'hedge' | 'ranker' | 'triage'>): void {
    Object.assign(this.d, o);
  }

  private now(): number { return (this.d.now ?? Date.now)(); }
  private sleep(ms: number): Promise<void> { return (this.d.sleep ?? ((n) => new Promise((r) => setTimeout(r, n))))(ms); }
  private save(c: CutCopy): CutCopy {
    const k = keyOf(c.tmdbId, c.cut);
    this.copies.set(k, c);
    this.d.copies.put(k, JSON.stringify(c));
    return c;
  }
  private drop(k: string): void {
    this.copies.delete(k);
    this.d.copies.remove(k);
  }

  // ---------- which versions exist ----------

  /** what a search returned for this film (`best`: the copy its own Play would take) */
  async learn(tmdbId: number, hits: Hit[], best?: string): Promise<void> {
    const seen = new Map<string, Set<string>>();
    const usable: Hit[] = [];
    for (const h of hits) {
      const t = h.title ?? '';
      if (!t || theatreCopy({ title: t }) || hardcodedSubs(t)) continue;
      const cut = cutOfRelease(t);
      if (cut === 'fan') continue;
      if (cut && (await this.d.ranker?.lowQuality?.('radarr', t).catch(() => undefined))) continue;
      usable.push(h);
      const k = cut ?? '';
      seen.set(k, (seen.get(k) ?? new Set()).add(t.toLowerCase()));
    }
    this.hits.set(tmdbId, { at: this.now(), list: usable });
    if (this.hits.size > 60) this.hits.delete(this.hits.keys().next().value as number);
    const counts: Record<string, number> = {};
    for (const [k, names] of seen) if (k && (!looseCut(k) || names.size > 1)) counts[k] = names.size;
    const first = best ? cutOfRelease(best) : undefined;
    const known: CutsKnown = { at: this.now(), counts, plain: seen.get('')?.size ?? 0, ...(first && counts[first] ? { first } : {}) };
    this.known.set(String(tmdbId), known);
    this.d.known.put(String(tmdbId), JSON.stringify(known));
  }

  pending(tmdbId: number): boolean {
    const k = this.known.get(String(tmdbId));
    return this.cfg.enabled && (!k || this.now() - k.at > KNOWN_MS);
  }

  /** a search somebody else ran: `look` waits for it instead of asking the indexers again */
  hear(tmdbId: number, hits: Hit[], best?: string): void {
    const p = this.learn(tmdbId, hits, best).catch(() => undefined).finally(() => this.looking.get(tmdbId) === p && this.looking.delete(tmdbId));
    this.looking.set(tmdbId, p);
  }

  /** look once; a search that could not run (budget, indexers away) teaches nothing and is tried again another time */
  look(f: CutFilm): Promise<void> {
    const have = this.looking.get(f.tmdbId);
    if (have) return have;
    const p = (async () => {
      const hits = await this.search(f, 'resolve');
      if (hits) await this.learn(f.tmdbId, hits);
    })().catch((e: Error) => this.d.log?.('looking for versions failed', { tmdb: f.tmdbId, why: e.message })).finally(() => this.looking.delete(f.tmdbId));
    this.looking.set(f.tmdbId, p);
    return p;
  }

  private async search(f: CutFilm, consumer: 'user' | 'resolve'): Promise<Hit[] | null> {
    if (!this.d.hedge) return null;
    const r = await this.d.hedge.search(f.query, consumer);
    const late = r.complete ? [] : await Promise.race([r.late.catch(() => [] as Hit[]), this.sleep(10_000).then(() => [] as Hit[])]);
    if (!r.hits.length && !late.length && !r.perIndexer.some((x) => x.status === 'ok')) return null;
    return [...r.hits, ...late];
  }

  /**
   * The film's versions, the page's own first, or [] when there is no choice. `lib`: what the library's file is ('' = its name says nothing and its length is
   * longer than listed), undefined = the film is not in the library.
   */
  list(tmdbId: number, lib?: string): { id: string; label: string; titleId: string; copy?: CutCopy }[] {
    const k = this.known.get(String(tmdbId));
    const counts = k?.counts ?? {};
    const ids = new Set(Object.keys(counts));
    for (const c of this.copies.values()) if (c.tmdbId === tmdbId && c.status === 'ready') ids.add(c.cut);
    if (k?.plain) ids.add(THEATRICAL);
    const own = lib ?? k?.first ?? (ids.has(THEATRICAL) || !ids.size ? THEATRICAL : [...ids].sort((a, b) => (counts[b] ?? 0) - (counts[a] ?? 0))[0]!);
    ids.delete(own);
    if (!ids.size) return [];
    const film = { id: own || 'own', label: own ? cutLabel(own) : 'Longer version', titleId: `tmdb-movie-${tmdbId}` };
    const rest = [...ids].map((id) => ({ id, label: cutLabel(id), titleId: cutTitleId(tmdbId, id), copy: this.copies.get(keyOf(tmdbId, id)) }));
    return [film, ...rest].sort((a, b) => cutOrder(a.id, b.id));
  }

  // ---------- a version's copy ----------

  copy(tmdbId: number, cut: string): CutCopy | undefined {
    return this.copies.get(keyOf(tmdbId, cut));
  }
  byItem(itemId: string): CutCopy | undefined {
    return [...this.copies.values()].find((c) => c.itemId === itemId);
  }
  /** the file went away under us */
  forget(tmdbId: number, cut: string): void {
    this.drop(keyOf(tmdbId, cut));
  }

  event(tmdbId: number, cut: string): PrepareEvent {
    const c = this.copy(tmdbId, cut);
    const label = cutLabel(cut);
    if (!c) return { step: 'requested', stageId: 'request', progress: 0.03, message: 'Sending request…' };
    if (c.status === 'ready') return { step: 'ready', stageId: 'ready', progress: 1, message: 'Ready' };
    if (c.status === 'failed') return { step: 'failed', progress: 0, message: c.why ?? 'This version could not be loaded.' };
    if (c.stage === 'library') return { step: 'library', stageId: 'library', progress: 0.9, message: 'Adding it to your library' };
    if (c.stage === 'fetching') return { step: 'found', stageId: 'fetching', progress: 0.55, message: `Loading the ${label} version` };
    return { step: 'searching', stageId: 'searching', progress: 0.2, message: `Finding the ${label} version` };
  }

  /** Play on a version that is not here: fetch it (one run per version, whoever asks) */
  want(f: CutFilm, cut: string): void {
    const k = keyOf(f.tmdbId, cut);
    if (!this.cfg.enabled || this.copies.get(k)?.status === 'ready' || this.running.has(k)) return;
    const run = { cancelled: false };
    this.running.set(k, run);
    this.save({ tmdbId: f.tmdbId, cut, status: 'working', stage: 'searching', at: this.now() });
    void this.fetch(f, cut, run)
      .catch((e: Error) => {
        if (e instanceof Cancelled) return this.drop(k);
        this.d.log?.('version not fetched', { tmdb: f.tmdbId, cut, why: e.message });
        this.save({ tmdbId: f.tmdbId, cut, status: 'failed', why: `No working copy of the ${cutLabel(cut)} version was found. Try again later, or play another version.`, at: this.now() });
      })
      .finally(() => this.running.delete(k));
  }

  cancel(tmdbId: number, cut: string): boolean {
    const r = this.running.get(keyOf(tmdbId, cut));
    if (r) r.cancelled = true;
    return !!r;
  }

  private async candidates(f: CutFilm, cut: string): Promise<TriageCandidate[]> {
    let have = this.hits.get(f.tmdbId);
    if (!have || this.now() - have.at > HITS_MS) {
      const hits = await this.search(f, 'user');
      if (hits) await this.learn(f.tmdbId, hits);
      have = this.hits.get(f.tmdbId);
    }
    const named = (have?.list ?? []).filter((h) => cutOfRelease(h.title) === cut);
    // nothing says "theatrical" on most theatrical copies: those without a version name come after the ones that do, and their length is checked
    const plain = cut === THEATRICAL ? (have?.list ?? []).filter((h) => cutOfRelease(h.title) === undefined) : [];
    const ranked = async (xs: Hit[]) => (xs.length > 1 ? (await this.d.ranker?.rank?.('radarr', xs).catch(() => undefined))?.list ?? xs : xs);
    const cands = [...(await ranked(named)), ...(await ranked(plain))].map((h, rank) => ({ sig: triageSig(h), guid: h.guid, indexerId: h.indexerId, title: (h.title ?? '').trim(), size: h.size, downloadUrl: h.downloadUrl, rank, source: 'prowlarr' as const, publishDate: h.publishDate, indexer: h.indexer ?? undefined }));
    const out: TriageCandidate[] = [];
    for (const c of homeFirst(cands, f.market)) {
      if (out.length >= 12) break;
      if (c.downloadUrl && !(await this.d.ranker?.lowQuality?.('radarr', c.title).catch(() => undefined))) out.push(c);
    }
    return out.map((c, rank) => ({ ...c, rank }));
  }

  private async fetch(f: CutFilm, cut: string, run: { cancelled: boolean }): Promise<void> {
    const alive = () => { if (run.cancelled) throw new Cancelled(); };
    const step = (x: Partial<CutCopy>) => { alive(); return this.save({ tmdbId: f.tmdbId, cut, status: 'working', at: this.now(), ...x }); };
    let left = await this.candidates(f, cut);
    const tri = this.d.triage?.();
    for (let n = 1; n <= MAX_TRIES && left.length; n++) {
      alive();
      // the same check the film's own copies get: is it still on the provider?
      const sel = tri?.enabled ? await tri.select(left, { itemKey: `${cutTitleId(f.tmdbId, cut)}`, consumer: 'user' }).catch(() => undefined) : undefined;
      const c = sel ? sel.pick ?? sel.fallback : left[0];
      if (!c) break;
      left = left.filter((x) => x !== c && x.sig !== c.sig && sel?.results.get(x.sig)?.verdict !== 'dead');
      const name = `evsiu-cut-${f.tmdbId}-${cut}-${this.now().toString(36)}${n}`;
      let nzoId: string | undefined;
      try {
        step({ stage: 'fetching', release: c.title, name });
        const xml = tri && (tri.freshNzb(c.sig) !== undefined || (await tri.holdForGrab(c))) ? tri.freshNzb(c.sig)! : await fetchText({ fetchImpl: this.d.fetchImpl, prowlarr: this.cfg.prowlarr }, c.downloadUrl!, 60_000);
        if (!/<segment\b[^>]*\bbytes="[1-9]/i.test(xml)) throw new Error('not a usable NZB');
        alive();
        nzoId = await this.add(xml, name);
        const path = await this.landed(name, alive);
        step({ stage: 'library', release: c.title, name });
        const it = await this.d.listItem(join(this.cfg.mount, 'complete'), name);
        if (!it) throw new Error('Jellyfin did not list it');
        const min = (it.runtimeSec ?? 0) / 60;
        if (cut === THEATRICAL && cutOfRelease(c.title) !== THEATRICAL && f.runtimeMin && min && Math.abs(min - f.runtimeMin) > f.runtimeMin * SAME_LENGTH) throw new Error(`${Math.round(min)} min, listed ${f.runtimeMin}`);
        step({ status: 'ready', stage: undefined, release: c.title, name, nzoId, path, ...it });
        this.d.log?.('version ready', { tmdb: f.tmdbId, cut, release: c.title, tries: n });
        return;
      } catch (e) {
        await this.erase(name, nzoId);
        if (e instanceof Cancelled) throw e;
        this.d.log?.('version candidate failed', { tmdb: f.tmdbId, cut, release: c.title, why: (e as Error).message });
      }
    }
    throw new Error('no candidate worked');
  }

  private sab(q: Record<string, string>, init: RequestInit = {}, ms = 15_000): Promise<Response> {
    const a = this.cfg.altmount!;
    return this.d.fetchImpl(`${a.url}/sabnzbd/api?${new URLSearchParams({ ...q, apikey: a.apiKey, output: 'json' })}`, { ...init, signal: AbortSignal.timeout(ms) });
  }

  private async add(nzb: string, name: string): Promise<string | undefined> {
    const form = new FormData();
    form.append('name', new Blob([nzb], { type: 'application/x-nzb' }), `${name}.nzb`);
    const r = await this.sab({ mode: 'addfile', cat: 'Default', nzbname: name }, { method: 'POST', body: form }, 60_000);
    if (!r.ok) throw new Error(`altmount add ${r.status}`);
    return ((await r.json().catch(() => ({}))) as { nzo_ids?: string[] }).nzo_ids?.[0];
  }

  /** the video once AltMount has it on the mount (a person is waiting: asked every 2 s), or an error */
  private async landed(name: string, alive: () => void): Promise<string> {
    for (let i = 0; i < 300; i++) {
      alive();
      const r = await this.sab({ mode: 'history', limit: '50' }).catch(() => null);
      const slots = r?.ok ? ((await r.json().catch(() => ({}))) as { history?: { slots?: { name?: string; nzb_name?: string; status?: string; fail_message?: string }[] } }).history?.slots ?? [] : [];
      const s = slots.find((x) => x.name === name || (x.nzb_name ?? '').replace(/\.nzb$/i, '') === name);
      if (s?.status === 'Failed') throw new Error(`altmount: ${s.fail_message || 'failed'}`);
      const f = s?.status === 'Completed' ? await biggestVideo(join(this.cfg.mount, 'complete', name)) : null;
      if (f) return f;
      await this.sleep(2000);
    }
    throw new Error('altmount: not ready after 10 min');
  }

  /** the way Radarr and Sonarr tell their download client to delete a download and its files */
  private async erase(name: string, nzoId: string | undefined): Promise<void> {
    await this.d.unlist?.({ folders: [name] }).catch((e: Error) => this.d.log?.('version still listed', { name, why: e.message }));
    if (!nzoId) return;
    for (const mode of ['queue', 'history']) await this.sab({ mode, name: 'delete', value: nzoId, del_files: '1' }).catch(() => undefined);
    this.d.log?.('version removed', { name });
  }

  // ---------- leaving ----------

  /** the copies whose time is up, on the films' own clock; one being played, or whose plays can't be read, stays */
  async clean(o: { idleDays: number; unstartedDays: number; dry?: boolean }): Promise<CutCopy[]> {
    const out: CutCopy[] = [];
    for (const [k, c] of [...this.copies]) {
      if (c.status !== 'ready' || !c.itemId || !c.path) continue;
      const p = await this.d.playing?.(c.itemId).catch(() => undefined);
      if (!p) continue;
      const at = replayLeavesAt({ id: k, league: '', title: '', path: c.path, sizeBytes: 0, addedAt: c.at, itemIds: [c.itemId], lastPlayedAt: p.last, playingNow: p.now }, o);
      if (at === null || at > this.now()) continue;
      out.push(c);
      if (o.dry) continue;
      await this.erase(c.name!, c.nzoId);
      this.drop(k);
    }
    // (also what a restart in the middle of a fetch left behind)
    if (!o.dry && !this.running.size) await this.d.unlist?.({ keep: [...this.copies.values()].flatMap((c) => c.name ?? []) }).catch(() => undefined);
    return out;
  }

  /** is the file still there? Only a clear "no such file" says no: a mount that is away is not a missing film */
  async gone(c: CutCopy): Promise<boolean> {
    if (!c.path) return true;
    // (an empty mount point says "no such file" about everything)
    const { stat } = mountFs('background');
    if (!(await stat(join(this.cfg.mount, 'complete')).catch(() => null))) return false;
    return stat(c.path).then(() => false, (e: NodeJS.ErrnoException) => e.code === 'ENOENT');
  }
}
