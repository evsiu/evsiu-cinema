// Proven sources. A library file that has been CONFIRMED to work (the post-import verifier passed it, or somebody watched it for
// minutes without a fault) is remembered, so a rewatch is instant and never goes back through "finding a source"; a file that
// then really breaks is demoted through the healer's own arr path (blocklist, delete, search again) and the title honestly
// shows Preparing while the replacement is found. See docs/proven-sources.md.
//
//   record    one per library file: identity (arr file id + import time), how it was proven, which profiles watched it
//   fault     the client reports what went wrong; FILE faults (decode / corrupt) are told apart from SLOW / NETWORK ones
//   demote    only after repeated file faults in fresh sessions AND (the NNTP prober says dead OR a decode check fails twice)
//   reverify  one proven file at a time, a few per day, never while anyone streams (a takedown is caught before play)
import type { LibFile } from './healer';
import { envMode, envNumber } from './arrhttp';
import { CORRUPTION, pathTail } from './verify';

export interface ProvenConfig {
  mode: 'on' | 'off';
  /** fault-free seconds of playback that prove a file */
  playedSec: number;
  /** distinct play sessions with a file fault before a demotion is even considered */
  faultSessions: number;
  faultWindowMs: number;
  demote: 'on' | 'dry' | 'off';
  /** how long a title shows Preparing after a demotion while the replacement is found */
  replacingMs: number;
  reverify: 'on' | 'off';
  reverifyPerDay: number;
  /** a proven file is looked at again after this long */
  reverifyAgeMs: number;
  reverifyTickMs: number;
  rewatchPerProfile: number;
  rewatchMs: number;
  /** a file fault on a file imported less than this long ago is judged at once (prober / decode), not after 2 sessions; 0 = off */
  fastReplaceAgeMs: number;
}

export function provenConfigFromEnv(env: NodeJS.ProcessEnv = process.env): ProvenConfig {
  const m = envMode(env.PROVEN, 'on');
  const dm = envMode(env.PROVEN_DEMOTE, 'on');
  return {
    mode: m === 'off' ? 'off' : 'on',
    playedSec: Math.max(30, envNumber(env.PROVEN_PLAYED_SEC, 300)),
    faultSessions: Math.max(2, Math.floor(envNumber(env.PROVEN_FAULT_SESSIONS, 2))),
    faultWindowMs: envNumber(env.PROVEN_FAULT_WINDOW_H, 24) * 3_600_000,
    demote: dm,
    replacingMs: envNumber(env.PROVEN_REPLACING_H, 3) * 3_600_000,
    reverify: (env.PROVEN_REVERIFY ?? 'on').toLowerCase() === 'off' ? 'off' : 'on',
    reverifyPerDay: Math.max(0, Math.floor(envNumber(env.PROVEN_REVERIFY_PER_DAY, 8))),
    reverifyAgeMs: envNumber(env.PROVEN_REVERIFY_AGE_DAYS, 14) * 86_400_000,
    reverifyTickMs: Math.max(1, envNumber(env.PROVEN_REVERIFY_TICK_MIN, 20)) * 60_000,
    rewatchPerProfile: Math.max(0, Math.floor(envNumber(env.PROVEN_REWATCH_PER_PROFILE, 6))),
    rewatchMs: envNumber(env.PROVEN_REWATCH_DAYS, 60) * 86_400_000,
    fastReplaceAgeMs: Math.max(0, envNumber(env.PROVEN_FAST_REPLACE_MIN, 30)) * 60_000,
  };
}

// ---------------------------------------------------------------- fault classification (pure)

export interface ClientFault {
  /** shared/player-recovery.ts FaultKind */
  kind: string;
  status?: number;
  /** hls.js error detail / MediaError message, free text */
  detail?: string;
}

/**
 * file     the bytes are bad: a decoder / demuxer / parser error. Counts toward a demotion.
 * slow     timeouts, stalls, network errors, 5xx, a slow seek: the box or the provider was busy. Never demotes.
 * neutral  says nothing about the file: expired token, a long pause, offline, a device that cannot play it, upstream restarted.
 */
export type FaultClass = 'file' | 'slow' | 'neutral';

/** hls.js / MediaError details that mean the bytes could not be parsed or decoded */
const FILE_DETAIL = /fragParsingError|bufferAppendError|bufferAppendingError|manifestParsingError|decod|corrupt|invalid data|ebml|missing (?:segment|article)|truncat|unexpected end|demux|moov atom/i;
/** details that mean the data was late, not wrong */
const SLOW_DETAIL = /stall|timeout|timed out|slow|abort|bufferFull|load ?error|econn|reset|status 5\d\d/i;

export function classifyFault(f: ClientFault): FaultClass {
  const kind = f.kind;
  const detail = f.detail ?? '';
  if (kind === 'auth' || kind === 'long-pause' || kind === 'offline' || kind === 'unsupported' || kind === 'gone') return 'neutral';
  const corrupt = !!detail && (CORRUPTION.test(detail) || FILE_DETAIL.test(detail));
  if (kind === 'decode') return 'file';
  if (kind === 'media') return corrupt || !SLOW_DETAIL.test(detail) ? 'file' : 'slow';
  // a transport error is slow, unless it names unreadable bytes (a parse failure on a fragment that arrived)
  if (kind === 'network' || kind === 'stall') return corrupt && !SLOW_DETAIL.test(detail) ? 'file' : 'slow';
  return 'neutral';
}

// ---------------------------------------------------------------- records

export type ProvenHow = 'verify-pass' | 'played-ok';
export type ProvenStatus = 'proven' | 'suspect' | 'demoted' | 'invalid';

export interface FaultNote {
  sid: string;
  at: number;
  cls: FaultClass;
  kind: string;
  detail?: string;
}

export interface ProvenRecord {
  /** library path (the arr's) */
  path: string;
  app: string;
  /** "movie:123" / "tv:456:1:11" — one per episode the file holds */
  itemKeys: string[];
  /** arr file id + import time: a re-import changes it, and the record dies with the old file */
  fileId: number;
  importedAt: number;
  /** bytes / mtime as the verifier read them (when it did) */
  size?: number;
  mtimeMs?: number;
  how: ProvenHow;
  provenAt: number;
  decodeOk: boolean;
  /** a Jellyfin item id and the profiles that played it (rewatch priority) */
  itemId?: string;
  watchers: Record<string, number>;
  plays: number;
  /** last time the file was seen working or re-verified */
  checkedAt: number;
  retryAt?: number;
  status: ProvenStatus;
  reason?: string;
  label: string;
  tmdbKey?: string;
  faults: FaultNote[];
  updatedAt: number;
}

export interface ProvenKv {
  load(): { key: string; value: string; at: number }[];
  save(key: string, value: string, at: number): void;
}

export class MemoryProvenKv implements ProvenKv {
  readonly m = new Map<string, { value: string; at: number }>();
  load() {
    return [...this.m].map(([key, v]) => ({ key, value: v.value, at: v.at }));
  }
  save(key: string, value: string, at: number) {
    this.m.set(key, { value, at });
  }
}

export type CheckResult = 'ok' | 'bad' | 'unknown';

export interface ProvenDeps {
  kv?: ProvenKv;
  /** every file the arrs have (Healer.files) */
  listFiles: () => Promise<LibFile[]>;
  /** decode check of one file, now (Verifier.verifyFile mapped to ok / bad / unknown) */
  decodeCheck: (f: LibFile) => Promise<CheckResult>;
  /** NNTP prober verdict for the release that produced this file; undefined when no prober is configured */
  nntpVerdict?: (f: LibFile) => Promise<'dead' | 'alive' | 'unknown'>;
  /** the healer's recovery: mark the release failed (blocklist, specific reason), delete the file, search again */
  demote: (f: LibFile, reason: string) => Promise<void>;
  /** is anybody streaming right now */
  streaming: () => boolean;
  /** a file was just confirmed working (the release ledger remembers its release) */
  onProven?: (f: LibFile) => void;
  /** true while a person waits on a Preparing screen (prepare-gate.ts): AltMount imports serially, so this job yields and runs on its next tick */
  busy?: () => boolean;
  /** the set of titles ("movie:1", "tv:2") whose availability changed */
  onChange?: (keys: string[]) => void;
  audit?: { add(e: { actor?: string; actorName?: string; action: string; target?: string; ok?: boolean; detail?: Record<string, unknown> }): void };
  log?: (msg: string, detail?: Record<string, unknown>) => void;
  now?: () => number;
}

interface PlaySess {
  userId: string;
  itemId: string;
  jfPath: string;
  startedAt: number;
  lastAt: number;
  lastPos: number;
  /** seconds of real-time progress since the last fault */
  playedSec: number;
  fileFault: boolean;
  credited: boolean;
  faultsSent: number;
}

const FILES_TTL_MS = 5 * 60_000;
/** consecutive empty library listings (each at least FILES_TTL_MS apart) before every record is treated as gone */
const EMPTY_LISTINGS_TO_INVALIDATE = 3;
const MAX_FAULTS_PER_SESSION = 12;
const EVAL_COOLDOWN_MS = 30 * 60_000;

const itemKeysOf = (f: LibFile): string[] => {
  if (!f.tmdbId) return [];
  if (f.kind === 'radarr') return [`movie:${f.tmdbId}`];
  return (f.episodes ?? []).map((e) => `tv:${f.tmdbId}:${e.season}:${e.episode}`);
};
const titleKeyOf = (f: LibFile): string | undefined => (f.tmdbId ? `${f.kind === 'radarr' ? 'movie' : 'tv'}:${f.tmdbId}` : undefined);

export class ProvenStore {
  private recs = new Map<string, ProvenRecord>();
  private sess = new Map<string, PlaySess>();
  private files: { at: number; list: LibFile[]; byTail: Map<string, LibFile>; byPath: Map<string, LibFile> } | null = null;
  private filesInflight: Promise<void> | null = null;
  /** item key or title key → replacement deadline */
  private replacingUntil = new Map<string, number>();
  private evalAt = new Map<string, number>();
  private evaluating = new Set<string>();
  private missing = new Map<string, number>();
  private reverifyAt: number[] = [];
  private reverifyRunning = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private now: () => number;
  private kv: ProvenKv;
  counters = { recorded: 0, playedOk: 0, verifyPass: 0, fileFaults: 0, slowFaults: 0, neutralFaults: 0, invalidated: 0, demoted: 0, demoteDry: 0, unconfirmed: 0, reverified: 0, reverifyBad: 0, fastReplace: 0 };

  constructor(readonly cfg: ProvenConfig, private d: ProvenDeps) {
    this.now = d.now ?? Date.now;
    this.kv = d.kv ?? new MemoryProvenKv();
    for (const r of this.kv.load()) {
      if (r.key.startsWith('~reverify:')) {
        if (this.now() - r.at < 86_400_000) this.reverifyAt.push(r.at);
        continue;
      }
      if (r.key.startsWith('~replacing:')) {
        const until = Number(r.value);
        if (until > this.now()) this.replacingUntil.set(r.key.slice('~replacing:'.length), until);
        continue;
      }
      try {
        this.recs.set(r.key, JSON.parse(r.value) as ProvenRecord);
      } catch {
        /* a damaged row is simply proven again */
      }
    }
    this.reverifyAt.sort((a, b) => a - b);
  }

  get enabled(): boolean {
    return this.cfg.mode === 'on';
  }

  start(): void {
    if (!this.enabled || this.cfg.reverify === 'off') return;
    const tick = () => {
      void this.reverifyTick().catch((e) => this.d.log?.('proven: reverify failed', { error: String(e) }));
      this.timer = setTimeout(tick, this.cfg.reverifyTickMs);
      this.timer.unref?.();
    };
    this.timer = setTimeout(tick, 10 * 60_000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  // ---------- persistence ----------
  private put(r: ProvenRecord): void {
    r.updatedAt = this.now();
    this.recs.set(r.path, r);
    this.kv.save(r.path, JSON.stringify(r), r.updatedAt);
  }

  private audit(action: string, r: Pick<ProvenRecord, 'label' | 'path'>, detail: Record<string, unknown> = {}, ok = true): void {
    this.d.audit?.add({ actor: 'proven', actorName: 'Proven sources', action, target: r.label, ok, detail: { path: r.path, ...detail } });
  }

  // ---------- the library listing (cached, also the identity check) ----------
  private async library(force = false): Promise<NonNullable<ProvenStore['files']>> {
    if (!force && this.files && this.now() - this.files.at < FILES_TTL_MS) return this.files;
    if (!this.filesInflight || force) {
      this.filesInflight = (async () => {
        const list = await this.d.listFiles();
        this.files = { at: this.now(), list, byTail: new Map(list.map((f) => [pathTail(f.path), f])), byPath: new Map(list.map((f) => [f.path, f])) };
        this.reconcile(list);
      })().finally(() => {
        this.filesInflight = null;
      });
    }
    await this.filesInflight;
    return this.files!;
  }

  /** the library file behind a Jellyfin path (the last path segments agree even when the roots differ) */
  async fileFor(jfPath: string): Promise<LibFile | undefined> {
    const tail = pathTail(jfPath);
    let lib = await this.library();
    let f = lib.byTail.get(tail);
    if (!f && this.now() - lib.at > 60_000) {
      lib = await this.library(true);
      f = lib.byTail.get(tail);
    }
    return f;
  }

  /** a new listing: records of a replaced / removed file die, replacements that arrived end the Preparing state */
  private reconcile(list: LibFile[]): void {
    const byPath = new Map(list.map((f) => [f.path, f]));
    const apps = new Set(list.map((f) => f.app));
    // an empty listing means every arr has zero files (a wipe) OR the listing failed (healer.files() swallows errors): no app is
    // known to have answered, so records only die after EMPTY_LISTINGS_TO_INVALIDATE empty listings in a row
    const emptyList = list.length === 0;
    for (const r of this.recs.values()) {
      if (r.status === 'invalid') continue;
      const f = byPath.get(r.path);
      if (f) {
        this.missing.delete(r.path);
        if (f.fileId !== r.fileId || f.importedAt !== r.importedAt) this.invalidate(r, 'replaced');
      } else if (apps.has(r.app) || emptyList) {
        // (a partial listing after an arr outage must not wipe the records: two passes in a row, and the arr must have answered)
        const n = (this.missing.get(r.path) ?? 0) + 1;
        this.missing.set(r.path, n);
        if (n >= (emptyList ? EMPTY_LISTINGS_TO_INVALIDATE : 2)) this.invalidate(r, 'gone');
      }
    }
    // a file for a title that is being replaced, imported after the demotion: the replacement has arrived
    if (this.replacingUntil.size) {
      for (const f of list) for (const k of itemKeysOf(f)) {
        const until = this.replacingUntil.get(k);
        if (until && f.importedAt >= until - this.cfg.replacingMs - 60_000) this.clearReplacing([k]);
      }
    }
  }

  private invalidate(r: ProvenRecord, reason: string): void {
    if (r.status === 'invalid') return;
    const was = r.status;
    r.status = 'invalid';
    r.reason = reason;
    this.counters.invalidated++;
    this.put(r);
    if (was !== 'demoted') this.audit('proven.invalidate', r, { reason, was });
  }

  // ---------- reading ----------
  /** is the file at this Jellyfin path a proven source */
  isProvenPath(jfPath: string): boolean {
    const tail = pathTail(jfPath);
    for (const r of this.recs.values()) if (r.status === 'proven' && pathTail(r.path) === tail) return true;
    return false;
  }

  /** is this library file proven (same file as when it was proven) */
  isProvenFile(f: LibFile): boolean {
    const r = this.recs.get(f.path);
    return !!r && r.status === 'proven' && r.fileId === f.fileId && r.importedAt === f.importedAt;
  }

  /** a proven source for this title ("movie:1") or episode ("tv:2:1:3") */
  isProvenKey(key: string): boolean {
    for (const r of this.recs.values()) if (r.status === 'proven' && r.itemKeys.includes(key)) return true;
    return false;
  }

  /**
   * a proven source for this title key whose file is STILL the file in the current library listing (same fileId + importedAt).
   * After a wipe and re-import a stale record must not make the new, unverified file Ready. Fails closed (false) when the
   * listing cannot be read.
   */
  async isProvenKeyCurrent(key: string): Promise<boolean> {
    if (!this.isProvenKey(key)) return false;
    try {
      const lib = await this.library();
      for (const f of lib.list) if (itemKeysOf(f).includes(key) && this.isProvenFile(f)) return true;
    } catch { /* fail closed */ }
    return false;
  }

  /** a demotion is being worked out for this title / episode: the client shows Preparing, honestly */
  replacing(key: string): boolean {
    const until = this.replacingUntil.get(key);
    if (!until) return false;
    if (until <= this.now()) {
      this.replacingUntil.delete(key);
      return false;
    }
    return true;
  }

  record(path: string): ProvenRecord | undefined {
    return this.recs.get(path);
  }

  records(): ProvenRecord[] {
    return [...this.recs.values()];
  }

  /** Jellyfin item ids this profile played from proven files, most recent first (head-store rewatch candidates) */
  rewatchItems(userId: string, limit = this.cfg.rewatchPerProfile): string[] {
    const t = this.now();
    return [...this.recs.values()]
      .filter((r) => r.status === 'proven' && r.itemId && (r.watchers[userId] ?? 0) > t - this.cfg.rewatchMs)
      .sort((a, b) => (b.watchers[userId] ?? 0) - (a.watchers[userId] ?? 0))
      .slice(0, limit)
      .map((r) => r.itemId!);
  }

  private setReplacing(r: ProvenRecord): void {
    const until = this.now() + this.cfg.replacingMs;
    for (const k of r.itemKeys) {
      this.replacingUntil.set(k, until);
      this.kv.save(`~replacing:${k}`, String(until), this.now());
    }
  }

  private clearReplacing(keys: string[]): void {
    for (const k of keys) {
      if (this.replacingUntil.delete(k)) this.kv.save(`~replacing:${k}`, '0', this.now());
    }
  }

  // ---------- writing: proof ----------
  private upsert(f: LibFile, how: ProvenHow, extra: Partial<ProvenRecord> = {}): ProvenRecord | undefined {
    const keys = itemKeysOf(f);
    if (!keys.length) return undefined;
    const prev = this.recs.get(f.path);
    const same = !!prev && prev.fileId === f.fileId && prev.importedAt === f.importedAt;
    // a file that was demoted stays demoted until it is a different file
    if (same && prev!.status === 'demoted') return undefined;
    const t = this.now();
    const r: ProvenRecord = {
      path: f.path, app: f.app, itemKeys: keys, fileId: f.fileId, importedAt: f.importedAt, how, provenAt: t, decodeOk: false, watchers: {}, plays: 0, checkedAt: t,
      status: 'proven', label: f.label, tmdbKey: titleKeyOf(f), faults: [], updatedAt: t,
      ...(same ? { watchers: prev!.watchers, plays: prev!.plays, itemId: prev!.itemId, provenAt: prev!.status === 'proven' ? prev!.provenAt : t, how: prev!.status === 'proven' ? prev!.how : how, size: prev!.size, mtimeMs: prev!.mtimeMs, decodeOk: prev!.decodeOk } : {}),
      ...extra,
    };
    this.put(r);
    this.counters.recorded++;
    if (!same || prev!.status !== 'proven') {
      this.audit('proven.record', r, { how, decodeOk: r.decodeOk, size: r.size });
      try { this.d.onProven?.(f); } catch { /* the ledger is best effort */ }
    }
    return r;
  }

  /**
   * The post-import verifier's verdict (Verifier.onResult). A pass is proof, a fail or malware verdict about the same file ends it.
   * Recorded in every verify mode: the fact is true whether or not verify acts on it.
   */
  onVerified(f: LibFile, r: { status: string; size?: number; mtimeMs?: number; warnings?: string[] }): void {
    if (!this.enabled) return;
    if (r.status === 'pass') {
      // a pass that only "failed open" (unreadable, timed out) is no confirmation
      if ((r.warnings ?? []).some((w) => /unverified after|timed out/.test(w))) return;
      this.counters.verifyPass++;
      const rec = this.upsert(f, 'verify-pass', { decodeOk: true, ...(r.size ? { size: r.size } : {}), ...(r.mtimeMs ? { mtimeMs: r.mtimeMs } : {}) });
      if (rec && rec.status === 'proven') {
        // a verify pass on a replacement ends the Preparing state for those keys
        this.clearReplacing(rec.itemKeys);
      }
    } else if (r.status === 'fail' || r.status === 'malware') {
      const rec = this.recs.get(f.path);
      if (rec && rec.status !== 'invalid' && rec.fileId === f.fileId && rec.importedAt === f.importedAt) this.invalidate(rec, `verify:${r.status}`);
    }
  }

  // ---------- writing: plays ----------
  beginPlay(p: { playSessionId: string; userId: string; itemId: string; jfPath: string }): void {
    if (!this.enabled) return;
    if (this.sess.size > 500) for (const [k, s] of this.sess) if (this.now() - s.lastAt > 6 * 3_600_000) this.sess.delete(k);
    this.sess.set(p.playSessionId, { userId: p.userId, itemId: p.itemId, jfPath: p.jfPath, startedAt: this.now(), lastAt: this.now(), lastPos: -1, playedSec: 0, fileFault: false, credited: false, faultsSent: 0 });
  }

  /** progress report of a play: seconds that advance in step with the clock are fault-free playback; seeks count for nothing */
  async report(playSessionId: string, positionSec: number, event: 'start' | 'progress' | 'pause' | 'stop'): Promise<void> {
    const s = this.sess.get(playSessionId);
    if (!s || !this.enabled) return;
    const t = this.now();
    if (event === 'progress' && s.lastPos >= 0) {
      const dPos = positionSec - s.lastPos;
      const dT = (t - s.lastAt) / 1000;
      if (dPos > 0 && dPos <= dT + 15) s.playedSec += Math.min(dPos, dT + 15);
    }
    s.lastAt = t;
    s.lastPos = positionSec;
    if (!s.credited && !s.fileFault && s.playedSec >= this.cfg.playedSec) {
      s.credited = true;
      await this.creditPlay(s).catch((e) => this.d.log?.('proven: credit failed', { error: String(e) }));
    }
    if (event === 'stop') this.sess.delete(playSessionId);
  }

  private async creditPlay(s: PlaySess): Promise<void> {
    const f = await this.fileFor(s.jfPath);
    if (!f) return;
    const prev = this.recs.get(f.path);
    const sameFile = !!prev && prev.fileId === f.fileId && prev.importedAt === f.importedAt;
    if (sameFile && prev!.status === 'demoted') return;
    const t = this.now();
    // fault-free minutes on a file that was suspect clear the suspicion (the faults were something else)
    const r = this.upsert(f, 'played-ok', { itemId: s.itemId, checkedAt: t, status: 'proven', reason: undefined, faults: [] });
    if (!r) return;
    r.watchers = { ...r.watchers, [s.userId]: t };
    r.plays = (sameFile ? prev!.plays : 0) + 1;
    r.itemId = s.itemId;
    this.put(r);
    this.counters.playedOk++;
    if (!sameFile || prev!.status !== 'proven') this.audit('proven.played-ok', r, { playedSec: Math.round(s.playedSec), user: s.userId });
  }

  // ---------- writing: faults ----------
  /** a player-reported fault; returns its class. A file fault is the only kind that can ever lead to a demotion. */
  async fault(playSessionId: string, userId: string, f: ClientFault): Promise<FaultClass | undefined> {
    const s = this.sess.get(playSessionId);
    if (!s || s.userId !== userId || !this.enabled) return undefined;
    if (s.faultsSent >= MAX_FAULTS_PER_SESSION) return undefined;
    s.faultsSent++;
    const cls = classifyFault(f);
    if (cls === 'neutral') {
      this.counters.neutralFaults++;
      return cls;
    }
    s.playedSec = 0; // "fault-free" restarts
    if (cls === 'slow') {
      this.counters.slowFaults++;
      return cls;
    }
    this.counters.fileFaults++;
    s.fileFault = true;
    const file = await this.fileFor(s.jfPath);
    if (!file) return cls;
    const rec = this.recs.get(file.path) ?? this.upsert(file, 'played-ok', { status: 'suspect', itemId: s.itemId, decodeOk: false });
    if (!rec) return cls;
    const t = this.now();
    if (rec.fileId !== file.fileId || rec.importedAt !== file.importedAt) return cls; // a fault about an older file
    rec.faults = [...rec.faults.filter((x) => t - x.at < this.cfg.faultWindowMs), { sid: playSessionId, at: t, cls, kind: f.kind, ...(f.detail ? { detail: f.detail.slice(0, 120) } : {}) }].slice(-20);
    if (rec.status === 'proven') {
      rec.status = 'suspect';
      rec.reason = `file fault (${f.kind})`;
      this.audit('proven.suspect', rec, { kind: f.kind, detail: f.detail?.slice(0, 120) });
    }
    this.put(rec);
    const sessions = new Set(rec.faults.filter((x) => x.cls === 'file').map((x) => x.sid));
    // first-fault fast replace: a file that was imported minutes ago and already faults is judged NOW (the NNTP prober and the decode check
    // still have to confirm it; an unconfirmed fault changes nothing), instead of waiting for a second person to hit it
    const fresh = this.cfg.fastReplaceAgeMs > 0 && t - file.importedAt < this.cfg.fastReplaceAgeMs && sessions.size < this.cfg.faultSessions;
    if (fresh && rec.status !== 'demoted') {
      this.counters.fastReplace++;
      void this.evaluate(file, 'first fault on a file imported minutes ago', 'fault').catch((e) => this.d.log?.('proven: evaluate failed', { error: String(e) }));
    } else if (sessions.size >= this.cfg.faultSessions && rec.status !== 'demoted') void this.evaluate(file, `${sessions.size} fresh play sessions hit file faults`, 'fault').catch((e) => this.d.log?.('proven: evaluate failed', { error: String(e) }));
    return cls;
  }

  // ---------- demotion (gated) ----------
  /**
   * Is this file really bad? The prober's "dead" verdict, or a decode check that fails twice in a row. Anything else leaves the file
   * exactly as it is. Returns what was decided.
   */
  async evaluate(f: LibFile, why: string, source: 'fault' | 'reverify'): Promise<'demoted' | 'dry' | 'unconfirmed' | 'skipped'> {
    if (this.cfg.demote === 'off') return 'skipped';
    const last = this.evalAt.get(f.path) ?? 0;
    if (this.evaluating.has(f.path) || (source === 'fault' && this.now() - last < EVAL_COOLDOWN_MS)) return 'skipped';
    this.evaluating.add(f.path);
    this.evalAt.set(f.path, this.now());
    try {
      const rec = this.recs.get(f.path);
      let proof: string | undefined;
      const nn = await this.d.nntpVerdict?.(f).catch(() => 'unknown' as const);
      if (nn === 'dead') proof = 'nntp prober: dead';
      else {
        const a = await this.d.decodeCheck(f);
        if (a === 'bad') {
          const b = await this.d.decodeCheck(f);
          if (b === 'bad') proof = 'decode check failed twice';
        }
      }
      if (!proof) {
        this.counters.unconfirmed++;
        if (rec) this.audit('proven.fault.unconfirmed', rec, { why, nntp: nn ?? 'n/a', source });
        this.d.log?.('proven: fault not confirmed, file left as it is', { file: f.label, why });
        return 'unconfirmed';
      }
      const reason = `proven-demote: ${proof} (${why})`;
      if (this.cfg.demote === 'dry') {
        this.counters.demoteDry++;
        if (rec) this.audit('proven.demote.dry', rec, { reason });
        return 'dry';
      }
      await this.d.demote(f, reason);
      const r = this.recs.get(f.path) ?? this.upsert(f, 'played-ok', { status: 'suspect' });
      if (r) {
        r.status = 'demoted';
        r.reason = reason;
        this.put(r);
        this.setReplacing(r);
        this.audit('proven.demote', r, { reason });
      }
      this.counters.demoted++;
      const tk = titleKeyOf(f);
      if (tk) this.d.onChange?.([tk]);
      return 'demoted';
    } finally {
      this.evaluating.delete(f.path);
    }
  }

  // ---------- periodic re-verify ----------
  private reverifyBudgetLeft(): number {
    const cut = this.now() - 86_400_000;
    while (this.reverifyAt.length && this.reverifyAt[0]! < cut) this.reverifyAt.shift();
    return this.cfg.reverifyPerDay - this.reverifyAt.length;
  }

  /** the proven file that has gone longest without being seen working, if one is due */
  private nextDue(): ProvenRecord | undefined {
    const t = this.now();
    return [...this.recs.values()]
      .filter((r) => r.status === 'proven' && t - r.checkedAt >= this.cfg.reverifyAgeMs && (!r.retryAt || r.retryAt <= t))
      .sort((a, b) => a.checkedAt - b.checkedAt)[0];
  }

  /**
   * One light re-verify: at most one file per call, never while anybody streams, at most `reverifyPerDay` per rolling day.
   * A file that decodes is stamped checked; one that does not goes through the same gated demotion as a play fault.
   */
  async reverifyTick(): Promise<{ ran: boolean; skipped?: string; result?: string }> {
    if (!this.enabled || this.cfg.reverify === 'off') return { ran: false, skipped: 'off' };
    if (this.reverifyRunning) return { ran: false, skipped: 'busy' };
    if (this.d.streaming()) return { ran: false, skipped: 'streaming' };
    if (this.d.busy?.()) return { ran: false, skipped: 'user-prepare-active' };
    if (this.reverifyBudgetLeft() <= 0) return { ran: false, skipped: 'daily-cap' };
    const rec = this.nextDue();
    if (!rec) return { ran: false, skipped: 'nothing-due' };
    this.reverifyRunning = true;
    try {
      const lib = await this.library(true);
      const f = lib.byPath.get(rec.path);
      if (!f || f.fileId !== rec.fileId || f.importedAt !== rec.importedAt) return { ran: false, skipped: 'file-changed' };
      this.reverifyAt.push(this.now());
      this.kv.save(`~reverify:${this.now()}:${Math.random().toString(36).slice(2, 7)}`, '0', this.now());
      this.counters.reverified++;
      const a = await this.d.decodeCheck(f);
      const t = this.now();
      if (a === 'ok') {
        rec.checkedAt = t;
        rec.decodeOk = true;
        this.put(rec);
        return { ran: true, result: 'ok' };
      }
      if (a === 'unknown') {
        rec.retryAt = t + 6 * 3_600_000; // the mount was slow: not a verdict, look again later
        this.put(rec);
        return { ran: true, result: 'unknown' };
      }
      this.counters.reverifyBad++;
      rec.status = 'suspect';
      rec.reason = 're-verify failed';
      this.put(rec);
      this.audit('proven.suspect', rec, { source: 'reverify' });
      const out = await this.evaluate(f, 'periodic re-verify failed', 'reverify');
      if (out === 'unconfirmed') {
        // it decodes when asked again (or the checks were inconclusive): back to proven, looked at again in a day
        rec.status = 'proven';
        rec.reason = undefined;
        rec.retryAt = this.now() + 86_400_000;
        this.put(rec);
      }
      return { ran: true, result: `bad:${out}` };
    } finally {
      this.reverifyRunning = false;
    }
  }

  summary() {
    const rs = this.records();
    const n = (s: ProvenStatus) => rs.filter((r) => r.status === s).length;
    return {
      mode: this.cfg.mode,
      demote: this.cfg.demote,
      reverify: this.cfg.reverify,
      records: rs.length,
      proven: n('proven'),
      suspect: n('suspect'),
      demoted: n('demoted'),
      invalid: n('invalid'),
      replacing: [...this.replacingUntil].filter(([, u]) => u > this.now()).map(([k]) => k),
      reverifyUsedToday: this.cfg.reverifyPerDay - this.reverifyBudgetLeft(),
      reverifyPerDay: this.cfg.reverifyPerDay,
      counters: this.counters,
    };
  }
}
