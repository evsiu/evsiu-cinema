// Durable sign-in sessions and play tokens (state DB), so an update or a container restart signs nobody out and
// a film that is playing keeps its stream link.
//
//   sessions      one row per BFF session. The row key is a SHA-256 of the session id (the id itself is a bearer
//                 credential and never touches the disk). The user's Jellyfin access token is sealed with AES-256-GCM
//                 under a key derived from the install secret (the SecretBox / PinVault pattern), AAD = the session
//                 id, so a row can only be opened by whoever presents that id, and a copied DB file without the
//                 install secret is useless. Idle expiry (SESSION_IDLE_DAYS) and revocation (logout, profile
//                 delete, password change) apply to the stored rows too.
//   play_tokens   the opaque /api/stream/<token>/… links (8 h sliding), keyed by a SHA-256 of the token, bound to
//                 a session, an item and a play session. Revoked with their session.
//
// In memory there is a write-through Map for speed; `lastSeen` / token expiry are written back at most once a minute.
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { Profile } from '../../../shared/types';

type Rec = Record<string, SQLInputValue>;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  id_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, username TEXT NOT NULL, token_enc TEXT NOT NULL, profile TEXT NOT NULL,
  device_id TEXT, seerr_user INTEGER, audio_language TEXT, created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL, mfa_at INTEGER
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS play_tokens (
  tok_hash TEXT PRIMARY KEY, sid_hash TEXT NOT NULL, sid_enc TEXT NOT NULL, item_id TEXT NOT NULL, play_session_id TEXT NOT NULL, head TEXT, exp INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS play_tokens_sid ON play_tokens(sid_hash);
`;

const sha = (s: string) => createHash('sha256').update(s).digest('base64url');
/** write `lastSeen` / expiry back at most this often (a session is touched on every API call) */
const TOUCH_WRITE_MS = 60_000;

/** The persisted part of a BFF session (catalog.ts Session has runtime-only fields on top). */
export interface StoredSession {
  id: string;
  token: string;
  userId: string;
  username: string;
  profile: Profile;
  deviceId?: string;
  seerrUserId?: number;
  audioLanguage?: string;
  createdAt?: number;
  lastSeen?: number;
  mfaAt?: number;
}

export class TokenSeal {
  private key: Buffer;
  constructor(installSecret: Buffer, info = 'jellyfin-token-v1') {
    this.key = Buffer.from(hkdfSync('sha256', installSecret, Buffer.from('evsiu-session'), Buffer.from(info), 32));
  }
  seal(plain: string, aad: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key, iv);
    c.setAAD(Buffer.from(aad));
    const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64url')).join('.');
  }
  /** throws when the AAD (session id) or the install secret don't match, or the row was tampered with */
  open(sealed: string, aad: string): string {
    const [iv, tag, enc] = sealed.split('.').map((s) => Buffer.from(s, 'base64url'));
    const d = createDecipheriv('aes-256-gcm', this.key, iv);
    d.setAAD(Buffer.from(aad));
    d.setAuthTag(tag);
    return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
  }
}

/**
 * Map-like session store (get / set / delete / values / has) backed by the state DB. `get(id)` falls back to the DB,
 * so a session made before a restart is found again; an expired row is deleted on sight.
 */
export class SessionStore<S extends StoredSession> {
  private m = new Map<string, S>();
  private written = new Map<string, number>();
  private seal: TokenSeal;
  /** turns a stored row back into a full session (runtime fields) */
  hydrate: (s: StoredSession) => S = (s) => s as S;

  constructor(private db: DatabaseSync, installSecret: Buffer, private idleMs: () => number, private now: () => number = Date.now) {
    this.db.exec(SCHEMA);
    this.seal = new TokenSeal(installSecret);
    this.prune();
  }

  get size(): number {
    return this.m.size;
  }

  has(id: string): boolean {
    return !!this.get(id);
  }

  get(id: string): S | undefined {
    if (!id) return undefined;
    const hit = this.m.get(id);
    if (hit) return hit;
    const r = this.db.prepare('SELECT * FROM sessions WHERE id_hash = ?').get(sha(id)) as Rec | undefined;
    if (!r) return undefined;
    const lastSeen = Number(r.last_seen);
    if (this.now() - lastSeen > this.idleMs()) {
      this.delete(id);
      return undefined;
    }
    let token: string;
    try {
      token = this.seal.open(String(r.token_enc), id);
    } catch {
      // sealed under another install secret (or tampered): unusable — sign in again
      this.delete(id);
      return undefined;
    }
    let profile: Profile;
    try {
      profile = JSON.parse(String(r.profile)) as Profile;
    } catch {
      this.delete(id);
      return undefined;
    }
    const s = this.hydrate({
      id, token, userId: String(r.user_id), username: String(r.username), profile,
      deviceId: r.device_id == null ? undefined : String(r.device_id),
      seerrUserId: r.seerr_user == null ? undefined : Number(r.seerr_user),
      audioLanguage: r.audio_language == null ? undefined : String(r.audio_language),
      createdAt: Number(r.created_at), lastSeen, mfaAt: r.mfa_at == null ? undefined : Number(r.mfa_at),
    });
    this.m.set(id, s);
    this.written.set(id, lastSeen);
    return s;
  }

  /** a new session (or a full re-save of one whose stored fields changed) */
  set(id: string, s: S): this {
    this.m.set(id, s);
    this.save(s);
    return this;
  }

  /** persist the stored fields of `s` (profile, Seerr id, 2FA time, …) */
  save(s: S): void {
    const now = this.now();
    s.createdAt ??= now;
    const lastSeen = s.lastSeen ?? now;
    this.db
      .prepare(`INSERT INTO sessions (id_hash, user_id, username, token_enc, profile, device_id, seerr_user, audio_language, created_at, last_seen, mfa_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id_hash) DO UPDATE SET user_id=excluded.user_id, username=excluded.username, token_enc=excluded.token_enc,
        profile=excluded.profile, device_id=excluded.device_id, seerr_user=excluded.seerr_user, audio_language=excluded.audio_language,
        last_seen=excluded.last_seen, mfa_at=excluded.mfa_at`)
      .run(sha(s.id), s.userId, s.username, this.seal.seal(s.token, s.id), JSON.stringify(s.profile), s.deviceId ?? null, s.seerrUserId ?? null, s.audioLanguage ?? null, s.createdAt, lastSeen, s.mfaAt ?? null);
    this.written.set(s.id, lastSeen);
  }

  /** a request used this session: write `lastSeen` back when the stored one is more than a minute old */
  touch(s: S): void {
    const at = s.lastSeen ?? this.now();
    if (at - (this.written.get(s.id) ?? 0) < TOUCH_WRITE_MS) return;
    this.db.prepare('UPDATE sessions SET last_seen = ? WHERE id_hash = ?').run(at, sha(s.id));
    this.written.set(s.id, at);
  }

  delete(id: string): boolean {
    const had = this.m.delete(id);
    this.written.delete(id);
    const n = Number(this.db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(sha(id)).changes);
    this.db.prepare('DELETE FROM play_tokens WHERE sid_hash = ?').run(sha(id));
    return had || n > 0;
  }

  /**
   * A profile was edited (rename, kids limit): every session of it — in memory and stored — carries the new fields,
   * so audit entries, "X is already watching" and the profile's own badge use the new name without a new sign-in.
   * A rename is also the Jellyfin user name (Seerr look-ups, SyncPlay participants). Returns the stored rows updated.
   */
  refreshProfile(userId: string, patch: Partial<Profile>, username?: string): number {
    for (const s of this.m.values()) {
      if (s.userId !== userId) continue;
      s.profile = { ...s.profile, ...patch };
      if (username) s.username = username;
    }
    const rows = this.db.prepare('SELECT id_hash, profile FROM sessions WHERE user_id = ?').all(userId) as Rec[];
    for (const r of rows) {
      let p: Profile;
      try {
        p = { ...(JSON.parse(String(r.profile)) as Profile), ...patch };
      } catch {
        continue;
      }
      if (username) this.db.prepare('UPDATE sessions SET profile = ?, username = ? WHERE id_hash = ?').run(JSON.stringify(p), username, String(r.id_hash));
      else this.db.prepare('UPDATE sessions SET profile = ? WHERE id_hash = ?').run(JSON.stringify(p), String(r.id_hash));
    }
    return rows.length;
  }

  /** every session of a profile (profile deleted, password changed), except `keep`; returns the ids revoked in memory */
  revokeUser(userId: string, keep?: string): number {
    let n = 0;
    for (const [id, s] of this.m) if (s.userId === userId && id !== keep) {
      this.m.delete(id);
      this.written.delete(id);
      n++;
    }
    const keepHash = keep ? sha(keep) : '';
    this.db.prepare('DELETE FROM play_tokens WHERE sid_hash IN (SELECT id_hash FROM sessions WHERE user_id = ? AND id_hash != ?)').run(userId, keepHash);
    n = Math.max(n, Number(this.db.prepare('DELETE FROM sessions WHERE user_id = ? AND id_hash != ?').run(userId, keepHash).changes));
    return n;
  }

  /**
   * Sessions used since this process started. Stored rows are keyed by a hash and sealed under the session id, so
   * they can only be opened when the client presents the id: after a restart, background jobs that iterate (head
   * store candidates, arr truth) see a session again on its first request.
   */
  values(): IterableIterator<S> {
    return this.m.values();
  }

  /** drop rows idle for longer than the expiry, and play tokens past their expiry */
  prune(): void {
    const now = this.now();
    this.db.prepare('DELETE FROM sessions WHERE last_seen < ?').run(now - this.idleMs());
    this.db.prepare('DELETE FROM play_tokens WHERE exp < ? OR sid_hash NOT IN (SELECT id_hash FROM sessions)').run(now);
  }
}

export interface StoredPlayToken {
  sid: string;
  itemId: string;
  playSessionId: string;
  head?: string;
  /** per-play details learned after the token was issued (audio renditions, subtitle map), JSON: a BFF restart mid-film keeps them */
  extra?: string;
}

/**
 * TokenStore-compatible play tokens (issue / get(touch) / take / revoke) that survive a restart. Runtime fields
 * (the per-play throughput estimator) are recreated by `hydrate`.
 */
export class PlayTokenStore<T extends StoredPlayToken> {
  private m = new Map<string, { v: T; exp: number; written: number }>();
  private seal: TokenSeal;
  hydrate: (t: StoredPlayToken) => T = (t) => t as T;
  /** the details a play needs from the start that a restart must keep (a live play's channel: catalog.ts playExtraOf), written with the row */
  extraOf: ((v: T) => unknown) | null = null;
  constructor(private db: DatabaseSync, installSecret: Buffer, private ttlMs: number, private now: () => number = Date.now) {
    this.db.exec(SCHEMA);
    // added 10 Dec 2026: an older state DB lacks the column (a duplicate-column error means it is there already)
    try {
      this.db.exec('ALTER TABLE play_tokens ADD COLUMN extra TEXT');
    } catch {
      /* already there */
    }
    // the row carries its session id sealed under the token (AAD = token): only the stream URL opens it
    this.seal = new TokenSeal(installSecret, 'play-token-session-v1');
  }
  issue(v: T, ttlMs = this.ttlMs): string {
    const t = randomBytes(18).toString('base64url');
    const exp = this.now() + ttlMs;
    this.m.set(t, { v, exp, written: this.now() });
    const x = this.extraOf?.(v);
    const extra = x && typeof x === 'object' && Object.keys(x).length ? this.sealExtra(x, t) : null;
    this.db.prepare('INSERT OR REPLACE INTO play_tokens (tok_hash, sid_hash, sid_enc, item_id, play_session_id, head, exp, extra) VALUES (?,?,?,?,?,?,?,?)').run(sha(t), sha(v.sid), this.seal.seal(v.sid, t), v.itemId, v.playSessionId, v.head ?? null, exp, extra);
    if (this.m.size > 5000) this.sweep();
    return t;
  }
  get(t: string, touch = false): T | undefined {
    let e = this.m.get(t);
    if (!e) {
      // after a restart: open the session id sealed under this token
      const r = this.db.prepare('SELECT * FROM play_tokens WHERE tok_hash = ?').get(sha(t)) as Rec | undefined;
      if (!r) return undefined;
      let sid: string;
      try {
        sid = this.seal.open(String(r.sid_enc), t);
      } catch {
        this.db.prepare('DELETE FROM play_tokens WHERE tok_hash = ?').run(sha(t));
        return undefined;
      }
      e = { v: this.hydrate({ sid, itemId: String(r.item_id), playSessionId: String(r.play_session_id), head: r.head == null ? undefined : String(r.head), extra: r.extra == null ? undefined : this.openExtra(String(r.extra), t) }), exp: Number(r.exp), written: Number(r.exp) - this.ttlMs };
      this.m.set(t, e);
    }
    const n = this.now();
    if (e.exp < n) {
      this.m.delete(t);
      this.db.prepare('DELETE FROM play_tokens WHERE tok_hash = ?').run(sha(t));
      return undefined;
    }
    if (touch) {
      e.exp = n + this.ttlMs;
      if (n - e.written > TOUCH_WRITE_MS) {
        e.written = n;
        this.db.prepare('UPDATE play_tokens SET exp = ? WHERE tok_hash = ?').run(e.exp, sha(t));
      }
    }
    return e.v;
  }
  /** store the per-play details learned after issue (see StoredPlayToken.extra); a token that is gone is left alone */
  persist(t: string, extra: unknown): void {
    if (!this.m.has(t)) return;
    this.db.prepare('UPDATE play_tokens SET extra = ? WHERE tok_hash = ?').run(this.sealExtra(extra, t), sha(t));
  }
  /** the extra JSON is sealed under the token like the session id (a live play's upstream URL can carry the source's own key) */
  private sealExtra(extra: unknown, t: string): string {
    return 'x1.' + this.seal.seal(JSON.stringify(extra), `extra|${t}`);
  }
  private openExtra(stored: string, t: string): string | undefined {
    if (!stored.startsWith('x1.')) return stored; // written before 15 Dec 2026: plain JSON
    try {
      return this.seal.open(stored.slice(3), `extra|${t}`);
    } catch {
      return undefined;
    }
  }
  take(t: string): T | undefined {
    const v = this.get(t);
    this.m.delete(t);
    this.db.prepare('DELETE FROM play_tokens WHERE tok_hash = ?').run(sha(t));
    return v;
  }
  revoke(pred: (v: T) => boolean): void {
    for (const [k, e] of this.m) if (pred(e.v)) {
      this.m.delete(k);
      this.db.prepare('DELETE FROM play_tokens WHERE tok_hash = ?').run(sha(k));
    }
  }
  /** called after a session's tokens are revoked (the stream proxy ends that session's responses still flowing) */
  onRevokeSession: ((sid: string) => void) | null = null;
  /** every token of a session (logout / revocation), in memory and on disk */
  revokeSession(sid: string): void {
    this.revoke((v) => v.sid === sid);
    this.db.prepare('DELETE FROM play_tokens WHERE sid_hash = ?').run(sha(sid));
    this.onRevokeSession?.(sid);
  }
  sweep(): void {
    const n = this.now();
    for (const [k, e] of this.m) if (e.exp < n) this.m.delete(k);
    this.db.prepare('DELETE FROM play_tokens WHERE exp < ?').run(n);
  }
}
