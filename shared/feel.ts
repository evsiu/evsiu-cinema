// How fast the app really feels, measured by the app itself on every device in normal use (24 Dec 2026, Edison: "every device, every
// browser, it needs to work everywhere, cellular, home network, every title"). Nobody has to run a test: each play, skip, page and
// button press is timed where it happens (web/src/app/feel.ts; the TV player's own report), and the server keeps the numbers for
// KEEP_DAYS by device, connection and kind of file (server/src/feel.ts). No titles, no names, no ids: a page is "/title/movie/:id".

/** what the file is and what was made of it for this device */
export interface FeelFile {
  live?: boolean;
  protocol?: string;
  /** direct, remux, audio-transcode or transcode */
  decision?: string;
  quality?: string;
  codec?: string;
  width?: number;
  range?: string;
  mbps?: number;
  audio?: string;
  audioOut?: string;
  burned?: boolean;
  /** the file is on the server's own disks */
  local?: boolean;
}

/** start: Play pressed to a moving picture; skip: a jump inside the film; switch: another sound, quality or burned-in subtitles; page; press: any other button */
export const FEEL_KINDS = ['start', 'skip', 'switch', 'page', 'press'] as const;
export type FeelKind = (typeof FEEL_KINDS)[number];

export interface FeelRow {
  k: FeelKind;
  /** page or button, ids taken out */
  what: string;
  /** press to result; null = it never came (see `end`) */
  ms: number | null;
  /** why there is no result: the person left first, or nothing came in time */
  end?: 'left' | 'timeout';
  /** how long it had taken when it ended without a result */
  gaveUpMs?: number;
  /** skip: was the spot in the player's buffer already? */
  loaded?: boolean;
  /** skip: how many presses it took together (three times 10 s) */
  presses?: number;
  /** skip: which way and how far, seconds */
  by?: number;
  /** start: the server's answer to the play request; press: the slowest request the press caused */
  askMs?: number;
  /** skip, start: the first piece of film asked for after it: time to its first byte, where the browser tells */
  pieceMs?: number;
  /** the TV player: when the sound stream ran again */
  soundMs?: number;
  /** page: when the pictures on the first screen were in */
  artMs?: number;
  /** press: when everything it changed was changed (a deleted row gone) */
  doneMs?: number;
  file?: FeelFile;
}

export interface FeelEnv {
  /** 'tv' | 'phone' | 'tablet' | 'desktop' */
  form: string;
  /** installed to the home screen */
  installed?: boolean;
  /** what the browser says of the connection (Chromium only: 'wifi', 'cellular', '4g' ...) */
  link?: string;
  mbps?: number;
  build?: string;
}

const PLACES = new Set(['movie', 'show', 'tv', 'league', 'event', 'game', 'team', 'player', 'olympics', 'cricket', 'f1', 'picture', 'setup', 'new', 'edit', 'manage', 'join']);
/** a path without anything that names a title, a person or a link: "/title/movie/:id" */
export function placeOf(path: string): string {
  const segs = path.split('?')[0]!.split('#')[0]!.split('/').filter(Boolean).slice(0, 4);
  return '/' + segs.map((s, i) => (i === 0 ? s.slice(0, 24).replace(/[^\w-]/g, '') : PLACES.has(s) ? s : ':id')).join('/');
}

/** a button's test id without the part that names an item: "download-delete-:id" */
export function buttonOf(id: string): string {
  const parts = id.split('-');
  const cut = parts.findIndex((p, i) => i > 0 && (/[\d:_.%]/.test(p) || p.length > 14));
  return (cut < 0 ? parts.slice(0, 5) : [...parts.slice(0, cut), ':id']).join('-').replace(/[^\w:-]/g, '').slice(0, 48);
}

/** the server path a press asked for: "/api/downloads/:id" */
export function askOf(url: string): string | null {
  const m = /\/api\/([\w-]+)/.exec(url);
  return m ? `/api/${m[1]}` : null;
}

const num = (v: unknown, max = 600_000): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(max, Math.round(v)) : undefined);
const word = (v: unknown, n = 40): string | undefined => (typeof v === 'string' && v ? v.replace(/[^\w .:+/()·-]/g, '').slice(0, n) : undefined);
const drop = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

/** what a device sent, cut down to the fields above (it is written to a file: nothing else gets in) */
export function cleanRow(raw: unknown): FeelRow | null {
  const r = (raw ?? {}) as Record<string, unknown>;
  if (!FEEL_KINDS.includes(r.k as FeelKind)) return null;
  const k = r.k as FeelKind;
  const what = k === 'page' || k === 'start' ? placeOf(String(r.what ?? '')) : buttonOf(String(r.what ?? ''));
  const ms = num(r.ms) ?? null;
  const end: FeelRow['end'] = r.end === 'left' || r.end === 'timeout' ? r.end : undefined;
  if (ms === null && !end) return null;
  const f = (r.file && typeof r.file === 'object' ? r.file : undefined) as Record<string, unknown> | undefined;
  return drop({
    k, what, ms, end,
    gaveUpMs: num(r.gaveUpMs),
    loaded: typeof r.loaded === 'boolean' ? r.loaded : undefined,
    presses: num(r.presses, 99),
    by: typeof r.by === 'number' && Number.isFinite(r.by) ? Math.round(r.by) : undefined,
    askMs: num(r.askMs), pieceMs: num(r.pieceMs), soundMs: num(r.soundMs), artMs: num(r.artMs), doneMs: num(r.doneMs),
    file: f && drop({
      live: f.live === true || undefined, protocol: word(f.protocol, 8), decision: word(f.decision, 16), quality: word(f.quality), codec: word(f.codec, 12), width: num(f.width, 9999),
      range: word(f.range, 24), mbps: typeof f.mbps === 'number' ? Math.round(Math.min(999, Math.max(0, f.mbps)) * 10) / 10 : undefined, audio: word(f.audio, 12), audioOut: word(f.audioOut, 24),
      burned: f.burned === true || undefined, local: typeof f.local === 'boolean' ? f.local : undefined,
    }),
  });
}

export function cleanEnv(raw: unknown): FeelEnv {
  const e = (raw ?? {}) as Record<string, unknown>;
  return drop({
    form: ['tv', 'phone', 'tablet', 'desktop'].includes(String(e.form)) ? String(e.form) : 'other',
    installed: e.installed === true || undefined,
    link: word(e.link, 16),
    mbps: num(e.mbps, 10_000),
    build: word(e.build, 40),
  });
}

/** "iPhone Safari", "Fire TV app", "Windows Edge": the device family a user agent names, never the exact machine */
export function deviceOf(ua: string, form?: string): string {
  const tv = /evsiuCinemaTV/.test(ua);
  const os = /iPhone|iPod/.test(ua) ? 'iPhone'
    : /iPad/.test(ua) || (/Macintosh/.test(ua) && (form === 'tablet' || form === 'phone')) ? 'iPad'
    : /Tizen/i.test(ua) ? 'Samsung TV'
    : /Web0S|webOS/i.test(ua) ? 'LG TV'
    : /\bAFT\w*/.test(ua) ? 'Fire TV'
    : /ZIDOO|Zidoo|Z9X/i.test(ua) ? 'Zidoo'
    : /Android/.test(ua) ? (tv || form === 'tv' ? 'Android TV' : form === 'tablet' ? 'Android tablet' : 'Android phone')
    : /Windows/.test(ua) ? 'Windows'
    : /Macintosh/.test(ua) ? 'Mac'
    : /CrOS/.test(ua) ? 'ChromeOS'
    : /Linux|X11/.test(ua) ? 'Linux' : 'other';
  if (tv) return `${os} app`;
  if (os === 'Samsung TV' || os === 'LG TV') return os;
  const br = /Edg(e|A|iOS)?\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : 'app';
  return `${os} ${br}`;
}

/** the kind of file in a few words: "4K hevc DOVI, eac3, transcode" */
export function fileKind(f: FeelFile | undefined): string {
  if (!f) return '';
  if (f.live) return 'live channel';
  const size = !f.width ? '' : f.width >= 7000 ? '8K' : f.width >= 3000 ? '4K' : f.width >= 1800 ? '1080p' : f.width >= 1200 ? '720p' : 'SD';
  const range = f.range && !/^SDR$/i.test(f.range) ? (/^DOVI/i.test(f.range) ? 'Dolby Vision' : f.range) : '';
  return [[size, f.codec, range].filter(Boolean).join(' '), f.audio, f.decision, f.burned ? 'burned-in subtitles' : ''].filter(Boolean).join(', ');
}

export interface FeelRecord extends FeelRow {
  at: number;
  device: string;
  /** 'home' | 'tailscale' | 'away' | 'tunnel' */
  net: string;
  env: FeelEnv;
}

export interface FeelLine {
  k: FeelKind;
  what: string;
  device: string;
  net: string;
  file: string;
  n: number;
  /** middle, slowest tenth and worst of the ones that got there */
  p50: number | null;
  p90: number | null;
  max: number | null;
  /** how many never got there */
  failed: number;
}

const at = (xs: number[], p: number): number | null => (xs.length ? xs[Math.min(xs.length - 1, Math.max(0, Math.ceil(p * xs.length) - 1))]! : null);

/** one line per kind, place, device, connection and kind of file, slowest first */
export function summarise(rows: FeelRecord[]): FeelLine[] {
  const by = new Map<string, FeelRecord[]>();
  for (const r of rows) {
    const what = r.k === 'skip' ? (r.loaded === undefined ? 'skip' : r.loaded ? 'to a loaded spot' : 'to a spot not loaded') : r.k === 'start' ? 'play' : r.what;
    const key = JSON.stringify([r.k, what, r.device, r.net, fileKind(r.file)]);
    const l = by.get(key);
    if (l) l.push(r);
    else by.set(key, [r]);
  }
  return [...by.entries()].map(([key, l]) => {
    const [k, what, device, net, file] = JSON.parse(key) as [FeelKind, string, string, string, string];
    // a press counts as done when all it changed was changed
    const got = l.map((r) => (r.k === 'press' ? (r.doneMs ?? r.ms) : r.ms)).filter((x): x is number => x !== null).sort((a, b) => a - b);
    return { k, what, device, net, file, n: l.length, p50: at(got, 0.5), p90: at(got, 0.9), max: at(got, 1), failed: l.filter((r) => r.ms === null).length };
  }).sort((a, b) => (b.p90 ?? Infinity) - (a.p90 ?? Infinity));
}

/** the TV player's own lines ("to 1234 s: picture 310, sound 520 + 750", SkipTimes.kt) and first frame, as rows */
export function fromPlayReport(rep: Record<string, unknown>): FeelRow[] {
  const video = String(rep.video ?? '');
  const size = /(\d{3,4})x\d{3,4}/.exec(video);
  const codec = /video\/(\w+)/.exec(video)?.[1];
  const file: FeelFile = drop({
    live: rep.live === true || undefined, protocol: word(rep.protocol, 8), quality: word(rep.quality), width: size ? Number(size[1]) : undefined,
    codec: codec === 'avc' ? 'h264' : word(codec, 12), range: /PQ/.test(video) ? 'HDR' : /HLG/.test(video) ? 'HLG' : undefined, audio: word(/audio\/([\w-]+)/.exec(String(rep.audio ?? ''))?.[1], 12),
  });
  const out: FeelRow[] = [];
  const first = num(rep.firstFrameMs);
  if (first !== undefined) out.push({ k: 'start', what: '/play/:id', ms: first, file });
  // the first line is the start itself (the player opens at the saved spot)
  for (const l of Array.isArray(rep.skips) ? rep.skips.slice(0, 20) : []) {
    const m = /^to (\d+) s: picture (-?\d+), sound (-?\d+)(?: \+ (\d+))?$/.exec(String(l));
    if (!m) continue;
    const pic = Number(m[2]);
    const snd = Number(m[3]);
    out.push(drop({ k: 'skip' as const, what: 'skip', ms: pic >= 0 ? pic : null, end: pic >= 0 ? undefined : ('left' as const), soundMs: snd >= 0 ? snd + Number(m[4] ?? 0) : undefined, file }));
  }
  return out;
}
