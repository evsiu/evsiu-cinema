// The arr's own ranking for releases the arr has not ranked, and "more audio languages" when picture and sound are equal (9 Dec 2026).
//
// Two jobs, both pure re-ordering (nothing is dropped, nothing is grabbed here, the arr's decision engine still decides on every push):
//
// 1. rank(): hits found through Prowlarr (resolve-ahead before Play, the hedged search when the arr is slow) never saw the quality profile.
//    They were ordered by hedged-search.ts roughRank, which puts 1080p above 2160p and knows nothing of HDR, Atmos, x265 penalties or group
//    tiers: resolve-ahead verified, and Play then grabbed, a 1080p release while the profile ("Best available (4K first)") wanted 4K.
//    Here every title goes through the arr's GET /api/v3/parse (2-16 ms, the arr's own parser and custom-format engine, works for titles of
//    items the arr does not have) and is sorted exactly like the arr sorts: quality (profile order), then custom-format score.
//    Formats that depend on the item (language specs: "Language: Not Original" fires for every unmatched title) or on the size (parse has
//    none) are left out of that score; the arr applies them on push.
//
// 2. preferLanguages(): among releases of the SAME quality whose picture and sound are at least as good, the one with more audio languages
//    goes first, so switching language mid-play has more to switch to. Never at any quality cost:
//      - same quality id (same resolution and source), no negative custom format,
//      - every picture / sound format the leader has is matched or beaten (sum of HDR, DV, HDR10+, audio-codec scores >= the leader's),
//      - not smaller than 95 % of the leader (extra dubs add bytes; a smaller file can mean a lower video bitrate),
//      - a group tier / streaming-service / repack difference is waived only for untouched video (WEB-DL, Remux: the same stream whoever
//        posted it); an encode (Bluray x264/x265, WEBRip) must be within 100 points of the leader's whole score.
//    It only swaps the top of the list; the triage still checks health in that order and falls to the next one at no extra wait.
// RELEASE_RANK=off disables both (the order is then exactly as before).
import { arrCall } from '../arr/arrhttp';
import type { ArrEndpoint } from '../arr/arrstatus';
import { envNumber, envOff } from '../envparse';
import { pickQualityProfile } from './episodeget';

export interface RankConfig {
  mode: 'on' | 'off';
  /** parses running at once against one arr */
  concurrency: number;
  /** wall cap for parsing one list: titles not parsed by then keep their order after the parsed ones */
  deadlineMs: number;
  /** titles parsed per list (NZBgeek answers 100 per query) */
  maxParse: number;
  profileTtlMs: number;
  /** a promoted release may be this much smaller than the leader */
  minSizeRatio: number;
  /** how far below the leader's whole score an encode with more languages may be (group tier jitter: Tier 01 vs Tier 03 = 100) */
  encodeTolerance: number;
}

export function rankConfigFromEnv(env: NodeJS.ProcessEnv = process.env): RankConfig {
  const m = (env.RELEASE_RANK ?? 'on').toLowerCase();
  return {
    mode: envOff(m) ? 'off' : 'on',
    concurrency: Math.max(1, Math.min(32, Math.floor(envNumber(env.RANK_PARSE_CONCURRENCY, 12)))),
    deadlineMs: Math.max(100, envNumber(env.RANK_DEADLINE_MS, 1500)),
    maxParse: Math.max(1, Math.floor(envNumber(env.RANK_MAX_PARSE, 120))),
    profileTtlMs: envNumber(env.RANK_PROFILE_TTL_MIN, 10) * 60_000,
    minSizeRatio: Math.min(1, Math.max(0, envNumber(env.RANK_LANG_MIN_SIZE_RATIO, 0.95))),
    encodeTolerance: Math.max(0, envNumber(env.RANK_LANG_ENCODE_TOLERANCE, 100)),
  };
}

// ---------------------------------------------------------------- audio languages in a release name (pure)

/** language words a release name uses for its audio tracks; matched only AFTER the year / SxxEyy marker, so "The French Dispatch" is not French */
const LANGS: [string, RegExp][] = [
  ['en', /^(?:english|eng)$/],
  ['fr', /^(?:french|fre|fra|vff|vfq|vf2|vfi|truefrench|vf)$/],
  ['de', /^(?:german|ger|deu)$/],
  ['es', /^(?:spanish|spa|esp|castellano|latino)$/],
  ['it', /^(?:italian|ita)$/],
  ['pt', /^(?:portuguese|por|ptbr)$/],
  ['ja', /^(?:japanese|jpn|jap)$/],
  ['ko', /^(?:korean|kor)$/],
  ['zh', /^(?:chinese|chi|mandarin|cantonese|chs|cht)$/],
  ['ru', /^(?:russian|rus)$/],
  ['hi', /^(?:hindi|hin)$/],
  ['pl', /^(?:polish|pol|pldub)$/],
  ['nl', /^(?:dutch|nld)$/],
  ['sv', /^(?:swedish|swe)$/],
  ['no', /^(?:norwegian|nor)$/],
  ['da', /^(?:danish|dan)$/],
  ['fi', /^(?:finnish|fin)$/],
  ['tr', /^(?:turkish|tur)$/],
  ['ar', /^(?:arabic|ara)$/],
  ['hu', /^(?:hungarian|hun)$/],
  ['cs', /^(?:czech|cze|ces)$/],
  ['uk', /^(?:ukrainian|ukr)$/],
  ['th', /^(?:thai)$/],
  ['he', /^(?:hebrew|heb)$/],
  ['el', /^(?:greek|gre)$/],
  ['vi', /^(?:vietnamese|vie)$/],
];
const MARKER = /(?:^|[ ._\-[(])(?:(?:19|20)\d{2}|s\d{1,2}e\d{1,4}|s\d{1,2}|\d{1,2}x\d{2,3})(?=$|[ ._\-\])])/i;
const MULTI = /(?<![a-z0-9])(?:multi(?![ ._-]?subs?(?![a-z]))|multi[ ._-]?(?:audio|lang(?:uage)?s?))(?![a-z0-9])/i;
const DUAL = /(?<![a-z0-9])dual(?:[ ._-]?audio)?(?![a-z0-9])|(?<![a-z0-9])(?:german|ger)[ ._-]dl(?![a-z0-9])/i;

/**
 * How many audio languages a release name says it carries: the languages it names, and at least 2 for MULTi / Dual audio / "German.DL".
 * 1 when it says nothing (one language, the original). Subtitles ("MULTi-SUBS", "ENG-SUB") are not audio.
 */
export function audioLanguageCount(title: string | null | undefined): number {
  const t = (title ?? '').replace(/\.(?:mkv|mp4|nzb)$/i, '');
  const m = MARKER.exec(t);
  const tail = m ? t.slice(m.index + m[0].length) : t;
  const words = tail.toLowerCase().replace(/[-_ .](?:subs?|subbed|subtitles?)(?![a-z])/g, ' sub').split(/[^a-z0-9]+/);
  const named = new Set<string>();
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (!w || words[i + 1] === 'sub') continue;
    for (const [code, rx] of LANGS) if (rx.test(w)) named.add(code);
  }
  let n = named.size;
  if (MULTI.test(tail) || DUAL.test(tail)) n = Math.max(n, 2);
  return Math.max(1, n);
}

// ---------------------------------------------------------------- the profile

interface FormatInfo {
  score: number;
  name: string;
  /** depends on the item (language) or the size: left out of a parse-based score */
  itemDependent: boolean;
}

export interface RankProfile {
  id: number;
  name: string;
  /** quality id -> position in the profile (higher = better); qualities not allowed are absent */
  order: Map<number, number>;
  formats: Map<number, FormatInfo>;
  minFormatScore: number;
}

interface ProfileItem {
  quality?: { id: number; name?: string };
  name?: string;
  allowed?: boolean;
  items?: ProfileItem[];
}
interface ArrProfile { id: number; name?: string; items?: ProfileItem[]; formatItems?: { format: number; name?: string; score: number }[]; minFormatScore?: number }
interface ArrFormat { id: number; name?: string; specifications?: { implementation?: string }[] }

/** a quality profile + the arr's custom formats as a RankProfile (pure) */
export function toRankProfile(p: ArrProfile, formats: ArrFormat[]): RankProfile {
  const order = new Map<number, number>();
  // the API lists items worst first; a group shares one position
  (p.items ?? []).forEach((it, i) => {
    if (!it.allowed) return;
    if (it.quality) order.set(it.quality.id, i);
    for (const sub of it.items ?? []) if (sub.quality) order.set(sub.quality.id, i);
  });
  const byId = new Map(formats.map((f) => [f.id, f]));
  const out = new Map<number, FormatInfo>();
  for (const fi of p.formatItems ?? []) {
    const f = byId.get(fi.format);
    const impl = (f?.specifications ?? []).map((s) => s.implementation ?? '');
    out.set(fi.format, { score: fi.score, name: f?.name ?? fi.name ?? String(fi.format), itemDependent: impl.some((x) => /Language|Size/i.test(x)) });
  }
  return { id: p.id, name: p.name ?? String(p.id), order, formats: out, minFormatScore: p.minFormatScore ?? 0 };
}

// ---------------------------------------------------------------- one release, as the ranker sees it

export interface RankRow<T> {
  item: T;
  idx: number;
  /** undefined: not parsed (kept after the parsed ones, in their old order) */
  qualityId?: number;
  qualityName?: string;
  formatIds: number[];
  size?: number;
  langs: number;
}

const TIERISH = /\btier\b|\bscene\b/i;

/** quality position, whole score, picture+sound score, any negative format (pure) */
export function rowFacts(row: Pick<RankRow<unknown>, 'qualityId' | 'formatIds'>, p: RankProfile, o: { skipItemDependent?: boolean } = {}): { q: number; score: number; core: number; negative: boolean } {
  let score = 0;
  let core = 0;
  let negative = false;
  for (const id of row.formatIds) {
    const f = p.formats.get(id);
    if (!f || (o.skipItemDependent && f.itemDependent)) continue;
    score += f.score;
    if (f.score < 0) negative = true;
    if (f.score >= 250 && !TIERISH.test(f.name)) core += f.score;
  }
  return { q: row.qualityId === undefined ? -2 : p.order.get(row.qualityId) ?? -1, score, core, negative };
}

/** the arr's order: allowed quality, quality position, score; unparsed rows last; ties keep the old order (pure) */
export function arrOrder<T>(rows: RankRow<T>[], p: RankProfile): RankRow<T>[] {
  const f = new Map(rows.map((r) => [r, rowFacts(r, p, { skipItemDependent: true })]));
  return [...rows].sort((a, b) => {
    const fa = f.get(a)!;
    const fb = f.get(b)!;
    return fb.q - fa.q || fb.score - fa.score || a.idx - b.idx;
  });
}

/**
 * More audio languages first when picture and sound are equal or better (rules in the header). Looks at the first `window` rows; returns the
 * rows with the chosen one moved to the front, and which one moved (pure).
 */
export function preferMoreLanguages<T>(rows: RankRow<T>[], p: RankProfile, cfg: Pick<RankConfig, 'minSizeRatio' | 'encodeTolerance'>, o: { window?: number; skipItemDependent?: boolean } = {}): { rows: RankRow<T>[]; promoted?: RankRow<T>; over?: RankRow<T> } {
  const lead = rows[0];
  if (!lead || lead.qualityId === undefined) return { rows };
  const fl = rowFacts(lead, p, o);
  if (fl.q < 0) return { rows };
  let best: RankRow<T> | undefined;
  for (const b of rows.slice(1, o.window ?? 10)) {
    if (b.langs <= lead.langs || b.qualityId !== lead.qualityId) continue;
    if (best && b.langs <= best.langs) continue;
    const fb = rowFacts(b, p, o);
    if (fb.negative || fb.core < fl.core) continue;
    const untouched = /web[- ]?dl|remux/i.test(lead.qualityName ?? '');
    if (!untouched && fb.score < fl.score - cfg.encodeTolerance) continue;
    if (lead.size && b.size && b.size < lead.size * cfg.minSizeRatio) continue;
    best = b;
  }
  if (!best) return { rows };
  return { rows: [best, ...rows.filter((r) => r !== best)], promoted: best, over: lead };
}

// ---------------------------------------------------------------- the ranker

type Kind = 'radarr' | 'sonarr';
interface Parsed { qualityId?: number; qualityName?: string; formatIds: number[]; langs: string[] }

/** the fields of an arr release resource this reads (GET /api/v3/release) */
export interface ArrRankable {
  title?: string | null;
  size?: number;
  quality?: { quality?: { id?: number; name?: string } };
  customFormats?: { id: number; name?: string }[] | null;
  languages?: { id?: number; name?: string }[] | null;
}

export class ReleaseRanker {
  private profiles = new Map<string, { at: number; p: Promise<RankProfile | undefined> }>();
  private parsed = new Map<string, Parsed | null>();
  readonly counters = { ranked: 0, reordered: 0, parsed: 0, parseErrors: 0, promoted: 0, failOpen: 0 };
  private now: () => number;

  constructor(readonly cfg: RankConfig, private d: { fetchImpl?: typeof fetch; arrs: () => { radarr?: ArrEndpoint; sonarr?: ArrEndpoint }; now?: () => number; log?: (msg: string, detail?: Record<string, unknown>) => void }) {
    this.now = d.now ?? Date.now;
  }

  get enabled(): boolean {
    return this.cfg.mode === 'on';
  }

  private get f(): typeof fetch {
    return this.d.fetchImpl ?? fetch;
  }

  /** the profile new requests get (Seerr's default, the same one episodeget picks): "Best available (4K first)", anime: "(anime)" */
  profile(kind: Kind, anime = false): Promise<RankProfile | undefined> {
    const key = `${kind}:${anime ? 'anime' : 'std'}`;
    const have = this.profiles.get(key);
    if (have && this.now() - have.at < this.cfg.profileTtlMs) return have.p;
    const e = this.d.arrs()[kind];
    if (!e) return Promise.resolve(undefined);
    const p = (async () => {
      const [profiles, formats] = await Promise.all([arrCall<ArrProfile[]>(this.f, e, 'GET', '/api/v3/qualityprofile', {}, undefined, 8_000), arrCall<ArrFormat[]>(this.f, e, 'GET', '/api/v3/customformat', {}, undefined, 8_000)]);
      const chosen = pickQualityProfile(Array.isArray(profiles) ? profiles : [], anime);
      return chosen ? toRankProfile(chosen, Array.isArray(formats) ? formats : []) : undefined;
    })().catch((err) => {
      this.d.log?.('release-rank: profile unavailable', { kind, err: String(err).slice(0, 120) });
      this.profiles.delete(key);
      return undefined;
    });
    this.profiles.set(key, { at: this.now(), p });
    return p;
  }

  private async parse(e: ArrEndpoint, kind: Kind, title: string): Promise<Parsed | null> {
    const key = `${kind}|${title}`;
    if (this.parsed.has(key)) return this.parsed.get(key)!;
    let out: Parsed | null = null;
    try {
      const r = await arrCall<{ parsedMovieInfo?: { quality?: { quality?: { id?: number; name?: string } }; languages?: { name?: string }[] }; parsedEpisodeInfo?: { quality?: { quality?: { id?: number; name?: string } }; languages?: { name?: string }[] }; customFormats?: { id: number }[]; languages?: { name?: string }[] }>(this.f, e, 'GET', '/api/v3/parse', { title }, undefined, 5_000);
      const info = r?.parsedMovieInfo ?? r?.parsedEpisodeInfo;
      const q = info?.quality?.quality;
      out = { qualityId: q?.id, qualityName: q?.name, formatIds: (r?.customFormats ?? []).map((c) => c.id), langs: (r?.languages ?? info?.languages ?? []).map((l) => l.name ?? '').filter((n) => n && !/^(?:unknown|original|any)$/i.test(n)) };
      this.counters.parsed++;
    } catch {
      this.counters.parseErrors++;
      return null; // not cached: the arr may be back next time
    }
    this.parsed.set(key, out);
    if (this.parsed.size > 4000) this.parsed.delete(this.parsed.keys().next().value as string);
    return out;
  }

  /**
   * Prowlarr hits in the arr's order (quality, score), then more languages first where nothing is lost. Fails open: no arr, no profile,
   * a slow parse = the old order for whatever was not parsed in time.
   */
  async rank<T extends { title?: string | null; size?: number }>(kind: Kind, items: T[], o: { anime?: boolean } = {}): Promise<{ list: T[]; reordered: boolean; promoted?: string }> {
    if (!this.enabled || items.length < 2) return { list: items, reordered: false };
    const e = this.d.arrs()[kind];
    const t0 = this.now();
    const p = e ? await Promise.race([this.profile(kind, o.anime), new Promise<undefined>((r) => { const t = setTimeout(() => r(undefined), this.cfg.deadlineMs); t.unref?.(); })]) : undefined;
    if (!e || !p) { this.counters.failOpen++; return { list: items, reordered: false }; }
    this.counters.ranked++;
    const rows: RankRow<T>[] = items.map((item, idx) => ({ item, idx, formatIds: [], size: item.size, langs: audioLanguageCount(item.title) }));
    const todo = rows.slice(0, this.cfg.maxParse);
    let next = 0;
    const deadline = t0 + this.cfg.deadlineMs;
    const worker = async () => {
      while (next < todo.length && this.now() < deadline) {
        const r = todo[next++]!;
        const title = (r.item.title ?? '').trim();
        if (!title) continue;
        const left = deadline - this.now();
        const got = await Promise.race([this.parse(e, kind, title), new Promise<null>((res) => { const t = setTimeout(() => res(null), Math.max(1, left)); t.unref?.(); })]);
        if (!got) continue;
        r.qualityId = got.qualityId;
        r.qualityName = got.qualityName;
        r.formatIds = got.formatIds;
        r.langs = Math.max(r.langs, got.langs.length);
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.cfg.concurrency, todo.length) }, worker));
    let sorted = arrOrder(rows, p);
    const pref = preferMoreLanguages(sorted, p, this.cfg, { skipItemDependent: true });
    sorted = pref.rows;
    if (pref.promoted) this.counters.promoted++;
    const reordered = sorted.some((r, i) => r.idx !== i);
    if (reordered) this.counters.reordered++;
    return { list: sorted.map((r) => r.item), reordered, ...(pref.promoted ? { promoted: String(pref.promoted.item.title ?? '').slice(0, 140) } : {}) };
  }

  /**
   * The arr's own ranked list (interactive search): its order stands, except that a release with more audio languages and equal or better
   * picture and sound moves to the front. No parse needed: the arr's answer carries quality and formats.
   */
  async preferLanguages<T extends ArrRankable>(kind: Kind, items: T[], o: { anime?: boolean } = {}): Promise<{ list: T[]; promoted?: string }> {
    if (!this.enabled || items.length < 2) return { list: items };
    const p = await Promise.race([this.profile(kind, o.anime), new Promise<undefined>((r) => { const t = setTimeout(() => r(undefined), 300); t.unref?.(); })]);
    if (!p) return { list: items };
    const rows: RankRow<T>[] = items.map((item, idx) => ({
      item,
      idx,
      qualityId: item.quality?.quality?.id,
      qualityName: item.quality?.quality?.name,
      formatIds: (item.customFormats ?? []).map((c) => c.id),
      size: item.size,
      langs: Math.max(audioLanguageCount(item.title), (item.languages ?? []).filter((l) => l.name && !/^(?:unknown|original|any)$/i.test(l.name)).length),
    }));
    const pref = preferMoreLanguages(rows, p, this.cfg);
    if (!pref.promoted) return { list: items };
    this.counters.promoted++;
    return { list: pref.rows.map((r) => r.item), promoted: String(pref.promoted.item.title ?? '').slice(0, 140) };
  }

  summary(): Record<string, unknown> {
    return { mode: this.cfg.mode, counters: this.counters, cachedTitles: this.parsed.size };
  }
}
