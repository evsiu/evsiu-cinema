// Downloads & offline licences (shared/downloads.ts has the rules). The NAS keeps NOTHING for a download: the device pulls
// the same HLS stream a play would (cut to a chosen bitrate) and stores it itself. What lives here is the licence — who
// has which copy on which device, when it ends (unstarted window, then 48 h after the first Play), and whether it was
// revoked — so that every device of a profile sees the same list, the server can end a copy early, and the numbers are
// honest. The device enforces the same end time with no network.
import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { API } from '../../../shared/api';
import {
  DEFAULT_DOWNLOAD_QUALITY, DOWNLOAD_QUALITY, estimateBytes, expiryAfterPlay, issueExpiry, pickAfterPlayHours, pickKeepDays, policyFor, policyFromEnv, renewedExpiry, toView,
  type DownloadPolicy, type DownloadQuality, type DownloadRecord, type DownloadState, type DownloadView,
} from '../../../shared/downloads';
import { resolveClientClass, type ClientClass } from '../../../shared/quality/caps';
import type { PlaybackSession } from '../../../shared/types';
import type { LiveCatalog, Session } from './catalog';
import { HttpError } from '../errors';
import type { StateDb } from '../state';

type Row = Record<string, unknown>;

export class DownloadLedger {
  constructor(private db: StateDb['db']) {
    db.exec(`CREATE TABLE IF NOT EXISTS downloads (
      id TEXT PRIMARY KEY, profile TEXT NOT NULL, title_id TEXT NOT NULL, episode_id TEXT, kind TEXT NOT NULL, title TEXT NOT NULL, subtitle TEXT, poster TEXT,
      device_id TEXT NOT NULL, device_name TEXT NOT NULL, quality TEXT NOT NULL, issued_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
      first_played_at INTEGER, completed_at INTEGER, bytes INTEGER, duration_sec REAL, revoked_at INTEGER, state TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS downloads_profile ON downloads(profile, issued_at);`);
    // each copy's own windows (Settings › Downloads); older rows have none and live by the server policy
    const cols = new Set((db.prepare('PRAGMA table_info(downloads)').all() as Row[]).map((c) => String(c.name)));
    if (!cols.has('keep_days')) db.exec('ALTER TABLE downloads ADD COLUMN keep_days INTEGER');
    if (!cols.has('after_play_hours')) db.exec('ALTER TABLE downloads ADD COLUMN after_play_hours INTEGER');
    // the title's key in the progress ledger and the library item it was cut from: the copy shares its resume point with normal watching,
    // also after the title has left the library
    if (!cols.has('progress_key')) db.exec('ALTER TABLE downloads ADD COLUMN progress_key TEXT');
    if (!cols.has('item_id')) db.exec('ALTER TABLE downloads ADD COLUMN item_id TEXT');
  }

  private rec(r: Row): DownloadRecord {
    const n = (v: unknown) => (v === null || v === undefined ? undefined : Number(v));
    return {
      id: String(r.id), profile: String(r.profile), titleId: String(r.title_id), episodeId: r.episode_id ? String(r.episode_id) : undefined,
      kind: r.kind === 'show' ? 'show' : 'movie', title: String(r.title), subtitle: r.subtitle ? String(r.subtitle) : undefined, poster: r.poster ? String(r.poster) : undefined,
      deviceId: String(r.device_id), deviceName: String(r.device_name), quality: String(r.quality) as DownloadQuality,
      issuedAt: Number(r.issued_at), expiresAt: Number(r.expires_at), firstPlayedAt: n(r.first_played_at), completedAt: n(r.completed_at), bytes: n(r.bytes),
      durationSec: n(r.duration_sec), revokedAt: n(r.revoked_at), state: String(r.state) as DownloadState,
      keepDays: n(r.keep_days), afterPlayHours: n(r.after_play_hours),
    };
  }

  create(r: Omit<DownloadRecord, 'id' | 'state'>): DownloadRecord {
    const id = randomBytes(12).toString('hex');
    this.db.prepare(`INSERT INTO downloads (id,profile,title_id,episode_id,kind,title,subtitle,poster,device_id,device_name,quality,issued_at,expires_at,duration_sec,state,keep_days,after_play_hours)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'issued',?,?)`).run(id, r.profile, r.titleId, r.episodeId ?? null, r.kind, r.title, r.subtitle ?? null, r.poster ?? null, r.deviceId, r.deviceName, r.quality, r.issuedAt, r.expiresAt, r.durationSec ?? null, r.keepDays ?? null, r.afterPlayHours ?? null);
    return this.get(id)!;
  }
  link(id: string, progressKey: string | undefined, itemId: string | undefined): void {
    this.db.prepare('UPDATE downloads SET progress_key=COALESCE(?, progress_key), item_id=COALESCE(?, item_id) WHERE id=?').run(progressKey ?? null, itemId ?? null, id);
  }
  linkOf(id: string): { key?: string; itemId?: string } {
    const r = this.db.prepare('SELECT progress_key, item_id FROM downloads WHERE id = ?').get(id) as Row | undefined;
    return { key: r?.progress_key ? String(r.progress_key) : undefined, itemId: r?.item_id ? String(r.item_id) : undefined };
  }
  get(id: string): DownloadRecord | undefined {
    const r = this.db.prepare('SELECT * FROM downloads WHERE id = ?').get(id) as Row | undefined;
    return r ? this.rec(r) : undefined;
  }
  list(profile: string): DownloadRecord[] {
    return (this.db.prepare('SELECT * FROM downloads WHERE profile = ? ORDER BY issued_at DESC').all(profile) as Row[]).map((r) => this.rec(r));
  }
  /** copies that still count against the profile's limit */
  liveCount(profile: string, now: number): number {
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM downloads WHERE profile = ? AND revoked_at IS NULL AND expires_at > ? AND state IN ('issued','ready')").get(profile, now) as Row).n);
  }
  complete(id: string, bytes: number, now: number): void {
    this.db.prepare("UPDATE downloads SET state='ready', completed_at=?, bytes=? WHERE id=? AND revoked_at IS NULL").run(now, Math.max(0, Math.round(bytes)), id);
  }
  /** a copy the sweep gave up on (no word for 6 h) that is being carried on */
  reissue(id: string): void {
    this.db.prepare("UPDATE downloads SET state='issued' WHERE id=? AND state='failed' AND revoked_at IS NULL").run(id);
  }
  fail(id: string): void {
    this.db.prepare("UPDATE downloads SET state='failed' WHERE id=? AND state='issued'").run(id);
  }
  played(id: string, now: number, p: DownloadPolicy): DownloadRecord | undefined {
    const r = this.get(id);
    if (!r) return undefined;
    const first = r.firstPlayedAt ?? now;
    const end = expiryAfterPlay({ expiresAt: r.expiresAt, firstPlayedAt: first }, now, policyFor(r, p));
    this.db.prepare('UPDATE downloads SET first_played_at=?, expires_at=? WHERE id=?').run(first, end, id);
    return this.get(id);
  }
  renew(id: string, expiresAt: number): void {
    this.db.prepare('UPDATE downloads SET expires_at=? WHERE id=?').run(expiresAt, id);
  }
  revoke(id: string, now: number): void {
    this.db.prepare("UPDATE downloads SET revoked_at=?, state='revoked' WHERE id=? AND revoked_at IS NULL").run(now, id);
  }
  /** mark what ended, give up copies that never finished, forget old rows */
  sweep(now: number, issuedGraceMs = 6 * 3_600_000, keepMs = 14 * 86_400_000): { expired: number; failed: number; removed: number } {
    const expired = Number(this.db.prepare("UPDATE downloads SET state='expired' WHERE state IN ('issued','ready') AND revoked_at IS NULL AND expires_at <= ?").run(now).changes);
    const failed = Number(this.db.prepare("UPDATE downloads SET state='failed' WHERE state='issued' AND issued_at <= ?").run(now - issuedGraceMs).changes);
    const removed = Number(this.db.prepare("DELETE FROM downloads WHERE (state IN ('expired','revoked','failed')) AND COALESCE(revoked_at, expires_at, issued_at) <= ?").run(now - keepMs).changes);
    return { expired, failed, removed };
  }
}

export interface DownloadDeps {
  session: (req: FastifyRequest) => Session;
  tunnelBlocked: (req: FastifyRequest) => boolean;
  limit: (cls: string, who: string) => void;
  audit?: (s: Session, action: string, target: string, req: FastifyRequest) => void;
  now?: () => number;
  policy?: DownloadPolicy;
}

const clean = (v: unknown, max: number): string => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
const okPoster = (v: unknown): string | undefined => {
  const p = clean(v, 400);
  return /^(\/api\/img\?src=|https:\/\/image\.tmdb\.org\/)/.test(p) ? p : undefined;
};

export interface CreateBody {
  titleId: string;
  episodeId?: string;
  quality?: DownloadQuality;
  deviceId: string;
  deviceName?: string;
  poster?: string;
  kind?: 'movie' | 'show';
  caps?: unknown;
  clientClass?: string;
  audioLang?: string;
  /** the TV app's saver: an Original copy may be the file itself (PlayOptions.wholeFile) */
  wholeFile?: boolean;
  /** Settings › Downloads (7 / 14 / 30 days; 48 or 168 hours after the first Play) */
  keepDays?: number;
  afterPlayHours?: number;
}

export function registerDownloads(app: FastifyInstance, catalog: LiveCatalog, d: DownloadDeps): { ledger: DownloadLedger; policy: DownloadPolicy; sweepTimer: NodeJS.Timeout } {
  const ledger = new DownloadLedger(catalog.state.db);
  const policy = d.policy ?? policyFromEnv(process.env);
  const now = d.now ?? Date.now;
  const view = (r: DownloadRecord): DownloadView => {
    const key = ledger.linkOf(r.id).key;
    const resume = key ? catalog.resumeOfKey(r.profile, key) : undefined;
    return { ...toView(r, now()), ...(resume ? { resume } : {}) };
  };
  // the stream each unfinished copy is being cut from: it ends with the copy (saved, paused, removed), not when Jellyfin gives up on it
  const streams = new Map<string, string>();
  const streamStarted = (id: string, session: PlaybackSession): void => {
    endStream(id);
    if (session.playSessionId) streams.set(id, session.playSessionId);
    ledger.link(id, catalog.downloadKey(session.playSessionId), session.itemId);
  };
  const endStream = (id: string): void => {
    const p = streams.get(id);
    streams.delete(id);
    if (p) catalog.endDownloadStream(p);
  };
  // the stream a copy is cut from: the normal Play path, capped to the copy's bitrate (H.264/AAC unless the device says more)
  const cut = (s: Session, titleId: string, episodeId: string | undefined, quality: DownloadQuality, b: Pick<CreateBody, 'caps' | 'clientClass' | 'audioLang' | 'wholeFile'>, ua?: string): Promise<PlaybackSession> => {
    const q = DOWNLOAD_QUALITY[quality];
    return catalog.play(s, titleId, {
      episodeId, download: true, ...(q.uncapped ? { original: true, ...(b.wholeFile === true && b.caps ? { wholeFile: true, nativeTv: true } : {}) } : { maxBitrateMbps: q.mbps }), caps: (b.caps as never) ?? ({ h264: true, aac: true } as never),
      clientClass: resolveClientClass(b as { caps?: { cls?: ClientClass }; clientClass?: ClientClass }, ua) ?? 'chromium', audioLang: b.audioLang,
    });
  };
  const own = (req: FastifyRequest, id: string): { s: Session; r: DownloadRecord } => {
    const s = d.session(req);
    const r = ledger.get(id);
    // somebody else's copy looks exactly like no copy
    if (!r || r.profile !== s.userId) throw new HttpError(404, 'No such download');
    return { s, r };
  };

  app.get(API.downloadPolicy, async (req) => {
    d.session(req);
    return { policy, qualities: DOWNLOAD_QUALITY, defaultQuality: DEFAULT_DOWNLOAD_QUALITY };
  });

  app.get(API.downloads, async (req) => {
    const s = d.session(req);
    return { downloads: ledger.list(s.userId).map(view), policy };
  });

  app.post<{ Body: CreateBody }>(API.downloads, { bodyLimit: 16 * 1024 }, async (req) => {
    const s = d.session(req);
    d.limit('request', s.userId);
    // Kids profiles never download (the app hides the controls; this is the same rule on the server)
    if (s.profile?.isKids) throw new HttpError(403, 'Downloads aren’t available on this profile.', undefined, 'download_not_allowed');
    if (d.tunnelBlocked(req)) throw new HttpError(403, 'Downloads don’t go through the Cloudflare tunnel. Use home Wi-Fi/Ethernet or Tailscale.');
    const b = req.body ?? ({} as CreateBody);
    const quality: DownloadQuality = b.quality && b.quality in DOWNLOAD_QUALITY ? b.quality : DEFAULT_DOWNLOAD_QUALITY;
    const deviceId = clean(b.deviceId, 80);
    if (!clean(b.titleId, 200) || !deviceId) throw new HttpError(400, 'titleId and deviceId are required');
    if (ledger.liveCount(s.userId, now()) >= policy.maxPerProfile) throw new HttpError(409, `You can keep ${policy.maxPerProfile} downloads at a time. Delete one to make room.`, undefined, 'download_limit');
    // the same title already on THIS device and still valid: refuse (the device deletes it first to re-download)
    const dup = ledger.list(s.userId).find((r) => r.deviceId === deviceId && r.titleId === b.titleId && (r.episodeId ?? '') === (b.episodeId ?? '') && toView(r, now()).state !== 'expired' && toView(r, now()).state !== 'revoked' && toView(r, now()).state !== 'failed');
    if (dup) throw new HttpError(409, 'This is already downloaded on this device.', undefined, 'download_exists');
    const session = await cut(s, b.titleId, b.episodeId, quality, b, req.headers['user-agent']);
    const keepDays = pickKeepDays(b.keepDays);
    const afterPlayHours = pickAfterPlayHours(b.afterPlayHours);
    const t = now();
    const rec = ledger.create({
      profile: s.userId, titleId: b.titleId, episodeId: b.episodeId, kind: b.kind === 'show' || b.episodeId ? 'show' : 'movie',
      title: clean(session.title, 200) || 'Untitled', subtitle: session.subtitle ? clean(session.subtitle, 200) : undefined, poster: okPoster(b.poster),
      deviceId, deviceName: clean(b.deviceName, 60) || 'This device', quality, issuedAt: t, expiresAt: issueExpiry(t, policyFor({ keepDays }, policy)), durationSec: session.durationSec, keepDays, afterPlayHours,
    });
    d.audit?.(s, 'download.create', `${b.titleId}${b.episodeId ? `/${b.episodeId}` : ''}`, req);
    streamStarted(rec.id, session);
    return { download: view(rec), session, estimateBytes: estimateBytes(session.durationSec, quality) };
  });

  // a download that stopped part-way (the app was closed, the device ran out of space): a fresh stream to carry on from. The copy keeps
  // its licence and quality; the files it already holds are skipped (the same cut gives the same segment list)
  app.post<{ Params: { id: string }; Body: Pick<CreateBody, 'caps' | 'clientClass' | 'audioLang' | 'wholeFile'> }>('/api/downloads/:id/session', { bodyLimit: 16 * 1024 }, async (req) => {
    const { s, r } = own(req, req.params.id);
    d.limit('request', s.userId);
    if (isEnded(r, now())) throw new HttpError(410, 'This download has ended.', undefined, 'download_ended');
    if (r.state === 'ready') throw new HttpError(409, 'This download is already complete.', undefined, 'download_exists');
    if (d.tunnelBlocked(req)) throw new HttpError(403, 'Downloads don’t go through the Cloudflare tunnel. Use home Wi-Fi/Ethernet or Tailscale.');
    if (r.state === 'failed') ledger.reissue(r.id);
    const session = await cut(s, r.titleId, r.episodeId, r.quality, req.body ?? {}, req.headers['user-agent']);
    // removed while the stream was being made: nothing will read it
    if (ledger.get(r.id)?.revokedAt) {
      if (session.playSessionId) catalog.endDownloadStream(session.playSessionId);
      throw new HttpError(410, 'This download has ended.', undefined, 'download_ended');
    }
    streamStarted(r.id, session);
    return { download: view(ledger.get(r.id)!), session };
  });

  // paused on the device: nobody reads the stream any more, so its transcode stops (Resume asks for a fresh one)
  app.post<{ Params: { id: string } }>('/api/downloads/:id/stop', async (req, reply) => {
    endStream(own(req, req.params.id).r.id);
    return reply.code(204).send();
  });

  // where the device's copy was watched to, sent as soon as the device is online again. A copy that has ended still counts: the watching happened
  app.post<{ Params: { id: string }; Body: { positionSec?: number; durationSec?: number; at?: number; sentAt?: number; creditsAtSec?: number } }>('/api/downloads/:id/position', { bodyLimit: 4 * 1024 }, async (req) => {
    const { s, r } = own(req, req.params.id);
    const n = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
    const positionSec = n(req.body?.positionSec);
    if (positionSec === undefined) throw new HttpError(400, 'positionSec is required');
    const l = ledger.linkOf(r.id);
    const accepted = !!l.key && catalog.reportOffline(s, l.key, l.itemId ?? '', { positionSec, durationSec: n(req.body?.durationSec) ?? r.durationSec, at: n(req.body?.at), sentAt: n(req.body?.sentAt), creditsAtSec: n(req.body?.creditsAtSec) });
    return { accepted, download: view(ledger.get(r.id)!) };
  });

  app.post<{ Params: { id: string }; Body: { bytes?: number } }>('/api/downloads/:id/complete', async (req) => {
    const { r } = own(req, req.params.id);
    endStream(r.id);
    if (toView(r, now()).state === 'expired' || r.revokedAt) throw new HttpError(410, 'This download has ended.', undefined, 'download_ended');
    ledger.complete(r.id, Number(req.body?.bytes) || 0, now());
    return { download: view(ledger.get(r.id)!) };
  });

  app.post<{ Params: { id: string } }>('/api/downloads/:id/failed', async (req) => {
    const { r } = own(req, req.params.id);
    endStream(r.id);
    ledger.fail(r.id);
    return { download: view(ledger.get(r.id)!) };
  });

  // the first Play starts the short clock; later Plays change nothing
  app.post<{ Params: { id: string } }>('/api/downloads/:id/played', async (req) => {
    const { r } = own(req, req.params.id);
    if (isEnded(r, now())) throw new HttpError(410, 'This download has expired.', undefined, 'download_ended');
    return { download: view(ledger.played(r.id, now(), policy)!) };
  });

  app.post<{ Params: { id: string } }>('/api/downloads/:id/renew', async (req) => {
    const { r } = own(req, req.params.id);
    if (r.revokedAt) throw new HttpError(410, 'This download was removed — download it again.', undefined, 'download_ended');
    const end = renewedExpiry(r, now(), policyFor(r, policy));
    if (end === null) throw new HttpError(409, r.firstPlayedAt ? 'A copy you have started watching can’t be renewed — download it again.' : 'This download has already expired — download it again.', undefined, 'download_not_renewable');
    ledger.renew(r.id, end);
    return { download: view(ledger.get(r.id)!) };
  });

  app.delete<{ Params: { id: string } }>('/api/downloads/:id', async (req, reply) => {
    const { s, r } = own(req, req.params.id);
    endStream(r.id);
    ledger.revoke(r.id, now());
    d.audit?.(s, 'download.delete', r.titleId, req);
    return reply.code(204).send();
  });

  const sweepTimer = setInterval(() => {
    try {
      ledger.sweep(now());
    } catch {
      /* the next pass retries */
    }
  }, 30 * 60_000);
  sweepTimer.unref();
  app.addHook('onClose', async () => clearInterval(sweepTimer));
  return { ledger, policy, sweepTimer };
}

const isEnded = (r: DownloadRecord, t: number): boolean => !!r.revokedAt || t >= r.expiresAt;
