// Round 5 routes: progress ledger export/import, dwell hints (RAM head store), Live TV actions, profiles & invites
// (admin), keep-while-watching, audit log, 2FA. Admin routes need the admin profile and — once an authenticator is
// enrolled (or REQUIRE_ADMIN_2FA=true) — a TOTP verification within the last 12 h on this session.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import QRCode from 'qrcode';
import { API } from '../../../shared/api';
import { holdMsError } from '../../../shared/hold';
import { keepOptionsFromEnv, protectedTitles } from '../../../shared/protect';
import { resolveAvatarId } from '../../../shared/avatars';
import type { AdminProfile, Profile, ProfileLimits, ProtectedTitleView, TwoFactorStatus } from '../../../shared/types';
import type { LiveCatalog, Session } from '../catalog/catalog';
import type { Config } from '../config';
import { HttpError } from '../errors';
import type { KeepTagSync } from '../catalog/keeptag';
import type { Actor, ProfileAdmin } from '../catalog/profiles';
import type { RateLimiter } from '../security/ratelimit';
import { GUEST_HEADER, type GuestKeys } from '../security/guest';
import { newSecret, otpauthUri, SecretBox, verifyTotp, base32Encode } from '../security/totp';
import { tmdbTitleId } from '../catalog/map';
import { sharedReleaseBook } from '../arr/release-book';

export interface Round5Deps {
  session: (req: FastifyRequest) => Session;
  ip: (req: FastifyRequest) => string;
  admin: ProfileAdmin;
  keep: KeepTagSync;
  limiter: RateLimiter;
  box: SecretBox;
  /** profile list / sign-in / invites through the tunnel only behind Cloudflare Access */
  gate: (req: FastifyRequest) => void | Promise<void>;
  /** the guest entrance (security/guest.ts): a redeemed invite there hands the device its key */
  guest?: { is: (req: FastifyRequest) => boolean; keys: GuestKeys };
}

const MFA_TTL = 12 * 3600_000;

export interface Round5 {
  /** admin profile + 2FA step-up + the admin rate limit, for routes registered elsewhere (janitor.ts) */
  adminSession: (req: FastifyRequest, following?: boolean) => Session;
  limit: (cls: string, who: string) => void;
}

export function registerRound5(app: FastifyInstance, cfg: Config, catalog: LiveCatalog, d: Round5Deps): Round5 {
  const { session, ip, admin, limiter, box } = d;
  const state = catalog.state;
  const limit = (cls: string, who: string) => {
    const wait = limiter.take(cls, who);
    if (wait) throw new HttpError(429, 'Too many requests — slow down a little.', wait, 'rate_limited');
  };
  /** sign a profile out everywhere (except `keep`): sessions and their stream links */
  const revoke = (userId: string, keep?: string) => {
    for (const x of [...catalog.sessions.values()]) if (x.userId === userId && x.id !== keep) catalog.playTokens.revokeSession(x.id);
    catalog.sessions.revokeUser(userId, keep);
  };
  const actorOf = (req: FastifyRequest, s: Session): Actor => ({ id: s.userId, name: s.profile.name, ip: ip(req) });
  /** a profile's name / picture changed: every session of it (all its devices) carries the new one; they pick it up
   *  on their next GET /api/me (polled with notifications) */
  const syncSessions = (p: Profile) => {
    for (const x of [...catalog.sessions.values()])
      if (x.userId === p.id) {
        x.profile = { ...x.profile, name: p.name, avatar: p.avatar, image: p.image, avatarVersion: p.avatarVersion };
        catalog.sessions.save(x);
      }
  };

  /** Round 19: the authenticator step-up is off unless ENFORCE_2FA=true (it was too much hassle for a home server) */
  const ENFORCE_2FA = process.env.ENFORCE_2FA === 'true';
  const twoFactor = (s: Session): TwoFactorStatus => {
    const t = state.totp(s.userId);
    const enrolled = !!t?.enabled;
    return { enrolled, verified: enrolled && !!s.mfaAt && Date.now() - s.mfaAt < MFA_TTL, required: ENFORCE_2FA && s.profile.isAdmin && (enrolled || cfg.requireAdmin2fa) };
  };

  /** admin + 2FA step-up */
  /** following: a page that asks every two seconds how a job is going spends only the general allowance, or two screens on it would use up the admin's */
  const adminSession = (req: FastifyRequest, following = false): Session => {
    const s = session(req);
    if (!s.profile.isAdmin) throw new HttpError(403, 'Only the admin profile can do that');
    if (!following) limit('admin', s.userId);
    const tf = twoFactor(s);
    if (ENFORCE_2FA && cfg.requireAdmin2fa && !tf.enrolled) throw new HttpError(403, 'Set up two-factor authentication first (Settings → Security).', undefined, 'mfa_enrol');
    if (tf.required && !tf.verified) throw new HttpError(401, 'Enter the 6-digit code from your authenticator app.', undefined, 'mfa_required');
    return s;
  };

  // ---------- progress ledger ----------
  app.get(API.ledgerExport, async (req, reply) => {
    const s = session(req);
    const exp = state.ledger.export(s.userId, s.profile.name);
    state.audit.add({ actor: s.userId, actorName: s.profile.name, action: 'ledger.export', target: s.userId, ip: ip(req), ok: true, detail: { rows: exp.rows.length } });
    return reply.header('Content-Disposition', `attachment; filename="evsiu-progress-${s.profile.name.replace(/[^\w-]/g, '_')}.json"`).send(exp);
  });
  app.post<{ Body: unknown }>(API.ledgerImport, async (req) => {
    const s = session(req);
    limit('admin', s.userId);
    let r: { applied: number };
    try {
      r = state.ledger.import(s.userId, req.body);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    state.audit.add({ actor: s.userId, actorName: s.profile.name, action: 'ledger.import', target: s.userId, ip: ip(req), ok: true, detail: r });
    // items on the NAS get the imported positions in Jellyfin right away
    void catalog.tmdbIndex(true).catch(() => undefined);
    return r;
  });

  // ---------- RAM head store hint (300 ms dwell) ----------
  app.post<{ Body: { titleId: string; episodeId?: string } }>(API.hint, async (req) => {
    const s = session(req);
    limit('play', s.userId);
    return catalog.hint(s, req.body.titleId, req.body.episodeId).catch(() => ({ state: 'error' }));
  });

  // ---------- per-profile settings (durable across browsers/devices; localStorage stays the client's cache) ----------
  app.get(API.settings, async (req) => {
    const s = session(req);
    const r = state.getSettings(s.userId);
    let settings: Record<string, unknown> | null = null;
    try { settings = r ? (JSON.parse(r.json) as Record<string, unknown>) : null; } catch { settings = null; }
    // a stored hold speed that is not one of the offered ones (older / hand-edited) is dropped: the client falls back to the default
    if (settings && holdMsError(settings)) delete settings.holdMs;
    return { settings, at: r?.at ?? 0 };
  });
  app.put<{ Body: { settings?: unknown; changed?: unknown } }>(API.settings, async (req) => {
    const s = session(req);
    limit('settings', s.userId);
    const v = req.body?.settings;
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new HttpError(400, 'settings must be an object');
    const bad = holdMsError(v as Record<string, unknown>);
    if (bad) throw new HttpError(400, bad);
    // `changed` (newer clients): only those keys are written over the stored copy, so a device holding an older copy can't wipe what another
    // device changed since (favourite teams, sports switches). Without it (older clients) the copy replaces the stored one, as before.
    const ch = req.body?.changed;
    const keys = Array.isArray(ch) && ch.length <= 300 && ch.every((k) => typeof k === 'string' && k.length <= 64 && k !== '__proto__' && k !== 'constructor' && k !== 'prototype') ? (ch as string[]) : undefined;
    let out = v as Record<string, unknown>;
    if (keys) {
      const r = state.getSettings(s.userId);
      let stored: Record<string, unknown> | null = null;
      try { stored = r ? (JSON.parse(r.json) as Record<string, unknown>) : null; } catch { stored = null; }
      if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
        out = { ...stored };
        for (const k of keys) {
          if (Object.prototype.hasOwnProperty.call(v, k)) out[k] = (v as Record<string, unknown>)[k];
          else delete out[k];
        }
      }
    }
    const json = JSON.stringify(out);
    if (json.length > 64_000) throw new HttpError(413, 'settings too large');
    const at = Date.now();
    state.putSettings(s.userId, json, at);
    return keys ? { ok: true, at, settings: out } : { ok: true, at };
  });

  // ---------- Live TV ----------
  app.post<{ Body: { channelId: string; on: boolean } }>(API.liveFavorite, async (req) => {
    const s = session(req);
    await catalog.liveTv.favorite({ token: s.token, userId: s.userId }, req.body.channelId, !!req.body.on);
    return { ok: true };
  });
  app.post<{ Body: { programId: string; series?: boolean } }>(API.liveRecord, async (req) => {
    const s = session(req);
    limit('request', s.userId);
    const r = await catalog.liveTv.record({ token: s.token, userId: s.userId, isKids: s.profile.isKids }, String(req.body.programId), !!req.body.series);
    state.audit.add({ actor: s.userId, actorName: s.profile.name, action: req.body.series ? 'live.record.series' : 'live.record', target: String(req.body.programId), ip: ip(req), ok: true });
    return r;
  });
  app.delete<{ Params: { id: string }; Querystring: { series?: string } }>('/api/live/timer/:id', async (req, reply) => {
    const s = session(req);
    // security review 2026-10: kids can't manage recordings (record() already refused; cancel didn't)
    if (s.profile.isKids) throw new HttpError(403, 'Kids profiles can’t manage recordings');
    await catalog.liveTv.cancel({ token: s.token, userId: s.userId }, req.params.id, req.query.series === '1');
    return reply.code(204).send();
  });
  app.delete<{ Params: { id: string } }>('/api/live/recording/:id', async (req, reply) => {
    const s = session(req);
    if (s.profile.isKids) throw new HttpError(403, 'Kids profiles can’t manage recordings');
    await catalog.liveTv.deleteRecording({ token: s.token, userId: s.userId }, req.params.id);
    state.audit.add({ actor: s.userId, actorName: s.profile.name, action: 'live.recording.delete', target: req.params.id, ip: ip(req), ok: true });
    return reply.code(204).send();
  });
  app.get(API.liveRecordings, async (req) => {
    const s = session(req);
    return catalog.liveTv.recordings({ token: s.token, userId: s.userId, isKids: s.profile.isKids });
  });

  // ---------- profiles (admin) ----------
  app.get(API.adminProfiles, async (req) => (adminSession(req), admin.list()));
  app.post<{ Body: { name: string; pin?: string; avatar?: string; kidsMax?: string | null; limits?: ProfileLimits } }>(API.adminProfiles, async (req, reply) => {
    const s = adminSession(req);
    const p = await admin.create(actorOf(req, s), req.body);
    return reply.code(201).send(p);
  });
  app.patch<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/admin/profiles/:id', async (req) => {
    const s = adminSession(req);
    const before = req.body && 'kidsMax' in req.body ? (await admin.list().catch(() => [] as AdminProfile[])).find((x) => x.id === req.params.id) : undefined;
    const beforeName = [...catalog.sessions.values()].find((x) => x.userId === req.params.id)?.profile.name;
    const p = await admin.update(actorOf(req, s), req.params.id, req.body);
    syncSessions(p);
    const kidsChanged = !!req.body && 'kidsMax' in req.body && (!before || before.isKids !== p.isKids || (before.maxCert ?? null) !== (p.maxCert ?? null));
    // a new / removed PIN (the Jellyfin password): every other device signed in to that profile signs in again.
    // Security review 2026-10: so does a changed kids limit — sessions carry the profile as it was at sign-in, and a
    // profile just made a kids profile must not keep browsing as an adult until its session expires
    if (req.body && ('pin' in req.body || kidsChanged)) revoke(req.params.id, s.id);
    // audit fix: sessions of the edited profile used to keep the old name until they signed in again
    const renamed = typeof req.body?.name === 'string' && p.name !== beforeName;
    catalog.sessions.refreshProfile(req.params.id, { name: p.name, isKids: p.isKids, maxCert: p.maxCert }, renamed ? p.name : undefined);
    return p;
  });
  // round 11: name and picture — every profile for itself (`me` or its own id); the admin for anyone. PIN, limits and
  // kids settings stay on the admin route above.
  app.patch<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/profiles/:id', async (req) => {
    const s = session(req);
    const id = req.params.id === 'me' ? s.userId : req.params.id;
    const acting = id === s.userId ? s : adminSession(req);
    limit('admin', acting.userId);
    const p = await admin.updateSelf(actorOf(req, acting), id, req.body ?? {});
    syncSessions(p);
    return p;
  });
  // round 11: the signed-in profile as it is now — the app polls this (with notifications) so a picture changed on
  // another device shows here without signing in again
  app.get(API.me, async (req) => {
    const s = session(req);
    const m = state.meta(s.userId);
    return { ...s.profile, avatar: resolveAvatarId(m?.avatar ?? s.profile.avatar, s.profile.name), image: m && !m.hasImage ? undefined : s.profile.image, avatarVersion: m?.avatarVer ?? s.profile.avatarVersion ?? 0 };
  });
  app.delete<{ Params: { id: string } }>('/api/admin/profiles/:id', async (req) => {
    const s = adminSession(req);
    const r = await admin.remove(actorOf(req, s), req.params.id);
    revoke(req.params.id);
    return r;
  });
  // a profile picture: the admin for anyone, everyone for themselves
  app.post<{ Params: { id: string }; Body: { image: string | null } }>('/api/profiles/:id/image', { bodyLimit: 6 * 1024 * 1024 }, async (req) => {
    const s = session(req);
    const self = s.userId === req.params.id;
    const acting = self ? s : adminSession(req);
    limit('admin', acting.userId);
    const p = await admin.setImage(actorOf(req, acting), req.params.id, req.body?.image ?? null);
    syncSessions(p);
    return p;
  });

  // ---------- invites ----------
  app.get(API.adminInvites, async (req) => (adminSession(req), admin.listInvites()));
  app.post<{ Body: { label?: string; hours: number; maxUses: number; kidsMax?: string | null; limits?: ProfileLimits } }>(API.adminInvites, async (req, reply) => {
    const s = adminSession(req);
    const r = admin.createInvite(actorOf(req, s), req.body);
    // the link the admin sees points at whatever host they used (LAN name, Tailscale name or the public URL)
    if (!cfg.publicUrl) r.url = `${req.protocol}://${req.headers['x-forwarded-host'] ?? req.headers.host}/invite/${r.code}`;
    // people from outside the house open the guest entrance (Tailscale share); it lists only their own profile
    if (cfg.guestUrl) r.url = `${cfg.guestUrl}/invite/${r.code}`;
    r.qrSvg = await QRCode.toString(r.url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#14181dff', light: '#efe6d2ff' } });
    return reply.code(201).send(r);
  });
  app.delete<{ Params: { id: string } }>('/api/admin/invites/:id', async (req, reply) => {
    const s = adminSession(req);
    admin.revokeInvite(actorOf(req, s), req.params.id);
    return reply.code(204).send();
  });
  // public (no session): look up / redeem an invite — rate-limited per IP; through the tunnel only behind Access
  app.get<{ Params: { code: string } }>('/api/invite/:code', async (req) => {
    await d.gate(req);
    limit('invite', ip(req));
    return admin.inviteInfo(req.params.code);
  });
  app.post<{ Params: { code: string }; Body: { name: string; pin?: string; avatar?: string } }>('/api/invite/:code/redeem', async (req, reply) => {
    await d.gate(req);
    limit('invite', ip(req));
    const p = await admin.redeem(req.params.code, req.body ?? { name: '' }, ip(req));
    // the device key lists every invited profile this device made (several people on one laptop each redeem their own)
    const deviceKey = d.guest?.keys.issue([...d.guest.keys.profiles(req.headers[GUEST_HEADER]), p.id]);
    return reply.code(201).send(deviceKey ? { ...p, deviceKey } : p);
  });

  // ---------- keep-while-watching ----------
  const protectedView = async (): Promise<ProtectedTitleView[]> => {
    const users = new Map((await catalog.jf.listUsers().catch(() => [])).map((u) => [u.Id!, u.Name ?? 'Profile']));
    const list = protectedTitles(state.ledger.all(Date.now() - 400 * 86_400_000), { now: Date.now(), ...keepOptionsFromEnv(process.env) });
    return list.map((p) => ({
      titleId: p.db === 'tmdb' ? tmdbTitleId(p.kind === 'movie' ? 'movie' : 'tv', p.id) : undefined,
      title: p.title ?? `${p.kind === 'movie' ? 'Movie' : 'Series'} ${p.db.toUpperCase()} ${p.id}`,
      kind: p.kind, reason: p.reason, keepEpisodes: p.keepEpisodes, protectedUntil: p.protectedUntil,
      viewers: p.viewers.map((v) => ({ ...v, name: users.get(v.profile) ?? 'Removed profile' })),
    }));
  };
  app.get(API.adminProtected, async (req) => (adminSession(req), protectedView()));
  // periodic sync (KEEP_TAG_EVERY_MIN): Maintainerr runs on its own schedule, so the tag must already be there
  if (d.keep.enabled && cfg.keepTag.everyMin > 0 && process.env.NODE_ENV !== 'test') {
    const tick = async () => {
      const r = await d.keep.sync(protectedTitles(state.ledger.all(Date.now() - 400 * 86_400_000), { now: Date.now(), ...keepOptionsFromEnv(process.env) })).catch((e: Error) => ({ error: e.message }));
      if ((r as { error?: string }).error) app.log.warn({ keepSync: r }, 'keep-tag sync failed');
    };
    const first = setTimeout(() => void tick(), 60_000);
    const every = setInterval(() => void tick(), cfg.keepTag.everyMin * 60_000);
    first.unref?.();
    every.unref?.();
    app.addHook('onClose', async () => {
      clearTimeout(first);
      clearInterval(every);
    });
  }
  app.post(API.adminProtectedSync, async (req) => {
    const s = adminSession(req);
    if (!d.keep.enabled) throw new HttpError(409, 'Set RADARR_URL/RADARR_API_KEY and/or SONARR_URL/SONARR_API_KEY to sync the keep tag');
    const r = await d.keep.sync(protectedTitles(state.ledger.all(Date.now() - 400 * 86_400_000), { now: Date.now(), ...keepOptionsFromEnv(process.env) }));
    state.audit.add({ actor: s.userId, actorName: s.profile.name, action: 'keep.sync', ip: ip(req), ok: !r.error, detail: r as unknown as Record<string, unknown> });
    return r;
  });

  // ---------- audit, head store, backup ----------
  app.get<{ Querystring: { before?: string; limit?: string } }>(API.adminAudit, async (req) => {
    adminSession(req);
    return state.audit.list({ before: req.query.before ? Number(req.query.before) : undefined, limit: Math.min(500, Number(req.query.limit ?? 200)) });
  });
  // why films were refused as not out: the sources read, the date each gave, the rule that decided (arr/release-book.ts)
  app.get(API.adminReleaseChecks, async (req) => {
    adminSession(req);
    return sharedReleaseBook().view();
  });
  app.get(API.adminHeadStore, async (req) => {
    adminSession(req);
    return { headStore: catalog.heads?.snapshot() ?? null, playbackInfoCache: { size: catalog.pbCache.size, hits: catalog.pbCache.hits, misses: catalog.pbCache.misses }, writeBacks: catalog.progress.log.slice(-50) };
  });
  app.post(API.adminBackup, async (req) => {
    const s = adminSession(req);
    const path = state.backup(cfg.backup.dir, cfg.backup.keep);
    state.audit.add({ actor: s.userId, actorName: s.profile.name, action: 'state.backup', target: path, ip: ip(req), ok: true });
    return { path };
  });

  // ---------- 2FA (TOTP) for the admin profile ----------
  const pending = new Map<string, { secret: Buffer; at: number }>();
  app.get(API.twoFactor, async (req) => twoFactor(session(req)));
  app.post(API.twoFactorSetup, async (req) => {
    const s = session(req);
    if (!s.profile.isAdmin) throw new HttpError(403, 'Two-factor authentication is for the admin profile');
    limit('totp', s.userId);
    const tf = twoFactor(s);
    if (tf.enrolled && !tf.verified) throw new HttpError(401, 'Enter your current code before setting up a new authenticator.', undefined, 'mfa_required');
    const secret = newSecret();
    pending.set(s.userId, { secret, at: Date.now() });
    const uri = otpauthUri(secret, `${s.profile.name}@${cfg.serverName}`);
    const qrSvg = await QRCode.toString(uri, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#14181dff', light: '#efe6d2ff' } });
    return { secret: base32Encode(secret), uri, qrSvg };
  });
  app.post<{ Body: { code: string } }>(API.twoFactorConfirm, async (req) => {
    const s = session(req);
    limit('totp', s.userId);
    const p = pending.get(s.userId);
    if (!p || Date.now() - p.at > 10 * 60_000) throw new HttpError(410, 'Start the setup again');
    const step = verifyTotp(p.secret, String(req.body?.code ?? ''));
    if (step === null) {
      state.audit.add({ actor: s.userId, actorName: s.profile.name, action: '2fa.enrol', ip: ip(req), ok: false });
      throw new HttpError(400, 'That code didn’t match. Check the time on your phone and try the next code.');
    }
    state.setTotp(s.userId, box.seal(p.secret), true);
    state.enableTotp(s.userId, step);
    pending.delete(s.userId);
    s.mfaAt = Date.now();
    catalog.sessions.save(s);
    state.audit.add({ actor: s.userId, actorName: s.profile.name, action: '2fa.enrol', ip: ip(req), ok: true });
    return twoFactor(s);
  });
  app.post<{ Body: { code: string } }>(API.twoFactorVerify, async (req) => {
    const s = session(req);
    limit('totp', s.userId);
    const t = state.totp(s.userId);
    if (!t?.enabled) throw new HttpError(409, 'Two-factor authentication is not set up');
    const step = verifyTotp(box.open(t.secretEnc), String(req.body?.code ?? ''));
    const ok = step !== null && state.useTotpStep(s.userId, step);
    state.audit.add({ actor: s.userId, actorName: s.profile.name, action: '2fa.verify', ip: ip(req), ok });
    if (!ok) throw new HttpError(400, 'That code didn’t match (each code works once).');
    s.mfaAt = Date.now();
    catalog.sessions.save(s);
    return twoFactor(s);
  });
  app.post<{ Body: { code: string } }>(API.twoFactorDisable, async (req) => {
    const s = session(req);
    limit('totp', s.userId);
    const t = state.totp(s.userId);
    if (!t?.enabled) return twoFactor(s);
    const step = verifyTotp(box.open(t.secretEnc), String(req.body?.code ?? ''));
    if (step === null || !state.useTotpStep(s.userId, step)) throw new HttpError(400, 'That code didn’t match');
    state.clearTotp(s.userId);
    s.mfaAt = undefined;
    catalog.sessions.save(s);
    state.audit.add({ actor: s.userId, actorName: s.profile.name, action: '2fa.disable', ip: ip(req), ok: true });
    return twoFactor(s);
  });
  return { adminSession, limit };
}
