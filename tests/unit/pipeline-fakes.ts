// Shared fakes for the pipeline-guard tests: a Sonarr that keeps its own state (blocklist, episodes, files, history) and a media runner
// that answers ffprobe / ffmpeg from a fake file system. Deterministic: time is a variable, nothing sleeps.
import type { MediaRunner, ProbeInfo } from '../../server/src/pipeline/verify';

export type FileKind = 'healthy' | 'degraded' | 'exe' | 'zero' | 'truncated' | 'stub' | 'slow';

export interface FakeFile {
  kind: FileKind;
  size: number;
  /** minutes */
  runtime: number;
}

export class FakeFs {
  files = new Map<string, FakeFile>();
  /** every decode / ffprobe the verifier asked for (cost accounting) */
  decodes: string[] = [];
  probes: string[] = [];
  runner: MediaRunner = {
    stat: async (p) => {
      const f = this.files.get(p);
      if (!f) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return { size: f.size, mtimeMs: 1 };
    },
    head: async (p) => {
      const f = this.files.get(p);
      if (!f) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      const b = Buffer.alloc(1024, 0x55);
      if (f.kind === 'exe') Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]).copy(b);
      else if (f.kind === 'zero') b.fill(0);
      else Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81]).copy(b);
      return b;
    },
    ffprobe: async (p) => {
      this.probes.push(p);
      const f = this.files.get(p);
      if (!f) return { ok: false, reason: 'ffprobe: No such file' };
      if (f.kind === 'slow') return { ok: false, reason: 'ffprobe timed out', timeout: true };
      const dur = f.kind === 'stub' ? 90 : f.kind === 'truncated' ? f.runtime * 60 : f.runtime * 60;
      const info: ProbeInfo = {
        formatName: 'matroska,webm', durationSec: dur,
        // a truncated copy: the container still declares the full stream bitrate, but the bytes are missing
        bitRate: f.kind === 'truncated' ? Math.round((f.size * 8 * 3) / dur) : Math.round((f.size * 8) / dur),
        video: { codec: 'hevc', width: 1920, height: 1080 }, videoStreams: 1, audioStreams: 1,
      };
      return { ok: true, info };
    },
    decode: async (p, start) => {
      this.decodes.push(`${p}@${start}`);
      const f = this.files.get(p);
      if (!f) return { ok: false, timeout: true, reason: 'gone' };
      if (f.kind === 'slow') return { ok: false, timeout: true, reason: 'decode timed out' };
      // the hole sits in the middle of a degraded file
      if (f.kind === 'degraded') {
        const mid = (f.runtime * 60) / 2;
        if (Math.abs(start - mid) < 30) return { ok: false, reason: '[matroska,webm] 0x00 at pos 36000000 invalid as first byte of an EBML number' };
      }
      return { ok: true };
    },
  };
}

export interface BlEntry { id: number; sourceTitle: string; indexer: string; message: string; date: string; seriesId?: number; episodeIds?: number[]; movieId?: number }
export interface Ep { id: number; seriesId: number; seasonNumber: number; episodeNumber: number; monitored: boolean; hasFile: boolean; runtime: number; episodeFileId?: number }
export interface HistRow { id: number; eventType: string; episodeId?: number; movieId?: number; sourceTitle?: string; date: string; downloadId?: string; data?: { message?: string; [k: string]: unknown } }

/** Sonarr + Radarr in one: only the endpoints the guards use */
export class FakeArr {
  calls: string[] = [];
  blocklist: BlEntry[] = [];
  episodes = new Map<number, Ep>();
  movies = new Map<number, { id: number; tmdbId: number; monitored: boolean; hasFile: boolean }>();
  files = new Map<number, { id: number; path: string; dateAdded: string; episodeIds: number[] }>();
  history: HistRow[] = [];
  /** /api/v3/release answers (interactive search) */
  releases: Record<string, unknown>[] = [];
  commands: { name: string; episodeIds?: number[]; movieIds?: number[] }[] = [];
  nextId = 1000;
  seriesId = 1;
  /** called for every search command (the sim grabs a release here) */
  onCommand?: (c: { name: string; episodeIds?: number[]; movieIds?: number[] }) => void;
  onFileDeleted?: (path: string) => void;
  now: () => number;
  failRoute?: RegExp;

  constructor(now: () => number) {
    this.now = now;
  }

  fetch = (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const m = init?.method ?? 'GET';
    const path = u.pathname;
    this.calls.push(`${m} ${path}${u.search}`);
    const j = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status });
    if (this.failRoute?.test(`${m} ${path}`)) return j({ error: 'boom' }, 500);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    let r: RegExpMatchArray | null;
    if (path === '/api/v3/blocklist' && m === 'GET') {
      const page = Number(u.searchParams.get('page') ?? 1);
      const size = Number(u.searchParams.get('pageSize') ?? 20);
      const rows = [...this.blocklist].sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
      return j({ page, pageSize: size, totalRecords: rows.length, records: rows.slice((page - 1) * size, page * size) });
    }
    if ((r = path.match(/^\/api\/v3\/blocklist\/(\d+)$/)) && m === 'DELETE') {
      this.blocklist = this.blocklist.filter((b) => b.id !== Number(r![1]));
      return j({});
    }
    if ((r = path.match(/^\/api\/v3\/episode\/(\d+)$/))) {
      const e = this.episodes.get(Number(r[1]));
      return e ? j(e) : j({}, 404);
    }
    if ((r = path.match(/^\/api\/v3\/movie\/(\d+)$/))) {
      const e = this.movies.get(Number(r[1]));
      return e ? j(e) : j({}, 404);
    }
    if (path === '/api/v3/episode') return j([...this.episodes.values()].filter((e) => e.seriesId === Number(u.searchParams.get('seriesId'))).map((e) => ({ ...e, episodeFileId: e.hasFile ? e.episodeFileId : undefined })));
    if (path === '/api/v3/series') return j([{ id: this.seriesId, tmdbId: 99, title: 'Avatar', statistics: { episodeFileCount: this.files.size } }]);
    if (path === '/api/v3/movie') return j([]);
    if (path === '/api/v3/episodefile') return j([...this.files.values()].map((f) => ({ id: f.id, path: f.path, dateAdded: f.dateAdded })));
    if (path === '/api/v3/history' && m === 'GET') {
      const eid = Number(u.searchParams.get('episodeId'));
      return j({ records: this.history.filter((h) => h.episodeId === eid).sort((a, b) => b.id - a.id) });
    }
    if ((r = path.match(/^\/api\/v3\/history\/failed\/(\d+)$/)) && m === 'POST') {
      const h = this.history.find((x) => x.id === Number(r![1]));
      if (h) this.blocklist.push({ id: this.nextId++, sourceTitle: h.sourceTitle ?? '', indexer: 'nzbgeek', message: 'Manually marked as failed', date: new Date(this.now()).toISOString(), seriesId: this.seriesId, episodeIds: h.episodeId ? [h.episodeId] : [] });
      return j({});
    }
    if ((r = path.match(/^\/api\/v3\/episodefile\/(\d+)$/)) && m === 'DELETE') {
      const f = this.files.get(Number(r[1]));
      if (f) {
        this.files.delete(f.id);
        for (const id of f.episodeIds) {
          const e = this.episodes.get(id);
          if (e) e.hasFile = false;
        }
        this.onFileDeleted?.(f.path);
      }
      return j({});
    }
    if (path === '/api/v3/command' && m === 'POST') {
      const c = body as { name: string; episodeIds?: number[]; movieIds?: number[] };
      this.commands.push(c);
      this.onCommand?.(c);
      return j({ id: 1 });
    }
    if (path === '/api/v3/history/movie') return j(this.history.filter((h) => h.movieId === Number(u.searchParams.get('movieId'))).sort((a, b) => b.id - a.id));
    if (path === '/api/v3/release') return j(this.releases);
    if (path === '/api/v3/history/since') return j(this.history.filter((h) => Date.parse(h.date) >= Date.parse(String(u.searchParams.get('date')))));
    return j({});
  }) as unknown as typeof fetch;
}
