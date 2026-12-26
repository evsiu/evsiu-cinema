// "Ready" must not be said about a file that is likely to fail. On 4 Nov E03 was announced Ready and 16 minutes later AltMount's health
// check gave up on it ("retries exhausted, triggering repair"): Sonarr deleted it, regrabbed, Jellyfin removed and re-added the item.
//
// Before a preparation that we watched from its request reports Ready, the cheapest check that exists runs on the imported file: a few
// short ranged reads spread over it through the mount (Healer.probe, the same read the library healer does; AltMount has no per-file
// check endpoint we can call synchronously: its /api/health only LISTS what its own worker found), capped at READY_PROBE_CAP_SEC (8 s).
//   ok    → Ready, as before.
//   slow  → the read was slow or the cap hit: that says nothing about the file, so Ready (fail open) and an audit row.
//   bad   → a short read / read error: the file is treated as a failed grab. The healer's own path runs (blocklist that release, delete the
//           file, search again) and the status says "replacing" instead of Ready.
// READY_PROBE=off disables it. Only a file imported less than READY_PROBE_FRESH_MIN (30) minutes ago is looked at.
//   skip  → the probe could not see the file at all (the arr's library folder is not mounted into the app): no evidence, Ready.
// One item is healed at most READY_PROBE_MAX_HEALS (3) times in a row. Past that, copy after copy failing the same check says more about
// the check (or the box) than about the copies, so the next one is let through as 'slow' and audited (ready.probe.giveup) instead of
// burning through every release on the indexer.
import { arrCall } from '../arr/arrhttp';
import type { ArrEndpoint } from '../arr/arrstatus';
import type { LibFile, ProbeResult } from './healer';
import { envNumber, envOff } from '../envparse';
import type { AuditSink } from '../state';

export interface ReadyProbeArr {
  name: string;
  kind: 'radarr' | 'sonarr';
  e: ArrEndpoint;
}

export interface ReadyProbeConfig {
  mode: 'off' | 'on';
  capMs: number;
  freshMs: number;
  points: number;
  maxHeals: number;
}

export function readyProbeConfigFromEnv(env: NodeJS.ProcessEnv = process.env): ReadyProbeConfig {
  const m = (env.READY_PROBE ?? 'on').toLowerCase();
  return { mode: envOff(m) ? 'off' : 'on', capMs: envNumber(env.READY_PROBE_CAP_SEC, 8) * 1000, freshMs: envNumber(env.READY_PROBE_FRESH_MIN, 30) * 60_000, points: Math.max(2, envNumber(env.READY_PROBE_POINTS, 3)), maxHeals: Math.max(1, envNumber(env.READY_PROBE_MAX_HEALS, 3)) };
}

export type ReadyVerdict = { verdict: 'ok' | 'bad' | 'slow' | 'skip'; reason?: string; ms?: number; healed?: boolean };

export interface ReadyProbeDeps {
  instances: ReadyProbeArr[];
  fetchImpl?: typeof fetch;
  /** Healer.probe */
  probe: (path: string, points: number, timeoutMs: number) => Promise<ProbeResult>;
  /** Healer.heal: blocklist the release, delete the file, search again (throws when the mount is unhealthy) */
  heal?: (f: LibFile, reason: string) => Promise<unknown>;
  audit?: AuditSink;
  log?: (msg: string, detail?: Record<string, unknown>) => void;
  now?: () => number;
  /** the file's real details against its label (label-check.ts): a reason to refuse it, or null */
  label?: (f: LibFile) => Promise<string | null>;
  /** a file just passed: queue its byte-level check against the release's PAR2 (integrity.ts), which runs in the background */
  afterOk?: (f: LibFile) => void;
}

interface EpisodeRow { id: number; seasonNumber: number; episodeNumber: number; hasFile?: boolean; episodeFileId?: number; runtime?: number }

export class ReadyProbe {
  private fetchImpl: typeof fetch;
  private now: () => number;
  private series = new Map<string, { at: number; rows: { id: number; tmdbId?: number; title?: string }[] }>();
  /** fileId → verdict, so a polling screen costs one probe per file */
  private verdicts = new Map<string, { at: number; v: ReadyVerdict }>();
  /** item → how many of its copies in a row this probe has thrown away */
  private strikes = new Map<string, number>();
  counters = { ok: 0, bad: 0, slow: 0, skip: 0, giveup: 0 };

  constructor(readonly cfg: ReadyProbeConfig, private d: ReadyProbeDeps) {
    this.fetchImpl = d.fetchImpl ?? fetch;
    this.now = d.now ?? Date.now;
  }

  get enabled(): boolean {
    return this.cfg.mode !== 'off' && this.d.instances.length > 0;
  }

  private inst(kind: 'radarr' | 'sonarr'): ReadyProbeArr | undefined {
    return this.d.instances.find((i) => i.kind === kind && i.name === kind) ?? this.d.instances.find((i) => i.kind === kind);
  }

  private audit(action: string, target: string, ok: boolean, detail: Record<string, unknown>): void {
    try { this.d.audit?.add({ actor: 'ready-probe', actorName: 'Ready probe', action, target, ok, detail }); } catch { /* best effort */ }
  }

  private async seriesList(a: ReadyProbeArr): Promise<{ id: number; tmdbId?: number; title?: string }[]> {
    const hit = this.series.get(a.name);
    if (hit && this.now() - hit.at < 60_000) return hit.rows;
    const rows = await arrCall<{ id: number; tmdbId?: number; title?: string }[]>(this.fetchImpl, a.e, 'GET', '/api/v3/series');
    this.series.set(a.name, { at: this.now(), rows: Array.isArray(rows) ? rows : [] });
    return Array.isArray(rows) ? rows : [];
  }

  /** the imported file of this item, as the library healer sees files, or why there is none */
  private async fileOf(q: { kind: 'tv' | 'movie'; tmdbId: number; season?: number; episode?: number }): Promise<{ f: LibFile } | { skip: string }> {
    if (q.kind === 'movie') {
      const a = this.inst('radarr');
      if (!a) return { skip: 'no Radarr' };
      const m = (await arrCall<{ id: number; tmdbId?: number; title?: string; year?: number; runtime?: number; movieFile?: { id: number; path?: string; dateAdded?: string } }[]>(this.fetchImpl, a.e, 'GET', '/api/v3/movie', { tmdbId: q.tmdbId })).find((x) => x.tmdbId === q.tmdbId);
      const mf = m?.movieFile;
      if (!m || !mf?.path) return { skip: 'no file yet' };
      return { f: { app: a.name, kind: 'radarr', parentId: m.id, tmdbId: m.tmdbId, title: m.title ?? `Movie ${m.id}`, fileId: mf.id, path: mf.path, importedAt: Date.parse(mf.dateAdded ?? '') || 0, episodeIds: [], label: `${m.title ?? m.id}${m.year ? ` (${m.year})` : ''}` } };
    }
    const a = this.inst('sonarr');
    if (!a || q.season === undefined || q.episode === undefined) return { skip: 'no Sonarr' };
    const s = (await this.seriesList(a)).find((x) => x.tmdbId === q.tmdbId);
    if (!s) return { skip: 'series unknown' };
    const eps = await arrCall<EpisodeRow[]>(this.fetchImpl, a.e, 'GET', '/api/v3/episode', { seriesId: s.id, seasonNumber: q.season });
    const ep = (Array.isArray(eps) ? eps : []).find((x) => x.episodeNumber === q.episode);
    if (!ep?.hasFile || !ep.episodeFileId) return { skip: 'no file yet' };
    const file = await arrCall<{ id: number; path?: string; dateAdded?: string }>(this.fetchImpl, a.e, 'GET', `/api/v3/episodefile/${ep.episodeFileId}`);
    if (!file?.path) return { skip: 'file has no path' };
    const tag = `S${String(q.season).padStart(2, '0')}E${String(q.episode).padStart(2, '0')}`;
    return { f: { app: a.name, kind: 'sonarr', parentId: s.id, tmdbId: q.tmdbId, title: s.title ?? `Series ${s.id}`, fileId: file.id, path: file.path, importedAt: Date.parse(file.dateAdded ?? '') || 0, episodeIds: [ep.id], label: `${s.title ?? s.id} ${tag}`, episodes: [{ season: q.season, episode: q.episode }], ...(ep.runtime ? { runtimeMin: ep.runtime } : {}) } };
  }

  /** check the file behind a Ready that is about to be reported */
  async check(q: { kind: 'tv' | 'movie'; tmdbId: number; season?: number; episode?: number }): Promise<ReadyVerdict> {
    if (!this.enabled) return { verdict: 'skip', reason: 'READY_PROBE=off' };
    const t0 = this.now();
    try {
      const got = await this.fileOf(q);
      if ('skip' in got) { this.counters.skip++; return { verdict: 'skip', reason: got.skip }; }
      const f = got.f;
      if (f.importedAt && this.now() - f.importedAt > this.cfg.freshMs) { this.counters.skip++; return { verdict: 'skip', reason: 'file is not fresh' }; }
      const ck = `${f.app}:${f.fileId}`;
      const prev = this.verdicts.get(ck);
      if (prev && this.now() - prev.at < (prev.v.verdict === 'ok' ? 30 * 60_000 : 60_000)) return prev.v;
      let pr: ProbeResult;
      try {
        pr = await Promise.race([
          this.d.probe(f.path, this.cfg.points, Math.max(1000, Math.floor(this.cfg.capMs / 2))),
          new Promise<ProbeResult>((r) => setTimeout(() => r({ ok: false, soft: true, reason: 'cap' }), this.cfg.capMs).unref?.()),
        ]);
      } catch (e) {
        pr = { ok: false, soft: true, reason: String(e).slice(0, 80) };
      }
      if (pr.ok && !pr.skipped && this.d.label) {
        const wrong = await Promise.race([this.d.label(f), new Promise<null>((r) => setTimeout(() => r(null), 3000).unref?.())]).catch(() => null);
        if (wrong) pr = { ok: false, reason: wrong };
      }
      const ms = this.now() - t0;
      const item = `${q.kind}:${q.tmdbId}:${q.season ?? ''}:${q.episode ?? ''}`;
      let v: ReadyVerdict;
      if (pr.skipped) {
        v = { verdict: 'skip', reason: pr.reason ?? 'not visible', ms };
        this.counters.skip++;
        this.audit('ready.probe.skip', f.label, true, { app: f.app, reason: pr.reason, ms });
      }
      else if (pr.ok) {
        this.strikes.delete(item);
        v = { verdict: 'ok', ms };
        this.counters.ok++;
        try { this.d.afterOk?.(f); } catch { /* the background check never blocks Ready */ }
      }
      else if (pr.soft) { v = { verdict: 'slow', reason: pr.reason, ms }; this.counters.slow++; this.audit('ready.probe.slow', f.label, true, { app: f.app, reason: pr.reason, ms }); }
      else if ((this.strikes.get(item) ?? 0) >= this.cfg.maxHeals) {
        v = { verdict: 'slow', reason: `${this.strikes.get(item)} copies in a row failed the check (${pr.reason ?? 'unreadable'}); not replacing this one`, ms };
        this.counters.giveup++;
        this.strikes.delete(item);
        this.d.log?.('ready probe: giving up replacing copies', { file: f.label, reason: pr.reason });
        this.audit('ready.probe.giveup', f.label, true, { app: f.app, reason: pr.reason, ms });
      }
      else {
        this.counters.bad++;
        this.strikes.set(item, (this.strikes.get(item) ?? 0) + 1);
        if (this.strikes.size > 300) this.strikes.delete(this.strikes.keys().next().value as string);
        v = { verdict: 'bad', reason: pr.reason ?? 'unreadable', ms };
        let healed = false;
        try {
          await this.d.heal?.(f, `ready-probe: ${pr.reason ?? 'unreadable'}`);
          healed = !!this.d.heal;
        } catch (e) {
          this.d.log?.('ready probe: heal failed', { file: f.label, error: String(e).slice(0, 120) });
        }
        v.healed = healed;
        this.audit('ready.probe.fail', f.label, false, { app: f.app, reason: pr.reason, ms, healed });
      }
      this.verdicts.set(ck, { at: this.now(), v });
      if (this.verdicts.size > 300) this.verdicts.delete(this.verdicts.keys().next().value as string);
      return v;
    } catch (e) {
      // the arr did not answer: no evidence either way, Ready as before
      this.counters.skip++;
      return { verdict: 'skip', reason: `check failed: ${String(e).slice(0, 80)}` };
    }
  }
}
