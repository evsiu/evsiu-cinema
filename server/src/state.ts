// The BFF's own durable state, in one SQLite file on the NVMe config volume (node:sqlite, no native addon):
//   progress      — the per-profile progress ledger (shared/ledger.ts), keyed by stable TMDB/TVDB ids
//   profile_meta  — what Jellyfin has no field for: avatar, stream limits, quotas, who created the profile
//   invites       — one-time invite codes (only a SHA-256 of the code is stored)
//   audit         — admin / profile actions (who, what, from where, when)
//   totp          — admin 2FA secrets (AES-256-GCM, key derived from the install secret)
//   kv_cache      — slow-to-rebuild lookups that should survive a restart (kids certifications, Seerr user ids)
// A nightly `VACUUM INTO` copies the file to the backup directory (tank).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { exportRows, importEvents, mergeProgress, parseCutKey, type LedgerEvent, type LedgerExport, type LedgerRow } from '../../shared/ledger';

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
CREATE TABLE IF NOT EXISTS progress (
  profile TEXT NOT NULL, key TEXT NOT NULL, kind TEXT NOT NULL, tmdb INTEGER, tvdb INTEGER, season INTEGER, episode INTEGER,
  title TEXT, episode_title TEXT, position_sec REAL NOT NULL DEFAULT 0, duration_sec REAL, played INTEGER NOT NULL DEFAULT 0, played_at INTEGER,
  updated_at INTEGER NOT NULL, item_id TEXT, synced_at INTEGER, source TEXT NOT NULL, hidden INTEGER NOT NULL DEFAULT 0, credits_at_sec REAL,
  PRIMARY KEY (profile, key)
);
CREATE INDEX IF NOT EXISTS progress_key ON progress(key);
CREATE INDEX IF NOT EXISTS progress_recent ON progress(profile, updated_at);
CREATE TABLE IF NOT EXISTS profile_meta (
  profile TEXT PRIMARY KEY, avatar TEXT, has_image INTEGER NOT NULL DEFAULT 0, max_streams INTEGER, remote_mbps REAL,
  movie_quota INTEGER, tv_quota INTEGER, quota_days INTEGER, seerr_user INTEGER, created_by TEXT, created_at INTEGER, invite_id TEXT,
  avatar_ver INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS invites (
  id TEXT PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE, label TEXT, created_by TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  max_uses INTEGER NOT NULL, uses INTEGER NOT NULL DEFAULT 0, revoked INTEGER NOT NULL DEFAULT 0, kids_max TEXT, limits TEXT
);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, actor TEXT, actor_name TEXT, action TEXT NOT NULL, target TEXT, ip TEXT, ok INTEGER NOT NULL, detail TEXT
);
CREATE INDEX IF NOT EXISTS audit_at ON audit(at);
DROP TABLE IF EXISTS app_pins;
CREATE TABLE IF NOT EXISTS totp (profile TEXT PRIMARY KEY, secret_enc TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, last_step INTEGER);
CREATE TABLE IF NOT EXISTS live_favs (profile TEXT NOT NULL, key TEXT NOT NULL, name TEXT, at INTEGER NOT NULL, PRIMARY KEY (profile, key));
CREATE TABLE IF NOT EXISTS profile_settings (profile TEXT PRIMARY KEY, json TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS kv_cache (ns TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (ns, key));
`;

type Rec = Record<string, SQLInputValue>;

export class StateDb {
  readonly db: DatabaseSync;
  readonly ledger: ProgressLedger;
  readonly audit: AuditLog;
  constructor(readonly file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(SCHEMA);
    // round 11: the avatar version (bumped on every picture change; other devices refresh on it) — older files lack it
    const cols = (this.db.prepare('PRAGMA table_info(profile_meta)').all() as Rec[]).map((c) => String(c.name));
    if (!cols.includes('avatar_ver')) this.db.exec('ALTER TABLE profile_meta ADD COLUMN avatar_ver INTEGER NOT NULL DEFAULT 0');
    // batch 16: the credits marker rides on the ledger row — older files lack the column
    const pcols = (this.db.prepare('PRAGMA table_info(progress)').all() as Rec[]).map((c) => String(c.name));
    if (!pcols.includes('credits_at_sec')) this.db.exec('ALTER TABLE progress ADD COLUMN credits_at_sec REAL');
    // kv namespaces no code reads or writes any more (the first backdrop cache 'bd', replaced by 'bd2'; 'avatar-art'): leftovers that were never cleared
    try { this.db.prepare("DELETE FROM kv_cache WHERE ns IN ('bd', 'avatar-art')").run(); } catch { /* best effort */ }
    this.ledger = new ProgressLedger(this.db);
    this.audit = new AuditLog(this.db);
  }

  /** Consistent online copy (VACUUM INTO), then keep the newest `keep` backups. Returns the backup path. */
  backup(dir: string, keep = 14, now = new Date()): string {
    mkdirSync(dir, { recursive: true });
    const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');
    const out = join(dir, `evsiu-state-${stamp}.db`);
    if (existsSync(out)) unlinkSync(out);
    this.db.exec(`VACUUM INTO '${out.replace(/'/g, "''")}'`);
    const old = readdirSync(dir).filter((f) => /^evsiu-state-\d{8}-\d{6}\.db$/.test(f)).sort();
    for (const f of old.slice(0, Math.max(0, old.length - keep))) unlinkSync(join(dir, f));
    return out;
  }

  /** Run `backup` every night at hh:mm local time (default 03:30). Returns a stop function. */
  scheduleNightly(dir: string, at = '03:30', keep = 14, onDone?: (path: string | null, err?: Error) => void): () => void {
    const [h, m] = at.split(':').map(Number);
    let timer: ReturnType<typeof setTimeout>;
    const arm = () => {
      const now = new Date();
      const next = new Date(now);
      next.setHours(h, m, 0, 0);
      if (next <= now) next.setDate(next.getDate() + 1);
      timer = setTimeout(() => {
        try {
          onDone?.(this.backup(dir, keep));
        } catch (e) {
          onDone?.(null, e as Error);
        }
        arm();
      }, next.getTime() - now.getTime());
      timer.unref?.();
    };
    arm();
    return () => clearTimeout(timer);
  }

  // ---------- profile meta ----------

  meta(profile: string): ProfileMeta | undefined {
    const r = this.db.prepare('SELECT * FROM profile_meta WHERE profile = ?').get(profile) as Rec | undefined;
    return r ? metaFrom(r) : undefined;
  }
  setMeta(profile: string, patch: Partial<Omit<ProfileMeta, 'profile'>>): ProfileMeta {
    const cur = this.meta(profile) ?? { profile, hasImage: false };
    const m: ProfileMeta = { ...cur, ...patch, profile };
    this.db
      .prepare(`INSERT INTO profile_meta (profile, avatar, has_image, max_streams, remote_mbps, movie_quota, tv_quota, quota_days, seerr_user, created_by, created_at, invite_id, avatar_ver)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(profile) DO UPDATE SET avatar=excluded.avatar, has_image=excluded.has_image, max_streams=excluded.max_streams,
        remote_mbps=excluded.remote_mbps, movie_quota=excluded.movie_quota, tv_quota=excluded.tv_quota, quota_days=excluded.quota_days, seerr_user=excluded.seerr_user,
        created_by=excluded.created_by, created_at=excluded.created_at, invite_id=excluded.invite_id, avatar_ver=excluded.avatar_ver`)
      .run(profile, m.avatar ?? null, m.hasImage ? 1 : 0, m.maxStreams ?? null, m.remoteMbps ?? null, m.movieQuota ?? null, m.tvQuota ?? null, m.quotaDays ?? null, m.seerrUser ?? null, m.createdBy ?? null, m.createdAt ?? null, m.inviteId ?? null, m.avatarVer ?? 0);
    return m;
  }
  deleteMeta(profile: string): void {
    this.db.prepare('DELETE FROM profile_meta WHERE profile = ?').run(profile);
    this.db.prepare('DELETE FROM totp WHERE profile = ?').run(profile);
  }

  // ---------- invites ----------
  static hashCode(code: string): string {
    return createHash('sha256').update(normalizeCode(code)).digest('hex');
  }
  addInvite(i: Omit<InviteRow, 'uses' | 'revoked'>, code: string): void {
    this.db
      .prepare('INSERT INTO invites (id, code_hash, label, created_by, created_at, expires_at, max_uses, uses, revoked, kids_max, limits) VALUES (?,?,?,?,?,?,?,0,0,?,?)')
      .run(i.id, StateDb.hashCode(code), i.label ?? null, i.createdBy ?? null, i.createdAt, i.expiresAt, i.maxUses, i.kidsMax ?? null, i.limits ? JSON.stringify(i.limits) : null);
  }
  inviteByCode(code: string): InviteRow | undefined {
    const r = this.db.prepare('SELECT * FROM invites WHERE code_hash = ?').get(StateDb.hashCode(code)) as Rec | undefined;
    return r ? inviteFrom(r) : undefined;
  }
  invites(): InviteRow[] {
    return (this.db.prepare('SELECT * FROM invites ORDER BY created_at DESC').all() as Rec[]).map(inviteFrom);
  }
  /** atomically take one use; false when expired / used up / revoked */
  useInvite(id: string, now = Date.now()): boolean {
    const r = this.db.prepare('UPDATE invites SET uses = uses + 1 WHERE id = ? AND revoked = 0 AND expires_at > ? AND uses < max_uses').run(id, now);
    return Number(r.changes) === 1;
  }
  releaseInvite(id: string): void {
    this.db.prepare('UPDATE invites SET uses = MAX(0, uses - 1) WHERE id = ?').run(id);
  }
  revokeInvite(id: string): void {
    this.db.prepare('UPDATE invites SET revoked = 1 WHERE id = ?').run(id);
  }

  // ---------- totp ----------
  totp(profile: string): { secretEnc: string; enabled: boolean; lastStep?: number } | undefined {
    const r = this.db.prepare('SELECT * FROM totp WHERE profile = ?').get(profile) as Rec | undefined;
    return r ? { secretEnc: String(r.secret_enc), enabled: !!r.enabled, lastStep: r.last_step === null ? undefined : Number(r.last_step) } : undefined;
  }
  setTotp(profile: string, secretEnc: string, enabled: boolean): void {
    this.db
      .prepare('INSERT INTO totp (profile, secret_enc, enabled, created_at, last_step) VALUES (?,?,?,?,NULL) ON CONFLICT(profile) DO UPDATE SET secret_enc=excluded.secret_enc, enabled=excluded.enabled, last_step=NULL')
      .run(profile, secretEnc, enabled ? 1 : 0, Date.now());
  }
  enableTotp(profile: string, step: number): void {
    this.db.prepare('UPDATE totp SET enabled = 1, last_step = ? WHERE profile = ?').run(step, profile);
  }
  /** replay protection: a code's time step can only be used once */
  useTotpStep(profile: string, step: number): boolean {
    const r = this.db.prepare('UPDATE totp SET last_step = ? WHERE profile = ? AND (last_step IS NULL OR last_step < ?)').run(step, profile, step);
    return Number(r.changes) === 1;
  }
  clearTotp(profile: string): void {
    this.db.prepare('DELETE FROM totp WHERE profile = ?').run(profile);
  }

  /** Live-TV channel favourites, kept here (by the channel's stable name key) as well as on Jellyfin's channel ids, which change when the channel list is rebuilt */
  liveFavs(profile: string): Map<string, string> {
    return new Map((this.db.prepare('SELECT key, name FROM live_favs WHERE profile = ?').all(profile) as Rec[]).map((r) => [String(r.key), String(r.name ?? '')]));
  }
  /** the profiles that starred at least one channel (live/gamekeep.ts keeps their starred channels' games) */
  liveFavProfiles(): string[] {
    return (this.db.prepare('SELECT DISTINCT profile FROM live_favs').all() as Rec[]).map((r) => String(r.profile));
  }
  /** every starred channel's key, whoever starred it (the lineup keeps these, the channel check looks at them first) */
  liveFavKeys(): Set<string> {
    return new Set((this.db.prepare('SELECT DISTINCT key FROM live_favs').all() as Rec[]).map((r) => String(r.key)));
  }
  setLiveFav(profile: string, key: string, name: string, on: boolean, at = Date.now()): void {
    if (on) this.db.prepare('INSERT INTO live_favs (profile, key, name, at) VALUES (?, ?, ?, ?) ON CONFLICT(profile, key) DO UPDATE SET name = excluded.name').run(profile, key, name, at);
    else this.db.prepare('DELETE FROM live_favs WHERE profile = ? AND key = ?').run(profile, key);
  }
  /** a profile's synced settings (a JSON object the web app owns; the route validates its shape and size) */
  getSettings(profile: string): { json: string; at: number } | null {
    const r = this.db.prepare('SELECT json, at FROM profile_settings WHERE profile = ?').get(profile) as Rec | undefined;
    return r ? { json: String(r.json), at: Number(r.at) } : null;
  }
  /** every profile's synced settings JSON */
  allSettingsJson(): string[] {
    return (this.db.prepare('SELECT json FROM profile_settings').all() as Rec[]).map((r) => String(r.json));
  }
  putSettings(profile: string, json: string, at = Date.now()): void {
    this.db.prepare('INSERT INTO profile_settings (profile, json, at) VALUES (?, ?, ?) ON CONFLICT(profile) DO UPDATE SET json = excluded.json, at = excluded.at').run(profile, json, at);
  }
  /** every row of a kv_cache namespace */
  kvAll(ns: string): { key: string; value: string; at: number }[] {
    return (this.db.prepare('SELECT key, value, at FROM kv_cache WHERE ns = ?').all(ns) as Rec[]).map((r) => ({ key: String(r.key), value: String(r.value), at: Number(r.at) }));
  }

  kvPut(ns: string, key: string, value: string, at = Date.now()): void {
    this.db.prepare('INSERT INTO kv_cache (ns, key, value, at) VALUES (?, ?, ?, ?) ON CONFLICT(ns, key) DO UPDATE SET value = excluded.value, at = excluded.at').run(ns, key, value, at);
  }

  /** key + stamp of every row of a namespace, without the values */
  kvStamps(ns: string): { key: string; at: number }[] {
    return (this.db.prepare('SELECT key, at FROM kv_cache WHERE ns = ?').all(ns) as Rec[]).map((r) => ({ key: String(r.key), at: Number(r.at) }));
  }

  kvDelete(ns: string, key: string): void {
    this.db.prepare('DELETE FROM kv_cache WHERE ns = ? AND key = ?').run(ns, key);
  }

  kvPrune(ns: string, before: number): number {
    return Number(this.db.prepare('DELETE FROM kv_cache WHERE ns = ? AND at < ?').run(ns, before).changes);
  }

  close(): void {
    this.db.close();
  }
}

export interface ProfileMeta {
  profile: string;
  /** an avatar id (shared/avatar-catalog.json); older rows may hold a legacy id (shared/avatars.ts legacyAvatarId) */
  avatar?: string;
  /** an uploaded picture is set as the Jellyfin user image */
  hasImage: boolean;
  /** bumped on every picture change (avatar or photo): signed-in devices refresh the picture when it moves */
  avatarVer?: number;
  maxStreams?: number;
  remoteMbps?: number;
  movieQuota?: number;
  tvQuota?: number;
  quotaDays?: number;
  seerrUser?: number;
  createdBy?: string;
  createdAt?: number;
  inviteId?: string;
}

export interface InviteLimits {
  maxStreams?: number;
  remoteMbps?: number;
  movieQuota?: number;
  tvQuota?: number;
  quotaDays?: number;
}

export interface InviteRow {
  id: string;
  label?: string;
  createdBy?: string;
  createdAt: number;
  expiresAt: number;
  maxUses: number;
  uses: number;
  revoked: boolean;
  kidsMax?: string;
  limits?: InviteLimits;
}

/** codes are shown as XXXX-XXXX-XXXX; accept any case / separators when typed back */
export const normalizeCode = (c: string) => c.toUpperCase().replace(/[^A-Z0-9]/g, '');

const num = (v: SQLInputValue | undefined): number | undefined => (v === null || v === undefined ? undefined : Number(v));
const str = (v: SQLInputValue | undefined): string | undefined => (v === null || v === undefined ? undefined : String(v));

function metaFrom(r: Rec): ProfileMeta {
  return {
    profile: String(r.profile), avatar: str(r.avatar), hasImage: !!r.has_image, maxStreams: num(r.max_streams), remoteMbps: num(r.remote_mbps), movieQuota: num(r.movie_quota),
    tvQuota: num(r.tv_quota), quotaDays: num(r.quota_days), seerrUser: num(r.seerr_user), createdBy: str(r.created_by), createdAt: num(r.created_at), inviteId: str(r.invite_id),
    avatarVer: num(r.avatar_ver) ?? 0,
  };
}
function inviteFrom(r: Rec): InviteRow {
  return {
    id: String(r.id), label: str(r.label), createdBy: str(r.created_by), createdAt: Number(r.created_at), expiresAt: Number(r.expires_at), maxUses: Number(r.max_uses),
    uses: Number(r.uses), revoked: !!r.revoked, kidsMax: str(r.kids_max), limits: r.limits ? (JSON.parse(String(r.limits)) as InviteLimits) : undefined,
  };
}

function rowFrom(r: Rec): LedgerRow {
  return {
    profile: String(r.profile), key: String(r.key), kind: r.kind === 'episode' ? 'episode' : 'movie', tmdb: num(r.tmdb), tvdb: num(r.tvdb), season: num(r.season), episode: num(r.episode),
    title: str(r.title), episodeTitle: str(r.episode_title), positionSec: Number(r.position_sec), durationSec: num(r.duration_sec), played: !!r.played, playedAt: num(r.played_at),
    updatedAt: Number(r.updated_at), itemId: str(r.item_id), syncedAt: num(r.synced_at), source: (str(r.source) ?? 'report') as LedgerRow['source'], hidden: !!r.hidden, creditsAtSec: num(r.credits_at_sec),
  };
}

export class ProgressLedger {
  constructor(private db: DatabaseSync) {}

  get(profile: string, key: string): LedgerRow | undefined {
    const r = this.db.prepare('SELECT * FROM progress WHERE profile = ? AND key = ?').get(profile, key) as Rec | undefined;
    return r ? rowFrom(r) : undefined;
  }
  /** first match among alias keys (TMDB, then TVDB) */
  find(profile: string, keys: string[]): LedgerRow | undefined {
    for (const k of keys) {
      const r = this.get(profile, k);
      if (r) return r;
    }
    return undefined;
  }

  /** Apply an event with the conflict rules (shared/ledger.ts). */
  record(profile: string, ev: LedgerEvent): LedgerRow {
    const prev = this.get(profile, ev.key);
    const row = mergeProgress(prev, profile, ev);
    this.put(row);
    return row;
  }

  recordMany(profile: string, evs: LedgerEvent[]): number {
    let n = 0;
    this.db.exec('BEGIN');
    try {
      for (const ev of evs) {
        this.record(profile, ev);
        n++;
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return n;
  }

  private put(r: LedgerRow): void {
    this.db
      .prepare(`INSERT INTO progress (profile, key, kind, tmdb, tvdb, season, episode, title, episode_title, position_sec, duration_sec, played, played_at, updated_at, item_id, synced_at, source, hidden, credits_at_sec)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(profile, key) DO UPDATE SET kind=excluded.kind, tmdb=excluded.tmdb, tvdb=excluded.tvdb, season=excluded.season,
        episode=excluded.episode, title=excluded.title, episode_title=excluded.episode_title, position_sec=excluded.position_sec, duration_sec=excluded.duration_sec,
        played=excluded.played, played_at=excluded.played_at, updated_at=excluded.updated_at, item_id=excluded.item_id, synced_at=excluded.synced_at, source=excluded.source, hidden=excluded.hidden, credits_at_sec=excluded.credits_at_sec`)
      .run(
        r.profile, r.key, r.kind, r.tmdb ?? null, r.tvdb ?? null, r.season ?? null, r.episode ?? null, r.title ?? null, r.episodeTitle ?? null, r.positionSec, r.durationSec ?? null,
        r.played ? 1 : 0, r.playedAt ?? null, r.updatedAt, r.itemId ?? null, r.syncedAt ?? null, r.source, r.hidden ? 1 : 0, r.creditsAtSec ?? null,
      );
  }

  /** remember which Jellyfin item currently holds this key, and that Jellyfin now has the ledger's state */
  markSynced(profile: string, key: string, itemId: string, at = Date.now()): void {
    this.db.prepare('UPDATE progress SET item_id = ?, synced_at = ? WHERE profile = ? AND key = ?').run(itemId, at, profile, key);
  }

  hide(profile: string, keyPrefix: string, at = Date.now()): number {
    // (a film's other versions go with it)
    const r = this.db.prepare("UPDATE progress SET hidden = 1 WHERE profile = ? AND (key = ? OR key LIKE ? || ':%' OR key LIKE ? || '~%') AND updated_at <= ?").run(profile, keyPrefix, keyPrefix, keyPrefix, at);
    return Number(r.changes);
  }

  /** undo of hide(): the title's rows count for Up Next again (zk-manage "Undo") */
  unhide(profile: string, keyPrefix: string): number {
    const r = this.db.prepare("UPDATE progress SET hidden = 0 WHERE profile = ? AND (key = ? OR key LIKE ? || ':%' OR key LIKE ? || '~%')").run(profile, keyPrefix, keyPrefix, keyPrefix);
    return Number(r.changes);
  }

  list(profile: string, o: { since?: number; limit?: number } = {}): LedgerRow[] {
    return (this.db.prepare('SELECT * FROM progress WHERE profile = ? AND updated_at >= ? ORDER BY MAX(updated_at, COALESCE(played_at, 0)) DESC LIMIT ?').all(profile, o.since ?? 0, o.limit ?? 10_000) as Rec[]).map(rowFrom);
  }

  /**
   * "Clear Recently played": a per-profile cut-off time. Plays up to it no longer show in that row; nothing is deleted (watched marks,
   * resume points and Up Next are untouched). Kept in kv_cache (ns 'recent-cleared'), so it survives a restart.
   */
  recentClearedAt(profile: string): number {
    const r = this.db.prepare("SELECT value FROM kv_cache WHERE ns = 'recent-cleared' AND key = ?").get(profile) as Rec | undefined;
    return r ? Number(r.value) || 0 : 0;
  }
  clearRecent(profile: string, at = Date.now()): void {
    this.db.prepare("INSERT INTO kv_cache (ns, key, value, at) VALUES ('recent-cleared', ?, ?, ?) ON CONFLICT(ns, key) DO UPDATE SET value = excluded.value, at = excluded.at").run(profile, String(at), at);
  }

  /**
   * zk-manage: per-profile "dismissed" markers for the Up Next ('upnext') and Recently played ('recent') lists. A marker is the time a title was
   * removed from that list; the title shows again as soon as the profile plays something of it AFTER that time. Nothing is deleted (watched,
   * resume points and files are untouched). Kept in kv_cache (ns 'dismiss-<scope>', key '<profile>|<titleKey>'), so it survives a restart and is
   * the same on every device of the profile.
   */
  dismiss(scope: 'upnext' | 'recent', profile: string, titleKey: string, at = Date.now()): void {
    this.db.prepare('INSERT INTO kv_cache (ns, key, value, at) VALUES (?, ?, ?, ?) ON CONFLICT(ns, key) DO UPDATE SET value = excluded.value, at = excluded.at').run(`dismiss-${scope}`, `${profile}|${titleKey}`, String(at), at);
  }
  undismiss(scope: 'upnext' | 'recent', profile: string, titleKey: string): void {
    this.db.prepare('DELETE FROM kv_cache WHERE ns = ? AND key = ?').run(`dismiss-${scope}`, `${profile}|${titleKey}`);
  }
  dismissed(scope: 'upnext' | 'recent', profile: string): Map<string, number> {
    const out = new Map<string, number>();
    const pre = `${profile}|`;
    for (const r of this.db.prepare('SELECT key, value FROM kv_cache WHERE ns = ? AND key LIKE ?').all(`dismiss-${scope}`, `${profile.replace(/[%_\\]/g, '')}%`) as Rec[]) {
      const k = String(r.key);
      if (k.startsWith(pre)) out.set(k.slice(pre.length), Number(r.value) || 0);
    }
    return out;
  }
  /** newest activity per title key ('tmdb:movie:1', 'tmdb:show:2') for a profile: what "played again after the dismissal" is measured against */
  activityByTitle(profile: string): Map<string, number> {
    const out = new Map<string, number>();
    for (const r of this.list(profile, { limit: 5000 })) {
      const tmdb = r.tmdb ?? parseCutKey(r.key)?.tmdb;
      if (!tmdb) continue;
      const k = `tmdb:${r.kind === 'movie' ? 'movie' : 'show'}:${tmdb}`;
      out.set(k, Math.max(out.get(k) ?? 0, r.updatedAt, r.playedAt ?? 0));
    }
    return out;
  }

  /** every profile's row for a key (write-back when the item reappears) */
  byKey(key: string): LedgerRow[] {
    return (this.db.prepare('SELECT * FROM progress WHERE key = ?').all(key) as Rec[]).map(rowFrom);
  }
  /** every row of a title (movie key, or all episodes of a series: "ep:tmdb:123") */
  byTitle(titleKey: string): LedgerRow[] {
    return (this.db.prepare("SELECT * FROM progress WHERE key = ? OR key LIKE ? || ':%'").all(titleKey, titleKey) as Rec[]).map(rowFrom);
  }
  all(since = 0): LedgerRow[] {
    return (this.db.prepare('SELECT * FROM progress WHERE MAX(updated_at, COALESCE(played_at, 0)) >= ?').all(since) as Rec[]).map(rowFrom);
  }
  profiles(): string[] {
    return (this.db.prepare('SELECT DISTINCT profile FROM progress').all() as Rec[]).map((r) => String(r.profile));
  }

  export(profile: string, profileName?: string): LedgerExport {
    return exportRows(profile, this.list(profile), profileName);
  }
  import(profile: string, data: unknown): { applied: number } {
    return { applied: this.recordMany(profile, importEvents(data)) };
  }
  deleteProfile(profile: string): number {
    return Number(this.db.prepare('DELETE FROM progress WHERE profile = ?').run(profile).changes);
  }
}

export interface AuditEntry {
  id: number;
  at: string;
  actor?: string;
  actorName?: string;
  action: string;
  target?: string;
  ip?: string;
  ok: boolean;
  detail?: Record<string, unknown>;
}

export interface AuditInput { actor?: string; actorName?: string; action: string; target?: string; ip?: string; ok?: boolean; detail?: Record<string, unknown> }
/** where the pipeline jobs write their audit rows (AuditLog in the app; a stub or nothing in tests) */
export interface AuditSink { add(e: AuditInput): void }

/** Append-only audit trail of admin and profile actions (rows are never updated; pruned after `keepDays`). */
export class AuditLog {
  constructor(private db: DatabaseSync) {}
  add(e: AuditInput, at = Date.now()): void {
    this.db
      .prepare('INSERT INTO audit (at, actor, actor_name, action, target, ip, ok, detail) VALUES (?,?,?,?,?,?,?,?)')
      .run(at, e.actor ?? null, e.actorName ?? null, e.action, e.target ?? null, e.ip ?? null, e.ok === false ? 0 : 1, e.detail ? JSON.stringify(e.detail) : null);
  }
  list(o: { limit?: number; before?: number; actor?: string } = {}): AuditEntry[] {
    const rows = (o.actor
      ? this.db.prepare('SELECT * FROM audit WHERE id < ? AND actor = ? ORDER BY id DESC LIMIT ?').all(o.before ?? Number.MAX_SAFE_INTEGER, o.actor, o.limit ?? 100)
      : this.db.prepare('SELECT * FROM audit WHERE id < ? ORDER BY id DESC LIMIT ?').all(o.before ?? Number.MAX_SAFE_INTEGER, o.limit ?? 100)) as Rec[];
    return rows.map((r) => ({
      id: Number(r.id), at: new Date(Number(r.at)).toISOString(), actor: str(r.actor), actorName: str(r.actor_name), action: String(r.action), target: str(r.target), ip: str(r.ip), ok: !!r.ok,
      detail: r.detail ? (JSON.parse(String(r.detail)) as Record<string, unknown>) : undefined,
    }));
  }
  prune(keepDays = 365, now = Date.now()): number {
    return Number(this.db.prepare('DELETE FROM audit WHERE at < ?').run(now - keepDays * 86_400_000).changes);
  }
}
