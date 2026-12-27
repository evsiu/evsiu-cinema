// Extra audio languages, set ahead (Edison, 10 Dec 2026: "Only for languages set ahead").
//
// Settings > Extra audio languages lists languages a profile wants to be able to switch to. When a film or episode on the NAS has no audio
// track in one of them, a second copy of the same title that carries it is fetched in the background — straight into AltMount's "Default"
// category, which no arr imports from, so the library file is never replaced — and its audio is lined up with the library copy
// (server/src/playback/audiosync.ts). Only a copy that lines up (5 of 8 probes within 40 ms) is kept as a "companion"; the player then
// offers that language next to the file's own (server/src/playback/audiohls.ts reads its audio, shifted by the measured offset).
//
// Measured 10 Dec: Frankenweenie, a Blu-ray MULTi copy vs the library's Disney+ copy: French +0.925 s, k 1, within 5 ms at 10 / 45 / 80 min.
// A broken upload is rejected by AltMount within seconds; the next candidate is tried (at most MAX_TRIES per title and language).
//
// Paths (NAS probe 10 Dec): a Default item's video is at <mount>/complete/<nzb name>/<video> for this container and for Jellyfin.
// Prowlarr results carry no languages: they come from the release name and are confirmed with ffprobe before syncing.
// COMPANIONS=off disables it. Needs PROWLARR_URL/KEY, ALTMOUNT_URL/KEY and COMPANION_MOUNT (the streaming mount's root).
import { spawn } from 'node:child_process';
import { mountFs } from '../playback/mountio';
import { join } from 'node:path';
import { lang3 } from '../../../shared/lang-codes';
import { langName } from '../../../shared/lang-names';
import { BASE_LANGS, variantLabel } from '../../../shared/langvariant';
import { audioLanguages } from './release-rank';
import { fetchText } from '../usenet/nzb-source';
import { findSync, type SyncResult } from '../playback/audiosync';

const { readdir, stat } = mountFs('background');

/**
 * Per request: at most GRAB_MAX copies are looked inside (one indexer grab each, seconds, no line-up: live 14 Dec, The Penguin 1x1 Latino
 * had 6 copies, all taken down or empty) and the SHORTLIST good ones are lined up smallest first (a line-up uses a try).
 */
export const GRAB_MAX = 8;
export const SHORTLIST = 2;

/** companion audio tracks are numbered from here (Jellyfin's own stream indexes are small; translated subtitles use 900000) */
export const COMPANION_BASE = 800_000;

/** a companion's menu name: just the language, as the file's own tracks read ('French', 'Spanish (Latin America)') */
export function companionLabel(lang: string): string {
  return variantLabel(lang) ?? BASE_LANGS.find(([c]) => c === lang.split('-')[0])?.[1] ?? langName(lang.split('-')[0]!);
}

export interface CompanionRecord {
  itemId: string;
  lang: string;
  status: 'ready' | 'failed' | 'working';
  /** the companion video file as this server and Jellyfin read it */
  path?: string;
  /** its audio stream in that language ('a:0') */
  stream?: string;
  /** tB = k * tA + c */
  k?: number;
  c?: number;
  release?: string;
  /** releases already tried for this title and language (not tried again) */
  tried?: string[];
  why?: string;
  tries: number;
  at: number;
}

export interface CompanionTarget {
  itemId: string;
  /** a film: "Frankenweenie 2012"; an episode: "Severance S01E01" */
  query: string;
  kind: 'movie' | 'tv';
  /** the library file and the audio track the companion is lined up against */
  file: string;
  stream: string;
  durationSec: number;
  /** languages the file already has */
  has: string[];
  /** release year (an episode: the year it aired); a copy named with another year is another title */
  year?: number;
}

export interface CompanionConfig {
  enabled: boolean;
  prowlarr?: { url: string; apiKey: string };
  altmount?: { url: string; apiKey: string };
  mount: string;
  maxTries: number;
  /** fetches a day (indexer API budget) */
  perDay: number;
}

export function companionConfigFromEnv(env: NodeJS.ProcessEnv = process.env): CompanionConfig {
  const u = (k: string) => (env[k] ?? '').trim().replace(/\/+$/, '');
  const prowlarr = u('PROWLARR_URL') && u('PROWLARR_API_KEY') ? { url: u('PROWLARR_URL'), apiKey: (env.PROWLARR_API_KEY ?? '').trim() } : undefined;
  const altmount = u('ALTMOUNT_URL') && u('ALTMOUNT_API_KEY') ? { url: u('ALTMOUNT_URL'), apiKey: (env.ALTMOUNT_API_KEY ?? '').trim() } : undefined;
  const mount = u('COMPANION_MOUNT') || '/mnt/apps/appdata/evsiu-ondemand/mount';
  const off = /^(off|0|false|no)$/i.test((env.COMPANIONS ?? '').trim());
  return { enabled: !off && !!prowlarr && !!altmount, prowlarr, altmount, mount, maxTries: Number(env.COMPANION_TRIES ?? 3) || 3, perDay: Number(env.COMPANION_PER_DAY ?? 40) || 40 };
}

/** languages a release NAME says it carries (only what the name says; ffprobe confirms) */
export function releaseLanguages(title: string): { langs: string[]; multi: boolean; dual?: boolean } {
  const t = ` ${title.replace(/[._\-[\]()]+/g, ' ')} `.toUpperCase();
  const has = (re: RegExp) => re.test(t);
  const langs = new Set<string>();
  if (has(/ (TRUE)?FRENCH | VFF | VFQ | VFI | VF2? /)) langs.add('fr');
  if (has(/ GERMAN /)) langs.add('de');
  if (has(/ SPANISH | ESP | CASTELLANO | LATINO /)) langs.add('es');
  if (has(/ ITALIAN | ITA /)) langs.add('it');
  if (has(/ JAPANESE | JPN /)) langs.add('ja');
  if (has(/ KOREAN | KOR /)) langs.add('ko');
  if (has(/ PORTUGUESE | PT BR | DUBLADO | NACIONAL /)) langs.add('pt');
  if (has(/ CHINESE | MANDARIN | CANTONESE | CHS | CHT /)) langs.add('zh');
  if (has(/ RUSSIAN | RUS /)) langs.add('ru');
  if (has(/ HINDI /)) langs.add('hi');
  // every other language a name can say (release-rank's word list: all ISO 639-1 languages by name, after the year / SxxEyy marker)
  for (const c of audioLanguages(title).named) langs.add(c);
  return { langs: [...langs], multi: has(/ MULTI | MULTI\d* | DUAL /), ...(has(/ MULTI | MULTI\d* /) ? {} : has(/ DUAL /) ? { dual: true } : {}) };
}

/** recorded in a cinema or a pre-release screener (live 14 Dec: Wildwood's only French copy was a "multi cam"): never full-quality sound */
const theatreCopy = (t: string) => /\b(HD)?CAM(RIP)?\b|\b(HD)?TS\b|TELESYNC|\bTC\b|TELECINE|\b(DVD)?SCR(EENER)?\b|\bPDVD\b|\bHQCAM\b/i.test(t.replace(/[._-]/g, ' '));

/** a name that carries another year is another title (live 14 Dec: The Twilight Zone 1959 S01E01 found the 2019 series) */
function otherYear(t: string, year: number | undefined): boolean {
  if (!year) return false;
  const ys = [...t.replace(/[._()[\]-]/g, ' ').matchAll(/(?:^| )((?:19|20)\d\d)(?= |$)/g)].map((m) => Number(m[1]));
  return ys.length > 0 && !ys.some((y) => Math.abs(y - year) <= 1);
}

/** hardcoded subtitles: never a companion (the picture isn't used, but such releases are often re-cut fansubs) */
const hardsub = (t: string) => /\b(HC|HARDSUBS?|[A-Z]{2,3}SUBS?)\b/i.test(t.replace(/[._-]/g, ' ')) && !/\bMULTI ?SUBS?\b/i.test(t.replace(/[._-]/g, ' '));

export interface Candidate {
  title: string;
  size: number;
  downloadUrl: string;
  guid?: string;
}

/** audio quality a release NAME claims (same scale as audioClass; 2 when it says nothing: most WEB-DL/BluRay names carry DD5.1 or better) */
export function nameAudioClass(title: string): number {
  const t = title.replace(/[._]/g, ' ').toUpperCase();
  if (/TRUEHD|ATMOS|DTS ?-?HD|DTS ?-?MA|FLAC|LPCM|PCM/.test(t)) return 3;
  if (/DDP|DD\+|EAC3|E-AC-3|\bDD ?[2-7]|\bAC3|\bDTS/.test(t)) return 2;
  if (/\bAAC|\bOPUS|\bMP3/.test(t)) return 1;
  return 2;
}

/** candidates for `lang`, most likely first: the name says the language (not just MULTi), then the audio the name claims (at least DD5.1), then smaller first (its audio is all we use) */
export function rankCandidates(results: Candidate[], lang: string, year?: number): Candidate[] {
  const base = lang.split('-')[0]!;
  return results
    .filter((r) => r.downloadUrl && r.size > 200e6 && !hardsub(r.title) && !theatreCopy(r.title) && !otherYear(r.title, year))
    .map((r) => ({ r, l: releaseLanguages(r.title) }))
    .filter((x) => x.l.langs.includes(base) || x.l.multi)
    // the name says the language > MULTi (scene: the local language + the original) > DUAL (two tracks, often another market's dub:
    // live 14 Dec, Tokyo Godfathers "DUAL" for French was Portuguese + Japanese)
    .sort((a, b) => Number(b.l.langs.includes(base)) - Number(a.l.langs.includes(base)) || Number(!!a.l.dual) - Number(!!b.l.dual) || Math.min(nameAudioClass(b.r.title), 2) - Math.min(nameAudioClass(a.r.title), 2) || a.r.size - b.r.size)
    .map((x) => x.r);
}

/** the profiles' extra audio languages (Settings JSON `extraAudioLang`, or a list in `extraAudioLangs`), deduplicated */
export function wantedLanguages(settingsJson: string[]): string[] {
  const out = new Set<string>();
  for (const j of settingsJson) {
    try {
      const o = JSON.parse(j) as { extraAudioLangs?: unknown; extraAudioLang?: unknown };
      const v = [...(Array.isArray(o.extraAudioLangs) ? o.extraAudioLangs : []), o.extraAudioLang];
      for (const x of v) if (typeof x === 'string' && /^[a-z]{2}(-[a-z0-9]{2,4})?$/i.test(x)) out.add(x.toLowerCase());
    } catch {
      /* a broken settings row */
    }
  }
  return [...out];
}

/** the search or the storage did not answer: says nothing about any copy, so nothing is marked as tried */
class NotAnswering extends Error {}
export const SEARCH_DOWN = 'the search is not answering';
export const STORAGE_DOWN = 'the storage is not answering';

export interface CompanionDeps {
  fetchImpl: typeof fetch;
  kvAll: () => { key: string; value: string }[];
  kvPut: (key: string, value: string) => void;
  probeAudio?: (file: string) => Promise<AudioStreamInfo[]>;
  sync?: (a: { file: string; stream: string; durationSec: number }, b: { file: string; stream: string }) => Promise<SyncResult>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  log?: (msg: string, d?: Record<string, unknown>) => void;
  /** the arr's TRaSH "LQ" group check (release-rank.ts): those copies are never fetched (Edison, 12 Dec); set by app.ts once it exists */
  lowQuality?: (kind: 'movie' | 'tv', title: string) => Promise<boolean | undefined>;
}

export class Companions {
  private recs = new Map<string, CompanionRecord>();
  private busy = false;
  private queue: { t: CompanionTarget; lang: string; first?: boolean }[] = [];
  private today: { day: string; n: number } = { day: '', n: 0 };
  constructor(
    readonly cfg: CompanionConfig,
    private d: CompanionDeps,
  ) {
    for (const r of d.kvAll()) {
      try {
        const v = JSON.parse(r.value) as CompanionRecord;
        // a run cut short by a restart is tried again
        this.recs.set(r.key, v.status === 'working' ? { ...v, status: 'failed', why: 'interrupted' } : v);
      } catch {
        /* skip */
      }
    }
  }

  setLowQuality(fn: CompanionDeps['lowQuality']): void {
    this.d.lowQuality = fn;
  }

  /** ready companions of an item */
  of(itemId: string): CompanionRecord[] {
    return [...this.recs.values()].filter((r) => r.itemId === itemId && r.status === 'ready');
  }

  /**
   * queue the missing languages of a title (no-op when off, already done, or out of tries). `first`: someone asked for it from the title's
   * "..." menu, so it goes ahead of the background sweep (and moves up if the sweep had already queued it).
   */
  want(t: CompanionTarget, langs: string[], first = false): void {
    if (!this.cfg.enabled) return;
    for (const lang of langs) {
      if (t.has.some((h) => lang3(h) === lang3(lang))) continue;
      const r = this.recs.get(`${t.itemId}|${lang}`);
      if (r && (r.status !== 'failed' || r.tries >= this.cfg.maxTries)) continue;
      const i = this.queue.findIndex((q) => q.t.itemId === t.itemId && q.lang === lang);
      if (i >= 0 && !first) continue;
      const job = i >= 0 ? this.queue.splice(i, 1)[0]! : { t, lang };
      if (first) this.queue.splice(this.queue.filter((q) => q.first).length, 0, { ...job, first: true });
      else this.queue.push(job);
    }
    void this.pump();
  }

  /** where a title's language stands: on its way (queued / working), ready, failed (why, and whether another try is left), or none */
  status(itemId: string, lang: string): { status: CompanionRecord['status'] | 'queued' | 'none'; why?: string; canRetry?: boolean; down?: boolean } {
    const r = this.recs.get(`${itemId}|${lang}`);
    if (r?.status === 'working' || r?.status === 'ready') return { status: r.status };
    if (this.queue.some((q) => q.t.itemId === itemId && q.lang === lang)) return { status: 'queued' };
    if (r) return { status: 'failed', ...(r.why ? { why: r.why } : {}), canRetry: r.tries < this.cfg.maxTries, ...(r.why === SEARCH_DOWN || r.why === STORAGE_DOWN || r.why === 'interrupted' ? { down: true } : {}) };
    return { status: 'none' };
  }

  private save(r: CompanionRecord): void {
    this.recs.set(`${r.itemId}|${r.lang}`, r);
    this.d.kvPut(`${r.itemId}|${r.lang}`, JSON.stringify(r));
  }

  private async pump(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      for (let job = this.queue.shift(); job; job = this.queue.shift()) {
        const now = (this.d.now ?? Date.now)();
        const day = new Date(now).toISOString().slice(0, 10);
        if (this.today.day !== day) this.today = { day, n: 0 };
        if (this.today.n >= this.cfg.perDay) {
          this.queue.unshift(job);
          break;
        }
        await this.run(job.t, job.lang).catch((e: Error) => {
          this.d.log?.('companion failed', { item: job.t.itemId, lang: job.lang, why: e.message });
          // the request ends here: left as "working" it was "on its way" until the next restart, and could not be asked for again
          const r = this.recs.get(`${job.t.itemId}|${job.lang}`);
          if (r?.status === 'working') this.save({ ...r, status: 'failed', why: e.message });
        });
      }
    } finally {
      this.busy = false;
    }
  }

  /** search, add to AltMount, wait, confirm the language, line up: the first candidate that works is kept */
  async run(t: CompanionTarget, lang: string): Promise<CompanionRecord> {
    const prev = this.recs.get(`${t.itemId}|${lang}`);
    let tries = prev?.tries ?? 0;
    const rec = (x: Partial<CompanionRecord>): CompanionRecord => ({ itemId: t.itemId, lang, status: 'working', tries, ...(prev?.tried ? { tried: prev.tried } : {}), at: (this.d.now ?? Date.now)(), ...x });
    this.save(rec({}));
    const tried = new Set([...(prev?.tried ?? []), ...(prev?.release ? [prev.release] : [])]);
    let found = await this.search(t).catch(() => Promise.reject(new NotAnswering(SEARCH_DOWN)));
    // a language no name in the first page says (most results of a popular title are English or MULTi): ask again WITH the language's
    // name ("Spider-Man Into the Spider-Verse 2018 Hindi"), which reaches the dubbed uploads further down
    const base = lang.split('-')[0]!;
    if (!found.some((c) => releaseLanguages(c.title).langs.includes(base))) {
      const more = await this.search({ ...t, query: `${t.query} ${langName(base)}` }).catch(() => []);
      const seen = new Set(found.map((c) => c.title));
      found = [...found, ...more.filter((c) => !seen.has(c.title))];
    }
    let cands = rankCandidates(found, lang, t.year).filter((c) => !tried.has(c.title));
    if (this.d.lowQuality) {
      const lq = await Promise.all(cands.map((c) => this.d.lowQuality!(t.kind, c.title).catch(() => undefined)));
      cands = cands.filter((_, i) => lq[i] !== true);
    }
    let ref: AudioStreamInfo | null | undefined;
    let broken = 0;
    let grabs = 0;
    const last: string[] = [];
    const probe = this.d.probeAudio ?? ffprobeAudio;
    const miss = (c: Candidate, why: string) => {
      this.d.log?.('companion candidate failed', { item: t.itemId, lang, release: c.title, why });
      this.save(rec({ status: 'failed', release: c.title, why, tried: [...tried].slice(-40) }));
      last.push(why);
    };
    // 1) shortlist: grab and look inside (seconds each: AltMount checks the upload, the header says the tracks), keeping copies that carry
    // the language at full quality. Taken-down / empty uploads, missing languages and weaker audio cost one indexer grab and no line-up.
    const short: { c: Candidate; file: string; track: AudioStreamInfo; via?: string }[] = [];
    for (const c of cands) {
      if (short.length >= SHORTLIST || grabs >= GRAB_MAX) break;
      grabs++;
      this.today.n++;
      tried.add(c.title);
      const name = `evsiu-companion-${t.itemId.slice(0, 12)}-${lang}-${tried.size}`;
      try {
        const nzb = await fetchText({ fetchImpl: this.d.fetchImpl, prowlarr: this.cfg.prowlarr }, c.downloadUrl, 60_000);
        // an indexer error page or an empty NZB is not worth an AltMount import (and says why: a limit, a takedown)
        if (!/<segment\b[^>]*\bbytes="[1-9]/i.test(nzb)) throw new Error(`nzb: not a usable NZB (${nzb.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || nzb.trim().slice(0, 120) || 'empty'})`);
        await this.addNzb(nzb, name);
        const file = await this.waitFile(name);
        const tracks = await probe(file);
        // never a commentary or an audio-description track (live 14 Dec, Hard Boiled remux: four English commentaries next to the mono dub)
        const inLang = tracks.filter((x) => lang3(x.lang) === lang3(lang) && !/comment|descri|\bAD\b|narrat|isolated|score/i.test(x.title ?? ''));
        if (!inLang.length) throw new Error('no audio track in that language');
        ref ??= (await probe(t.file)).find((x) => x.stream === t.stream) ?? null;
        // the FIRST good-enough track in that language, in the file's own order: releases put the main dub first and extras (unlabelled
        // commentaries) after it, and a commentary lines up too (it carries the film underneath: live 14 Dec, Hard Boiled 29/30 within 27 ms)
        const track = inLang.find((x) => !ref || goodEnough(x, ref));
        if (!track) throw new Error(`audio below the library's (${inLang.map((x) => `${x.codec ?? '?'} ${x.channels ?? '?'}ch`).join(', ')} vs ${ref?.codec ?? '?'} ${ref?.channels ?? '?'}ch)`);
        // line up on the SAME language when the copy carries it (MULTi / DUAL copies nearly always keep the original): same mix, same
        // words, a near-exact match; the wanted track sits on the same timeline in the same file, so its line is the same. A dub against
        // another language only shares music and effects (live 14 Dec, Hard Boiled's English dub vs our Cantonese: 5/8 probes, 75 ms).
        const same = ref?.lang && ref.lang !== 'und' ? tracks.find((x) => x !== track && lang3(x.lang) === lang3(ref!.lang) && !/comment|descri|\bAD\b|narrat|isolated|score/i.test(x.title ?? '')) : undefined;
        short.push({ c, file, track, via: same?.stream });
      } catch (e) {
        if (e instanceof NotAnswering) {
          tried.delete(c.title);
          this.save(rec({ tried: [...tried].slice(-40) }));
          throw e;
        }
        if (!/not ready/.test((e as Error).message)) broken++;
        miss(c, (e as Error).message);
      }
    }
    // 2) line up the SMALLEST good copy first: its audio is all that's used, and playing the language streams that copy (live 14 Dec: Hard
    // Boiled's English took a 2160p remux when the name order alone decided)
    short.sort((x, y) => x.c.size - y.c.size);
    for (const { c, file, track, via } of short) {
      if (tries >= this.cfg.maxTries) break;
      tries++;
      try {
        const sync = this.d.sync ?? ((a, b) => findSync(a, b));
        const A = { file: t.file, stream: t.stream, durationSec: t.durationSec };
        let s = await sync(A, { file, stream: via ?? track.stream });
        if (!s.ok && via) s = await sync(A, { file, stream: track.stream });
        if (!s.ok) throw new Error(s.why ?? `does not line up (${s.agree}/8 agree, ${s.maxResidualMs ?? '-'} ms)`);
        const done = rec({ status: 'ready', path: file, stream: track.stream, k: s.k, c: s.c, release: c.title, tried: [...tried].slice(-40) });
        this.save(done);
        this.d.log?.('companion ready', { item: t.itemId, lang, release: c.title, size: c.size, codec: track.codec, channels: track.channels, via, k: s.k, c: s.c, ms: s.ms, verify: s.verify });
        return done;
      } catch (e) {
        miss(c, (e as Error).message);
      }
    }
    const failed = rec({
      status: 'failed',
      tried: [...tried].slice(-40),
      why: !cands.length ? (tried.size ? 'every copy in that language was already tried' : 'no release in that language') : broken && !short.length ? 'every copy found was taken down, broken, without that language or with weaker audio' : `no copy passed (${last.at(-1) ?? 'none tried'})`,
    });
    this.save(failed);
    return failed;
  }

  private foundCache = new Map<string, { at: number; langs: Promise<string[]> }>();
  /**
   * "Found for this title" in the title menu: the audio languages release NAMES of this title say they carry (one indexer search, cached a
   * day). Only what names say: a MULTi copy's languages show up once a copy is opened, so the menu keeps every other language reachable.
   */
  languagesFound(query: string, kind: 'movie' | 'tv', year?: number): Promise<string[]> {
    if (!this.cfg.prowlarr) return Promise.resolve([]);
    const now = (this.d.now ?? Date.now)();
    const key = `${kind}|${query.toLowerCase()}`;
    const hit = this.foundCache.get(key);
    if (hit && now - hit.at < 86_400_000) return hit.langs;
    const langs: Promise<string[]> = this.search({ itemId: '', query, kind, file: '', stream: '', durationSec: 0, has: [], ...(year ? { year } : {}) })
      .then((list) => {
        const out = new Map<string, number>();
        for (const c of list) {
          if (hardsub(c.title) || theatreCopy(c.title) || otherYear(c.title, year)) continue;
          for (const l of releaseLanguages(c.title).langs) out.set(l, (out.get(l) ?? 0) + 1);
        }
        // most copies first
        return [...out.entries()].sort((a, b) => b[1] - a[1]).map(([l]) => l);
      })
      .catch(() => {
        // a search that failed is asked again next time, not remembered as "none" for the day
        if (this.foundCache.get(key)?.langs === langs) this.foundCache.delete(key);
        return [] as string[];
      });
    this.foundCache.set(key, { at: now, langs });
    if (this.foundCache.size > 500) for (const k of [...this.foundCache.keys()].slice(0, 100)) this.foundCache.delete(k);
    return langs;
  }

  private async search(t: CompanionTarget): Promise<Candidate[]> {
    const p = this.cfg.prowlarr!;
    const qs = new URLSearchParams({ query: t.query, type: 'search', limit: '100' });
    qs.append('categories', t.kind === 'movie' ? '2000' : '5000');
    const r = await this.d.fetchImpl(`${p.url}/api/v1/search?${qs}`, { headers: { 'X-Api-Key': p.apiKey, accept: 'application/json' }, signal: AbortSignal.timeout(60_000) });
    if (!r.ok) throw new Error(`prowlarr ${r.status}`);
    const list = (await r.json()) as { title?: string; size?: number; downloadUrl?: string; guid?: string; protocol?: string }[];
    return list.filter((x) => x.protocol !== 'torrent' && x.title && x.downloadUrl).map((x) => ({ title: x.title!, size: x.size ?? 0, downloadUrl: x.downloadUrl!, guid: x.guid }));
  }

  private async addNzb(nzb: string, name: string): Promise<void> {
    const a = this.cfg.altmount!;
    const form = new FormData();
    form.append('name', new Blob([nzb], { type: 'application/x-nzb' }), `${name}.nzb`);
    const qs = new URLSearchParams({ mode: 'addfile', apikey: a.apiKey, cat: 'Default', nzbname: name, output: 'json' });
    const r = await this.d.fetchImpl(`${a.url}/sabnzbd/api?${qs}`, { method: 'POST', body: form, signal: AbortSignal.timeout(60_000) }).catch(() => null);
    if (!r || r.status === 502 || r.status === 503 || r.status === 504) throw new NotAnswering(STORAGE_DOWN);
    if (!r.ok) throw new Error(`altmount add ${r.status}`);
  }

  /** the video file once AltMount has it on the mount (history Completed), or an error (Failed / 10 min) */
  private async waitFile(name: string): Promise<string> {
    const a = this.cfg.altmount!;
    const sleep = this.d.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    let answered = false;
    for (let i = 0; i < 120; i++) {
      const r = await this.d.fetchImpl(`${a.url}/sabnzbd/api?${new URLSearchParams({ mode: 'history', apikey: a.apiKey, output: 'json', limit: '50' })}`, { signal: AbortSignal.timeout(15_000) }).catch(() => null);
      if (r?.ok) answered = true;
      const slots = r?.ok ? (((await r.json()) as { history?: { slots?: { name?: string; nzb_name?: string; status?: string; fail_message?: string }[] } }).history?.slots ?? []) : [];
      const s = slots.find((x) => x.name === name || (x.nzb_name ?? '').replace(/\.nzb$/i, '') === name);
      if (s?.status === 'Failed') throw new Error(`altmount: ${s.fail_message || 'failed'}`);
      if (s?.status === 'Completed') {
        const dir = join(this.cfg.mount, 'complete', name);
        const f = await biggestVideo(dir);
        if (f) return f;
      }
      await sleep(5000);
    }
    if (!answered) throw new NotAnswering(STORAGE_DOWN);
    throw new Error('altmount: not ready after 10 min');
  }
}

export async function biggestVideo(dir: string): Promise<string | null> {
  const names = await readdir(dir).catch(() => [] as string[]);
  let best: { f: string; size: number } | null = null;
  for (const n of names) {
    if (!/\.(mkv|mp4|m4v|avi|ts|m2ts)$/i.test(n) || /sample/i.test(n)) continue;
    const st = await stat(join(dir, n)).catch(() => null);
    if (st && (!best || st.size > best.size)) best = { f: join(dir, n), size: st.size };
  }
  return best?.f ?? null;
}

/** the audio streams of a file with their languages ('a:0' = the file's first audio stream), codec and channel count */
export type AudioStreamInfo = { stream: string; lang: string; codec?: string; channels?: number; title?: string };

/** reading a file's header takes seconds; one that never answers is given up (one job runs at a time: it held every later one) */
const PROBE_MS = 120_000;

/**
 * ffprobe when the image has it; else `ffmpeg -i` (the app image ships ffmpeg only: live check 14 Dec, `command -v ffprobe` empty, so the
 * companion's language check could never pass there).
 */
export function ffprobeAudio(file: string, bin = process.env.FFPROBE ?? 'ffprobe', ffmpegBin = process.env.FFMPEG ?? 'ffmpeg'): Promise<AudioStreamInfo[]> {
  return new Promise((res) => {
    const p = spawn(bin, ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=codec_name,channels:stream_tags=language,title', '-of', 'json', file], { stdio: ['ignore', 'pipe', 'ignore'], timeout: PROBE_MS, killSignal: 'SIGKILL' });
    let o = '';
    let failed = false;
    p.stdout.on('data', (c: Buffer) => (o += c.toString()));
    p.on('error', () => {
      failed = true;
      void ffmpegAudio(file, ffmpegBin).then(res);
    });
    p.on('close', () => {
      if (failed) return;
      try {
        const j = JSON.parse(o) as { streams?: { codec_name?: string; channels?: number; tags?: { language?: string; title?: string } }[] };
        res((j.streams ?? []).map((x, i) => ({ stream: `a:${i}`, lang: x.tags?.language ?? 'und', codec: x.codec_name, channels: x.channels, title: x.tags?.title })));
      } catch {
        res([]);
      }
    });
  });
}

/** the same from `ffmpeg -hide_banner -i <file>` (its stream list on stderr) */
export function ffmpegAudio(file: string, bin = 'ffmpeg'): Promise<AudioStreamInfo[]> {
  return new Promise((res) => {
    const p = spawn(bin, ['-hide_banner', '-nostdin', '-i', file], { stdio: ['ignore', 'ignore', 'pipe'], timeout: PROBE_MS, killSignal: 'SIGKILL' });
    let e = '';
    p.stderr.on('data', (c: Buffer) => (e += c.toString()));
    p.on('error', () => res([]));
    p.on('close', () => res(parseFfmpegAudio(e)));
  });
}

/** "Stream #0:1(spa): Audio: eac3, 48000 Hz, 5.1(side), fltp, 640 kb/s (default)" → { lang 'spa', codec 'eac3', channels 6 } */
export function parseFfmpegAudio(stderr: string): AudioStreamInfo[] {
  const out: AudioStreamInfo[] = [];
  for (const m of stderr.matchAll(/Stream #\d+:\d+(?:\[[^\]]*\])?(?:\(([a-z]{2,3})\))?[^:]*: Audio: ([a-z0-9_]+)[^,\n]*(?:, \d+ Hz)?(?:, ([^,\n]+))?/gi)) {
    const layout = (m[3] ?? '').trim();
    const ch = /^(\d+)\.(\d)/.exec(layout);
    const channels = ch ? Number(ch[1]) + Number(ch[2]) : /^stereo/.test(layout) ? 2 : /^mono/.test(layout) ? 1 : /^(\d+) channels/.test(layout) ? Number(/^(\d+)/.exec(layout)![1]) : undefined;
    out.push({ stream: `a:${out.length}`, lang: (m[1] ?? 'und').toLowerCase(), codec: m[2]!.toLowerCase(), ...(channels ? { channels } : {}) });
  }
  return out;
}

/**
 * How good an audio track is, for "no quality loss": lossless (TrueHD, DTS-HD MA, FLAC, PCM) 3, high-rate surround lossy (E-AC-3, DTS,
 * AC-3) 2, AAC / Opus / other lossy 1; then channels. A companion is kept only when its track is at least as good as the one it stands
 * in for: the same class or better, and as many channels (up to 5.1: a 7.1 library track accepts a 5.1 dub, which is how dubs ship).
 */
export function audioClass(codec: string | undefined): number {
  const c = (codec ?? '').toLowerCase();
  if (/truehd|mlp|flac|pcm|alac|dts.?hd|dtshd/.test(c)) return 3;
  if (/eac3|e-ac-3|ac3|ac-3|^dts/.test(c)) return 2;
  return c ? 1 : 0;
}
export function goodEnough(track: { codec?: string; channels?: number }, ref: { codec?: string; channels?: number }): boolean {
  if (!ref.codec && !ref.channels) return true; // nothing known to compare against
  // lossless is the dub exactly as it was mixed, whatever its channels (an 80s/90s dub often exists only in mono)
  if (audioClass(track.codec) === 3) return true;
  const need = Math.min(ref.channels ?? 2, 6);
  if ((track.channels ?? 0) < need) return false;
  return audioClass(track.codec) >= Math.min(audioClass(ref.codec), 2);
}
