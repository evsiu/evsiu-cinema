// Library healer. Usenet takedowns (DMCA) strike popular releases within minutes to days of import: the file is still in
// Radarr / Sonarr / Jellyfin and the app calls it "Ready", but the articles behind it are gone, so Play fails with
// "failed to fetch" (AltMount's own repair can't reach the arrs: its container path differs from the library path).
//
// Every HEAL_INTERVAL_MIN the healer reads a few small ranges of the library's files (all files imported in the last
// HEAL_RECENT_DAYS, plus a rotating handful of older ones) through the read-only remote mount. A file whose ranges
// can't be read — twice, HEAL_CONFIRM_SEC apart — is dead. Healing is the arrs' own recovery flow: mark the grabbed
// release failed (blocklists it), delete the dead file, and search again. The title then shows what is true (preparing /
// "Get") instead of a Play button that can't work.
//
// Safety: never acts when the sweep looks like an outage rather than takedowns (the mount sentinel in mount-guard.ts says the mount is
// not healthy, or ≥ 85 % of at least 5 probed files fail; at most 6 files are healed per sweep), never touches a file younger than
// 3 minutes, dry mode (HEALER=dry) only reports. heal() itself re-checks the sentinel, so verify and proven demotions are covered too,
// and takes a per-file lock so two callers can never run the same heal twice. Its re-search is paid from the shared indexer budget.
//
// Degraded files: a read probe cannot see a file AltMount imported with missing segments (damage_policy "tolerant" zero-fills
// the holes, every read succeeds) — yet it plays with a corrupt stream. When a DegradedDetector is configured (server/src/pipeline/degraded.ts,
// AltMount's API) its verdict is merged into the same flow: such a file is "broken" with reason `degraded:<n> missing`, healed by the
// same recovery (blocklist, delete, search again) and audited with detail.degraded = true. Recent files go first. If every other copy
// is blocklisted, the title honestly ends up unavailable — better than a corrupt file. HEAL_DEGRADED=dry reports only, off ignores.
import { mountFs, type MountFile } from '../playback/mountio';
import type { ArrEndpoint } from '../arr/arrstatus';
import { arrCall, type ArrQuery } from '../arr/arrhttp';
import { classifyHealReason, type HealNoteStore } from './blocklist-audit';
import { degradedReason, type DegradedDetector } from './degraded';
import { sharedIndexerBudget, type SharedIndexerBudget } from './indexer-budget';
import { MountDownError, type MountSentinel } from './mount-guard';
import type { AuditSink } from '../state';
import { envPathMap } from '../envparse';

const { lstat, open, realpath, stat } = mountFs('background');

export interface HealArr {
  name: string;
  kind: 'radarr' | 'sonarr';
  e: ArrEndpoint;
}

export interface HealerConfig {
  mode: 'on' | 'dry' | 'off';
  intervalMin: number;
  recentDays: number;
  olderPerSweep: number;
  confirmSec: number;
  probeBytes: number;
  probeTimeoutMs: number;
  /** local roots the probe may read (the BFF's read-only mount of the remote media) */
  roots: string[];
  pathMap: [string, string][];
  /** what to do with files AltMount imported as degraded: 'on' heal, 'dry' report only, 'off' ignore (HEAL_DEGRADED, default on) */
  degradedMode: 'on' | 'dry' | 'off';
}

export function healerConfigFromEnv(env: NodeJS.ProcessEnv = process.env): HealerConfig {
  const mode = (env.HEALER ?? 'on').toLowerCase();
  return {
    mode: mode === 'off' || mode === 'dry' ? mode : 'on',
    intervalMin: Number(env.HEAL_INTERVAL_MIN ?? 30),
    recentDays: Number(env.HEAL_RECENT_DAYS ?? 14),
    olderPerSweep: Number(env.HEAL_OLDER_PER_SWEEP ?? 6),
    confirmSec: Number(env.HEAL_CONFIRM_SEC ?? 45),
    probeBytes: 16 * 1024,
    probeTimeoutMs: Number(env.HEAL_PROBE_TIMEOUT_SEC ?? 25) * 1000,
    roots: (env.WARM_ROOTS ?? '/mnt/remote').split(',').map((s) => s.trim()).filter(Boolean),
    degradedMode: (env.HEAL_DEGRADED ?? 'on').toLowerCase() === 'off' ? 'off' : (env.HEAL_DEGRADED ?? 'on').toLowerCase() === 'dry' ? 'dry' : 'on',
    pathMap: envPathMap(env.WARM_PATH_MAP),
  };
}

export interface LibFile {
  app: string;
  kind: 'radarr' | 'sonarr';
  /** movie id / series id */
  parentId: number;
  tmdbId?: number;
  title: string;
  fileId: number;
  path: string;
  importedAt: number;
  /** sonarr: the episode ids this file holds */
  episodeIds: number[];
  label: string;
  /** the arr's runtime for this file in minutes (movie, or the sum over its episodes); the verification gate compares it with ffprobe */
  runtimeMin?: number;
  /** sonarr: season / episode numbers this file holds */
  episodes?: { season: number; episode: number }[];
}

export interface ProbeResult {
  ok: boolean;
  reason?: string;
  /** a slow read, not a failed one: the box (or the provider) was busy. Not evidence the articles are gone. */
  soft?: boolean;
  /** not judged at all: the app cannot see the library path (no mount of the arr's media folder in this container). No evidence either way. */
  skipped?: boolean;
}

export interface HealOutcome {
  file: string;
  title: string;
  label: string;
  action: 'healed' | 'dry' | 'error';
  detail?: string;
  /** AltMount imported this file with missing segments (reads succeed, the stream is corrupt) */
  degraded?: boolean;
}

export interface SweepResult {
  at: number;
  probed: number;
  broken: number;
  outage: boolean;
  outcomes: HealOutcome[];
  skipped?: string;
  /** files that only read slowly (strike recorded, nothing touched) */
  slow?: number;
  /** library files AltMount reports as imported degraded (healed or, in dry mode, reported) */
  degraded?: number;
}

export interface HealerDeps {
  /** true while a person waits on a Preparing screen (prepare-gate.ts): AltMount imports serially, so this job yields and runs on its next tick */
  busy?: () => boolean;
  /**
   * true while somebody watches (catalog.anyStreaming). A probe reads through rclone, whose 32 MB chunks and read-ahead turn one 16 KB
   * look into tens of MB from Usenet; a 12-file sweep pulled ~850 MB and made a viewer's fresh jumps wait 10+ s on AltMount's
   * connections (9 Dec 2026). So a sweep waits for a quiet moment; a stall the player reported (kick) still runs.
   */
  streaming?: () => boolean;
  instances: HealArr[];
  fetchImpl?: typeof fetch;
  /** probe override (tests); default reads ranges from the mount */
  probe?: (path: string, points?: number, timeoutMs?: number) => Promise<ProbeResult>;
  /**
   * the sweep's probe asked of the provider (article-probe.ts): STAT of sampled articles from the release's NZB, null when it cannot
   * tell. Set → the sweep never reads through the mount while somebody watches. Unset (tests, no NNTP) → mount reads as before.
   */
  articles?: (local: string, points: number) => Promise<ProbeResult | null>;
  /** a fresh film whose real details contradict its label (label-check.ts): the reason, or null */
  label?: (f: LibFile) => Promise<string | null>;
  /** knows which files AltMount imported with missing segments (default: none) */
  degraded?: DegradedDetector;
  /** records WHY each release was marked failed, so the blocklist auditor can tell corruption (stays) from a timeout heal (re-verifiable) */
  notes?: HealNoteStore;
  afterHeal?: (keys: string[]) => void;
  /**
   * Replace a healed file through the pre-grab triage (release-prefilter.ts replaceNext) instead of a blind arr search: true = a verified
   * release was grabbed and no search command is needed. Unset / false = the arr's own EpisodeSearch / MoviesSearch as before.
   */
  replace?: (inst: HealArr, ctx: { itemId: number; label: string; seriesId?: number; season?: number; episode?: number }) => Promise<boolean>;
  /** the mount sentinel (mount-guard.ts). Unset = no check (tests); the app always sets it. */
  mount?: MountSentinel;
  /** the shared indexer budget (default: the process-wide one) */
  budget?: SharedIndexerBudget;
  refreshLibrary?: (kind: 'movie' | 'tv') => Promise<unknown>;
  audit?: AuditSink;
  log?: (msg: string, detail?: Record<string, unknown>) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export class Healer {
  private timers: ReturnType<typeof setTimeout>[] = [];
  private running = false;
  private cursor = 0;
  private fetchImpl: typeof fetch;
  private now: () => number;
  private sleep: (ms: number) => Promise<void>;
  last: SweepResult | null = null;
  history: HealOutcome[] = [];
  /** consecutive sweeps in which a file only read slowly (a busy NAS looks exactly like this; a takedown does not) */
  private strikes = new Map<string, number>();
  private urgent = false;
  /** heals in flight, by file path: a second caller for the same file joins the first instead of running it again */
  private healing = new Map<string, Promise<void>>();
  /** re-searches the indexer budget declined: sent when it has room again */
  private pendingSearches: { app: string; name: 'EpisodeSearch' | 'MoviesSearch'; ids: number[] }[] = [];

  constructor(readonly cfg: HealerConfig, private d: HealerDeps) {
    this.fetchImpl = d.fetchImpl ?? fetch;
    this.now = d.now ?? Date.now;
    this.sleep = d.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  get enabled(): boolean {
    return this.cfg.mode !== 'off' && this.d.instances.length > 0;
  }

  start(): void {
    if (!this.enabled) return;
    const tick = () => {
      void this.sweep().catch((e) => this.d.log?.('healer sweep failed', { error: String(e) }));
      const t = setTimeout(tick, this.cfg.intervalMin * 60_000);
      t.unref?.();
      this.timers.push(t);
    };
    const first = setTimeout(tick, 3 * 60_000);
    first.unref?.();
    this.timers.push(first);
  }

  stop(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }

  // ---------- arr access ----------
  private call<T>(e: ArrEndpoint, method: 'GET' | 'POST' | 'DELETE', path: string, query: ArrQuery = {}, body?: unknown): Promise<T> {
    return arrCall<T>(this.fetchImpl, e, method, path, query, body, method === 'GET' ? 20_000 : 60_000);
  }

  /** every file the arrs have on disk */
  async files(): Promise<LibFile[]> {
    const out: LibFile[] = [];
    const ms = (s?: string) => (s ? Date.parse(s) || 0 : 0);
    for (const inst of this.d.instances) {
      try {
        if (inst.kind === 'radarr') {
          const movies = await this.call<{ id: number; tmdbId?: number; title?: string; year?: number; runtime?: number; movieFile?: { id: number; path?: string; dateAdded?: string } }[]>(inst.e, 'GET', '/api/v3/movie');
          for (const m of movies ?? []) {
            const f = m.movieFile;
            if (f?.path) out.push({ app: inst.name, kind: 'radarr', parentId: m.id, tmdbId: m.tmdbId, title: m.title ?? `Movie ${m.id}`, fileId: f.id, path: f.path, importedAt: ms(f.dateAdded), episodeIds: [], label: `${m.title ?? m.id}${m.year ? ` (${m.year})` : ''}`, ...(m.runtime ? { runtimeMin: m.runtime } : {}) });
          }
        } else {
          const series = await this.call<{ id: number; tmdbId?: number; title?: string; statistics?: { episodeFileCount?: number } }[]>(inst.e, 'GET', '/api/v3/series');
          for (const s of series ?? []) {
            if (!(s.statistics?.episodeFileCount ?? 0)) continue;
            const [files, eps] = await Promise.all([
              this.call<{ id: number; path?: string; dateAdded?: string; seasonNumber?: number }[]>(inst.e, 'GET', '/api/v3/episodefile', { seriesId: s.id }),
              this.call<{ id: number; episodeFileId?: number; seasonNumber: number; episodeNumber: number; runtime?: number }[]>(inst.e, 'GET', '/api/v3/episode', { seriesId: s.id }),
            ]);
            for (const f of files ?? []) {
              if (!f.path) continue;
              const mine = (eps ?? []).filter((x) => x.episodeFileId === f.id);
              const tag = mine.map((x) => `S${String(x.seasonNumber).padStart(2, '0')}E${String(x.episodeNumber).padStart(2, '0')}`).join('+');
              out.push({ app: inst.name, kind: 'sonarr', parentId: s.id, tmdbId: s.tmdbId, title: s.title ?? `Series ${s.id}`, fileId: f.id, path: f.path, importedAt: ms(f.dateAdded), episodeIds: mine.map((x) => x.id), label: `${s.title ?? s.id} ${tag}`.trim(), episodes: mine.map((x) => ({ season: x.seasonNumber, episode: x.episodeNumber })), ...(mine.some((x) => x.runtime) ? { runtimeMin: mine.reduce((a, x) => a + (x.runtime ?? 0), 0) } : {}) });
            }
          }
        }
      } catch (e) {
        this.d.log?.('healer: listing failed', { app: inst.name, error: String(e) });
      }
    }
    return out;
  }

  // ---------- probing ----------
  /** the library path → the real file on the remote mount (inside WARM_ROOTS), or null */
  /** the library path with WARM_PATH_MAP applied */
  private mapped(path: string): string {
    let p = path;
    for (const [from, to] of this.cfg.pathMap) if (p.startsWith(from)) p = to + p.slice(from.length);
    return p;
  }

  async localPath(path: string): Promise<string | null> {
    const p = this.mapped(path);
    if (p.includes('\0') || p.split('/').includes('..')) return null;
    let real: string;
    try {
      real = await realpath(p);
    } catch {
      return null;
    }
    return this.cfg.roots.some((r) => real === r || real.startsWith(r.endsWith('/') ? r : `${r}/`)) ? real : null;
  }

  /** attach the provider-side probe once the NNTP pool exists (app.ts builds the healer first) */
  attachArticles(fn: HealerDeps['articles']): void {
    this.d.articles = fn;
  }

  /**
   * the sweep's look at one file: the provider's word on the articles when it can give it (a few bytes), else a read through the
   * mount — which rclone turns into 32 MB+ downloads per spot, so that fallback is skipped (not judged) while somebody watches
   */
  async sweepProbe(path: string, points: number, timeoutMs = this.cfg.probeTimeoutMs): Promise<ProbeResult & { skipped?: boolean }> {
    if (this.d.probe || !this.d.articles) return this.probe(path, points, timeoutMs);
    const local = await this.localPath(path);
    if (local) {
      const a = await this.d.articles(local, points).catch(() => null);
      if (a) return a;
      if (this.d.streaming?.()) return { ok: true, skipped: true, reason: 'not read: somebody is watching' };
    }
    return this.probe(path, points, timeoutMs);
  }

  /** reads a few small ranges across the file; a takedown shows as a read error or a short read */
  async probe(path: string, points = 4, timeoutMs = this.cfg.probeTimeoutMs): Promise<ProbeResult> {
    if (this.d.probe) return this.d.probe(path, points, timeoutMs);
    const local = await this.localPath(path);
    if (!local) {
      // the arr's file is a symlink into the remote mount: a missing target means the link or the mount is gone. But only a link the
      // app can SEE is evidence. When the arr's library folder is not mounted into this container at all (a friend's install on
      // 16 Dec 2026: every fresh Shoresy copy came back "target missing", 21 releases were blocklisted in a row) nothing is known.
      const mapped = this.mapped(path);
      try {
        await stat(mapped);
        return { ok: true, reason: 'local file (not on the remote mount)' };
      } catch {
        try {
          await lstat(mapped);
          return { ok: false, reason: 'target missing' };
        } catch {
          return { ok: false, skipped: true, reason: 'library path not visible to the app' };
        }
      }
    }
    let fh: MountFile | undefined;
    try {
      fh = await open(local, 'r');
      const size = (await fh.stat()).size;
      if (size < 1024) return { ok: false, reason: 'empty file' };
      const n = Math.min(this.cfg.probeBytes, size);
      // 4 spots for settled files; 14 for anything fresh: a copy with a fifth of its Usenet articles missing (Avatar E10: 76 of 342)
      // slips past 4 samples and then stalls the player forever, 14 evenly spread ones catch it
      const offsets = points <= 4
        ? [0, Math.floor(size * 0.33), Math.floor(size * 0.66), Math.max(0, size - n)]
        : Array.from({ length: points }, (_, i) => (i === points - 1 ? Math.max(0, size - n) : Math.floor((size * i) / (points - 1))));
      const buf = Buffer.allocUnsafe(n);
      for (const off of offsets) {
        const got = await Promise.race([
          fh.read(buf, 0, n, off).then((r) => r.bytesRead),
          new Promise<number>((_, rej) => setTimeout(() => rej(new Error('timeout')), timeoutMs).unref?.()),
        ]);
        if (got < Math.min(n, size - off)) return { ok: false, reason: `short read at ${Math.round((off / size) * 100)}%` };
      }
      this.d.mount?.noteGood(local);
      return { ok: true };
    } catch (e) {
      const msg = (e as NodeJS.ErrnoException).code ?? (e as Error).message;
      return { ok: false, reason: msg, soft: msg === 'timeout' };
    } finally {
      await fh?.close().catch(() => undefined);
    }
  }

  /** which files this sweep looks at: everything recent + a rotating slice of the older ones */
  pick(files: LibFile[]): LibFile[] {
    const t = this.now();
    const recent = files.filter((f) => t - f.importedAt < this.cfg.recentDays * 86_400_000);
    const older = files.filter((f) => !recent.includes(f)).sort((a, b) => a.path.localeCompare(b.path));
    const slice: LibFile[] = [];
    for (let i = 0; i < Math.min(this.cfg.olderPerSweep, older.length); i++) slice.push(older[(this.cursor + i) % older.length]);
    this.cursor += this.cfg.olderPerSweep;
    return [...recent, ...slice];
  }

  private lastKick = 0;
  /** the player hit a stalled stream: look now instead of at the next 30-minute sweep (at most once per 3 minutes) */
  kick(): void {
    if (!this.enabled || this.running || this.now() - this.lastKick < 3 * 60_000) return;
    this.lastKick = this.now();
    this.urgent = true;
    void this.sweep().catch((e) => this.d.log?.('healer kick failed', { error: String(e) }));
  }

  async sweep(): Promise<SweepResult> {
    if (this.running) return this.last ?? { at: this.now(), probed: 0, broken: 0, outage: false, outcomes: [], skipped: 'busy' };
    this.running = true;
    try {
      const res: SweepResult = { at: this.now(), probed: 0, broken: 0, outage: false, outcomes: [] };
      if (this.d.busy?.() && !this.urgent) return (this.last = { ...res, skipped: 'user-prepare-active' });
      if (this.d.streaming?.() && !this.urgent) return (this.last = { ...res, skipped: 'streaming' });
      await this.drainPendingSearches();
      const all = await this.files();
      const files = this.pick(all).filter((f) => this.now() - f.importedAt > 3 * 60_000);
      const urgent = this.urgent;
      this.urgent = false;
      const suspects: { f: LibFile; reason: string }[] = [];
      const seen = new Set<string>();
      for (const f of files) {
        // somebody started watching mid-sweep: stop reading; nothing is judged from a half sweep, the next tick starts over
        if (!urgent && this.d.streaming?.()) return (this.last = { ...res, skipped: 'streaming' });
        const p = await this.sweepProbe(f.path, this.now() - f.importedAt < 2 * 86_400_000 ? 14 : 4);
        seen.add(f.path);
        if (p.skipped) continue;
        res.probed++;
        if (p.ok) this.strikes.delete(f.path);
        else suspects.push({ f, reason: p.reason ?? 'unreadable' });
      }
      let dead: typeof suspects = [];
      let slow = 0;
      if (suspects.length) {
        // a dead or stale mount makes every file look taken down: ask the sentinel before it can count as a strike
        const m = await this.mountCheck();
        if (!m.ok) return this.mountDown(res, m.reason);
        // transient (rclone restart, a slow provider): look again after a pause, with three times the patience
        await this.sleep(this.cfg.confirmSec * 1000);
        const m2 = await this.mountCheck();
        if (!m2.ok) return this.mountDown(res, m2.reason);
        for (const s of suspects) {
          const p = await this.sweepProbe(s.f.path, this.now() - s.f.importedAt < 2 * 86_400_000 ? 14 : 4, this.cfg.probeTimeoutMs * 3);
          if (p.skipped) continue;
          if (p.ok) { this.strikes.delete(s.f.path); continue; }
          if (!p.soft) { dead.push({ f: s.f, reason: p.reason ?? s.reason }); continue; }
          // only slow, never an error: AltMount's own full-segment sweeps and imports can hold the line for a minute.
          // A takedown fails fast with a read error; so a slow file is healed only after it stays slow in 3 sweeps in a row
          // (a stall the player reported counts double).
          const n = (this.strikes.get(s.f.path) ?? 0) + (urgent ? 2 : 1);
          this.strikes.set(s.f.path, n);
          if (n >= 3) dead.push({ f: s.f, reason: `${p.reason} (x${n})` });
          else slow++;
        }
      }
      for (const k of [...this.strikes.keys()]) if (!seen.has(k)) this.strikes.delete(k);
      res.slow = slow;
      res.broken = dead.length;
      if (res.probed >= 5 && dead.length / res.probed >= 0.85) {
        // that is an outage (mount, provider login, network), not takedowns: touching the arrs now would wipe a healthy library
        res.outage = true;
        this.d.log?.('healer: looks like an outage, not takedowns — leaving everything alone', { probed: res.probed, broken: dead.length });
        dead = [];
      }
      // files AltMount imported with missing segments: reads succeed, so no probe sees them. Recent imports first (a fresh one is the
      // one somebody is about to play); outages above don't matter here — AltMount names the files itself.
      const degradedWork: { f: LibFile; reason: string; degraded: true }[] = [];
      if (this.d.degraded?.enabled && this.cfg.degradedMode !== 'off') {
        const hits = await this.d.degraded.degraded(all.filter((f) => this.now() - f.importedAt > 3 * 60_000)).catch((e) => {
          this.d.log?.('healer: degraded detector failed', { error: String(e) });
          return [];
        });
        const byPath = new Map(all.map((f) => [f.path, f]));
        // sanity: a detector that condemns most of the library is wrong (a changed API, a bad path map), not a library full of holes
        const suspicious = all.length >= 5 && hits.length / all.length >= 0.5;
        if (suspicious) this.d.log?.('healer: degraded detector flags most of the library — ignoring it', { hits: hits.length, files: all.length });
        else {
          for (const h of hits) {
            const f = byPath.get(h.path);
            if (!f || dead.some((x) => x.f.path === f.path)) continue;
            degradedWork.push({ f, reason: degradedReason(h), degraded: true });
          }
          degradedWork.sort((a, b) => b.f.importedAt - a.f.importedAt);
        }
      }
      res.degraded = degradedWork.length;
      const work: { f: LibFile; reason: string; degraded?: boolean }[] = [...dead.map((x) => ({ f: x.f, reason: x.reason })), ...degradedWork];
      // files that read fine but are not what their label promised; films a person fetched are also checked before they are called Ready
      if (this.d.label) {
        for (const f of all.filter((x) => x.kind === 'radarr' && this.now() - x.importedAt > 3 * 60_000 && this.now() - x.importedAt < 86_400_000)) {
          if (work.some((x) => x.f.path === f.path)) continue;
          const reason = await this.d.label(f).catch(() => null);
          if (reason) work.push({ f, reason });
        }
      }
      const touched = new Set<'movie' | 'tv'>();
      const keys: string[] = [];
      for (const { f, reason, degraded: isDegraded } of work.slice(0, 6)) {
        if (this.cfg.mode === 'dry' || (isDegraded && this.cfg.degradedMode === 'dry')) {
          res.outcomes.push({ file: f.path, title: f.title, label: f.label, action: 'dry', detail: reason, ...(isDegraded ? { degraded: true } : {}) });
          if (isDegraded) this.d.audit?.add({ actor: 'healer', actorName: 'Healer', action: 'heal.degraded.dry', target: f.label, ok: true, detail: { app: f.app, reason, path: f.path, degraded: true, dry: true } });
          continue;
        }
        try {
          await this.heal(f, reason);
          res.outcomes.push({ file: f.path, title: f.title, label: f.label, action: 'healed', detail: reason, ...(isDegraded ? { degraded: true } : {}) });
          touched.add(f.kind === 'radarr' ? 'movie' : 'tv');
          if (f.tmdbId) keys.push(`${f.kind === 'radarr' ? 'movie' : 'tv'}:${f.tmdbId}`);
          this.d.audit?.add({ actor: 'healer', actorName: 'Healer', action: 'heal.file', target: f.label, ok: true, detail: { app: f.app, reason, path: f.path, ...(isDegraded ? { degraded: true } : {}) } });
        } catch (e) {
          res.outcomes.push({ file: f.path, title: f.title, label: f.label, action: 'error', detail: String(e) });
        }
      }
      for (const k of touched) await this.d.refreshLibrary?.(k).catch(() => undefined);
      if (keys.length) this.d.afterHeal?.(keys);
      this.history = [...res.outcomes, ...this.history].slice(0, 100);
      this.d.log?.('healer sweep', { probed: res.probed, broken: res.broken, slow, outage: res.outage, healed: res.outcomes.filter((o) => o.action === 'healed').length, degraded: res.degraded, files: res.outcomes.map((o) => `${o.label}:${o.action}`).slice(0, 12) });
      this.last = res;
      return res;
    } finally {
      this.running = false;
    }
  }

  private async mountCheck(): Promise<{ ok: boolean; reason?: string }> {
    if (!this.d.mount) return { ok: true };
    try {
      return await this.d.mount.check();
    } catch (e) {
      return { ok: false, reason: String(e) };
    }
  }

  /** the sweep ends here: nothing is healed, no strike is counted, the next sweep looks again */
  private mountDown(res: SweepResult, reason?: string): SweepResult {
    res.outage = true;
    res.skipped = `mount-down: ${reason ?? 'unhealthy'}`;
    this.d.log?.('healer: the mount is not healthy — leaving the library alone, will retry', { reason, probed: res.probed });
    this.last = res;
    return res;
  }

  /** re-searches the indexer budget declined earlier */
  private async drainPendingSearches(): Promise<void> {
    const budget = this.d.budget ?? sharedIndexerBudget();
    while (this.pendingSearches.length) {
      const next = this.pendingSearches[0]!;
      const inst = this.d.instances.find((i) => i.name === next.app);
      if (!inst) {
        this.pendingSearches.shift();
        continue;
      }
      // a search deferred hours ago: the title may have been fetched (or removed) since. A search for one that has a file again lets the
      // arr grab an "upgrade" — another copy — so only what is still monitored and missing is searched
      if (!budget.peek('heal').ok) return; // nothing would be sent: no lookups either
      const ids = await this.stillMissing(inst, next.name, next.ids);
      if (!ids.length) {
        this.pendingSearches.shift();
        continue;
      }
      if (!budget.take('heal').ok) return;
      this.pendingSearches.shift();
      budget.noteUserActivity();
      await this.call(inst.e, 'POST', '/api/v3/command', {}, next.name === 'EpisodeSearch' ? { name: 'EpisodeSearch', episodeIds: ids } : { name: 'MoviesSearch', movieIds: ids }).catch((e) => this.d.log?.('healer: queued search failed', { error: String(e) }));
    }
  }

  /**
   * the ids that are still monitored, have no file and are not being downloaded or freshly grabbed (the arr's own redownload after a
   * failure, a Researcher search). A lookup that fails for a network reason keeps the id (the search was wanted); a 404 (removed from the
   * arr) drops it.
   */
  private async stillMissing(inst: HealArr, name: 'EpisodeSearch' | 'MoviesSearch', ids: number[]): Promise<number[]> {
    const ep = name === 'EpisodeSearch';
    type Q = { movieId?: number; episodeId?: number };
    const queue = await this.call<{ records?: Q[] }>(inst.e, 'GET', '/api/v3/queue', { page: 1, pageSize: 200 }).catch(() => ({ records: [] as Q[] }));
    const busy = new Set((queue.records ?? []).map((r) => (ep ? r.episodeId : r.movieId)).filter((x): x is number => typeof x === 'number'));
    type H = { eventType?: string; date?: string; movieId?: number; episodeId?: number; downloadId?: string };
    const hist = await this.call<{ records?: H[] }>(inst.e, 'GET', '/api/v3/history', { page: 1, pageSize: 100, sortKey: 'date', sortDirection: 'descending' }).catch(() => ({ records: [] as H[] }));
    const rows = hist.records ?? [];
    const failed = new Set(rows.filter((h) => h.eventType === 'downloadFailed' && h.downloadId).map((h) => h.downloadId));
    const now = this.now();
    for (const h of rows) if (h.eventType === 'grabbed' && !(h.downloadId && failed.has(h.downloadId)) && now - (Date.parse(h.date ?? '') || 0) < 10 * 60_000) { const id = ep ? h.episodeId : h.movieId; if (typeof id === 'number') busy.add(id); }
    const out: number[] = [];
    for (const id of ids) {
      if (busy.has(id)) continue;
      let gone = false;
      const it = await this.call<{ monitored?: boolean; hasFile?: boolean }>(inst.e, 'GET', ep ? `/api/v3/episode/${id}` : `/api/v3/movie/${id}`).catch((err: { status?: number }) => { gone = err?.status === 404; return undefined; });
      if (gone) continue;
      if (!it || (it.monitored !== false && !it.hasFile)) out.push(id);
    }
    return out;
  }

  /** a re-search through the shared indexer budget; declined → queued for the next sweep (the file is already gone, the title shows "preparing") */
  private async research(inst: HealArr, name: 'EpisodeSearch' | 'MoviesSearch', ids: number[], ctx: { label: string; seriesId?: number; season?: number; episode?: number } = { label: '' }): Promise<void> {
    if (this.d.replace && ids.length) {
      const left: number[] = [];
      for (const id of ids) {
        const ok = await this.d.replace(inst, { itemId: id, ...ctx }).catch((e) => { this.d.log?.('healer: replace failed', { error: String(e) }); return false; });
        if (!ok) left.push(id);
      }
      if (!left.length) return;
      ids = left;
    }
    const budget = this.d.budget ?? sharedIndexerBudget();
    const t = budget.take('heal');
    if (!t.ok) {
      // once per item: a second failure of the same title while the budget is spent queued the same search twice
      const queued = new Set(this.pendingSearches.filter((x) => x.app === inst.name && x.name === name).flatMap((x) => x.ids));
      const fresh = ids.filter((id) => !queued.has(id));
      if (fresh.length) this.pendingSearches.push({ app: inst.name, name, ids: fresh });
      this.d.log?.('healer: re-search deferred, the indexer budget is spent', { reason: t.reason, app: inst.name });
      return;
    }
    budget.noteUserActivity();
    await this.call(inst.e, 'POST', '/api/v3/command', {}, name === 'EpisodeSearch' ? { name, episodeIds: ids } : { name, movieIds: ids });
  }

  /** remember the reason BEFORE the arr blocklists the release (the blocklist row only says "Manually marked as failed") */
  private note(title: string | undefined, reason: string): void {
    if (!title) return;
    try {
      this.d.notes?.put(title, { reason: reason.slice(0, 200), kind: classifyHealReason(reason), at: this.now() });
    } catch {
      /* a note is best effort */
    }
  }

  /** the release the arr grabbed for this file (newest grab), as a blocklist-shaped entry the NNTP prober can judge; null when the history has none */
  async grabbedEntry(f: LibFile): Promise<{ id: number; sourceTitle: string; movieId?: number; seriesId?: number; episodeIds?: number[] } | null> {
    const inst = this.d.instances.find((i) => i.name === f.app);
    if (!inst) return null;
    if (f.kind === 'sonarr') {
      const eid = f.episodeIds[0];
      if (eid === undefined) return null;
      const h = await this.call<{ records?: { id: number; eventType?: string; episodeId?: number; sourceTitle?: string }[] }>(inst.e, 'GET', '/api/v3/history', { page: 1, pageSize: 20, episodeId: eid, sortKey: 'date', sortDirection: 'descending' }).catch(() => null);
      const g = (h?.records ?? []).find((r) => r.eventType === 'grabbed' && r.episodeId === eid && r.sourceTitle);
      return g ? { id: g.id, sourceTitle: g.sourceTitle!, seriesId: f.parentId, episodeIds: f.episodeIds } : null;
    }
    const h = await this.call<{ id: number; eventType?: string; movieId?: number; sourceTitle?: string }[]>(inst.e, 'GET', '/api/v3/history/movie', { movieId: f.parentId }).catch(() => null);
    const g = (Array.isArray(h) ? h : []).filter((r) => r.eventType === 'grabbed' && r.movieId === f.parentId && r.sourceTitle).sort((a, b) => b.id - a.id)[0];
    return g ? { id: g.id, sourceTitle: g.sourceTitle!, movieId: f.parentId } : null;
  }

  /**
   * The arrs' own recovery: blocklist the grabbed release, drop the dead file, search again. Refuses (MountDownError) when the mount
   * sentinel is unhealthy — a dead mount is no evidence about a file — and runs at most once at a time per file (the verifier, the
   * healer sweep and the proven store can all reach for the same one).
   */
  heal(f: LibFile, reason = 'unspecified'): Promise<void> {
    const running = this.healing.get(f.path);
    if (running) return running;
    const p = (async () => {
      const m = await this.mountCheck();
      if (!m.ok) {
        this.d.log?.('healer: heal refused, the mount is not healthy', { file: f.label, reason: m.reason });
        throw new MountDownError(m.reason ?? 'unhealthy');
      }
      await this.doHeal(f, reason);
    })().finally(() => this.healing.delete(f.path));
    this.healing.set(f.path, p);
    return p;
  }

  /** take one file out of the library, nothing else: no blocklist entry, no search ("Get another copy" grabs the next one itself) */
  async dropFile(f: LibFile): Promise<void> {
    const inst = this.d.instances.find((i) => i.name === f.app);
    if (!inst) throw new Error(`unknown app ${f.app}`);
    const m = await this.mountCheck();
    if (!m.ok) throw new MountDownError(m.reason ?? 'unhealthy');
    await this.call(inst.e, 'DELETE', `/api/v3/${f.kind === 'sonarr' ? 'episodefile' : 'moviefile'}/${f.fileId}`);
    const kind = f.kind === 'radarr' ? 'movie' : 'tv';
    void this.d.refreshLibrary?.(kind).catch(() => undefined);
    if (f.tmdbId) this.d.afterHeal?.([`${kind}:${f.tmdbId}`]);
  }

  private async doHeal(f: LibFile, reason: string): Promise<void> {
    const inst = this.d.instances.find((i) => i.name === f.app);
    if (!inst) throw new Error(`unknown app ${f.app}`);
    const e = inst.e;
    if (f.kind === 'sonarr') {
      for (const eid of f.episodeIds.slice(0, 4)) {
        const h = await this.call<{ records?: { id: number; eventType?: string; episodeId?: number; sourceTitle?: string }[] }>(e, 'GET', '/api/v3/history', { page: 1, pageSize: 20, episodeId: eid, sortKey: 'date', sortDirection: 'descending' }).catch(() => null);
        // (only a record that really belongs to this episode: a filter the arr ignores must never blocklist someone else's release)
        const grabbed = (h?.records ?? []).find((r) => r.eventType === 'grabbed' && r.episodeId === eid);
        if (grabbed) {
          this.note(grabbed.sourceTitle, reason);
          await this.call(e, 'POST', `/api/v3/history/failed/${grabbed.id}`).catch((err) => this.d.log?.('healer: mark failed', { error: String(err) }));
        }
      }
      await this.call(e, 'DELETE', `/api/v3/episodefile/${f.fileId}`);
      if (f.episodeIds.length) await this.research(inst, 'EpisodeSearch', f.episodeIds, { label: f.label, seriesId: f.parentId, season: f.episodes?.[0]?.season, episode: f.episodes?.[0]?.episode });
    } else {
      // Radarr's /history ignores movieId (it returned the newest grab of ANY movie); /history/movie is the per-movie list, a bare array
      const h = await this.call<{ id: number; eventType?: string; movieId?: number; sourceTitle?: string }[]>(e, 'GET', '/api/v3/history/movie', { movieId: f.parentId }).catch(() => null);
      const grabbed = (Array.isArray(h) ? h : []).filter((r) => r.eventType === 'grabbed' && r.movieId === f.parentId).sort((a, b) => b.id - a.id)[0];
      if (grabbed) {
        this.note(grabbed.sourceTitle, reason);
        await this.call(e, 'POST', `/api/v3/history/failed/${grabbed.id}`).catch((err) => this.d.log?.('healer: mark failed', { error: String(err) }));
      }
      await this.call(e, 'DELETE', `/api/v3/moviefile/${f.fileId}`);
      await this.research(inst, 'MoviesSearch', [f.parentId], { label: f.label });
    }
  }
}
