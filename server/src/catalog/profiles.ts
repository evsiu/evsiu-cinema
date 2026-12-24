// Profiles = Jellyfin users. The admin profile adds, edits and deletes them from the app (Jellyfin admin API with the
// server API key), each new one is imported into Seerr (request attribution + quotas), and invite links let other
// households create their own profile without the admin typing anything.
//
// What lives where:
//   Jellyfin   name, PIN (= Jellyfin password), library access, parental rating, max sessions, remote bitrate cap,
//              user image (the avatar tile rendered to PNG — the same tile the app shows — or an uploaded picture)
//   Seerr      the matching Seerr user (import-from-jellyfin) and its request quotas
//   BFF state  avatar id + version, limits as set here, who created it and when, invite codes (hashed), the audit trail
import { randomBytes } from 'node:crypto';
import type { UserDto, UserPolicy } from '@jellyfin/sdk/lib/generated-client/models/index.js';
import { avatarEntry, isAvatarId, loadAvatarFace, setAvatarStyleLoader, defaultAvatarFor, normalizeAvatarInput, resolveAvatarId, squircleMaskSvg } from '../../../shared/avatars';
import type { AdminProfile, CreatedInvite, Invite, InvitePublic, NewProfileInput, Profile, ProfileLimits, ProfilePatch, RedeemInput } from '../../../shared/types';
import type { LedgerExport } from '../../../shared/ledger';
import type { Config } from '../config';
import type { JellyfinAdapter } from '../upstream/jellyfin';
import { profileFrom } from './map';
import type { SeerrClient } from '../upstream/seerr';
import { normalizeCode, StateDb, type InviteRow, type ProfileMeta } from '../state';
import { HttpError } from '../errors';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';

// avatar style definitions are JSON files in @dicebear/styles: the server reads them (the browser lazy-loads the same files as chunks)
const nodeRequire = createRequire(import.meta.url);
setAvatarStyleLoader(async (key) => JSON.parse(await readFile(nodeRequire.resolve(`@dicebear/styles/${key}.json`), 'utf8')));

/** Jellyfin's US parental rating scores (Localization/Ratings/us.csv: PG = 10 matches the fixtures). */
const RATING_SCORE: Record<string, number> = { G: 1, 'TV-Y': 1, 'TV-G': 1, 'TV-Y7': 7, PG: 10, 'TV-PG': 10, 'PG-13': 13, 'TV-14': 14 };
const KIDS_CERTS = Object.keys(RATING_SCORE);

export interface Actor {
  id: string;
  name: string;
  ip?: string;
}

const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} .'_-]{0,31}$/u;

function validateName(name: string): string {
  const n = name.trim().replace(/\s+/g, ' ');
  if (!NAME_RE.test(n)) throw new HttpError(400, 'Names are 1–32 letters, numbers, spaces or . \' _ -');
  return n;
}
/** profiles are open: PINs are gone, so whatever a client sends is ignored and the Jellyfin account stays without a password */
function validatePin(_pin: string | null | undefined): string | null {
  return null;
}
function validateLimits(l: ProfileLimits | undefined): ProfileLimits {
  const out: ProfileLimits = {};
  if (!l) return out;
  const int = (v: unknown, lo: number, hi: number, what: string) => {
    if (v === undefined || v === null) return undefined;
    const n = Number(v);
    if (!Number.isFinite(n) || n < lo || n > hi) throw new HttpError(400, `${what} must be between ${lo} and ${hi}`);
    return n;
  };
  out.maxStreams = int(l.maxStreams, 1, 10, 'Streams at once');
  out.remoteMbps = int(l.remoteMbps, 1, 200, 'Remote bitrate (Mbps)');
  out.movieQuota = int(l.movieQuota, 0, 100, 'Movie requests');
  out.tvQuota = int(l.tvQuota, 0, 100, 'TV requests');
  out.quotaDays = int(l.quotaDays, 1, 90, 'Quota period (days)');
  return out;
}

/** uploaded photos: at most 4 MB decoded (the route's body limit is 6 MB of base64) */
const MAX_PHOTO_BYTES = 4 * 1024 * 1024;

/** XXXX-XXXX-XXXX from a 32-letter alphabet without look-alikes: 60 bits */
function newInviteCode(): string {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const b = randomBytes(12);
  let s = '';
  for (let i = 0; i < 12; i++) s += A[b[i] % 32];
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}

/** an avatar id from a request: a catalog id (legacy ids from older apps are translated), else 400 */
function validAvatar(id: unknown): string {
  const a = normalizeAvatarInput(id);
  if (!a) throw new HttpError(400, 'Unknown avatar');
  return a;
}

export type ProfileWarn = (msg: string, detail?: Record<string, unknown>) => void;

export class ProfileAdmin {
  constructor(
    private cfg: Config,
    private jf: JellyfinAdapter,
    private seerr: SeerrClient | null,
    private state: StateDb,
    private render: (avatarId: string) => Promise<Buffer> = (id) => renderAvatarPng(id),
    private now: () => number = Date.now,
    private warn: ProfileWarn = (msg, detail) => console.warn(msg, detail ?? ''),
  ) {}

  private audit(actor: Actor | null, action: string, target: string | undefined, ok: boolean, detail?: Record<string, unknown>) {
    this.state.audit.add({ actor: actor?.id, actorName: actor?.name, action, target, ip: actor?.ip, ok, detail });
  }

  view(u: UserDto, m?: ProfileMeta): AdminProfile {
    const p = withMeta(profileFrom(u, this.cfg.kidsMaxCert), u, m);
    const pol = u.Policy;
    return {
      ...p,
      maxCert: pol?.MaxParentalRating !== undefined && pol?.MaxParentalRating !== null ? certForScore(pol.MaxParentalRating) ?? p.maxCert : p.maxCert,
      limits: {
        maxStreams: m?.maxStreams ?? (pol?.MaxActiveSessions || undefined),
        remoteMbps: m?.remoteMbps ?? (pol?.RemoteClientBitrateLimit ? Math.round(pol.RemoteClientBitrateLimit / 1e5) / 10 : undefined),
        movieQuota: m?.movieQuota, tvQuota: m?.tvQuota, quotaDays: m?.quotaDays,
      },
      createdAt: m?.createdAt ? new Date(m.createdAt).toISOString() : undefined,
      createdBy: m?.createdBy,
      inviteId: m?.inviteId,
      seerrUserId: m?.seerrUser,
      twoFactor: !!this.state.totp(p.id)?.enabled,
    };
  }

  async list(): Promise<AdminProfile[]> {
    const users = await this.jf.listUsers();
    return users.map((u) => this.view(u, this.state.meta(u.Id!)));
  }

  /** Create a Jellyfin user with library access + limits, import it into Seerr, set its picture. */
  async create(actor: Actor | null, input: NewProfileInput, via?: { inviteId?: string }): Promise<AdminProfile> {
    const name = validateName(input.name);
    const pin = validatePin(input.pin);
    const limits = { ...this.cfg.profileDefaults, ...validateLimits(input.limits) };
    const avatar = input.avatar ? validAvatar(input.avatar) : defaultAvatarFor(name);
    if (input.kidsMax && !KIDS_CERTS.includes(input.kidsMax)) throw new HttpError(400, `Kids limit must be one of ${KIDS_CERTS.join(', ')}`);
    const existing = await this.jf.listUsers();
    if (existing.some((u) => u.Name?.toLowerCase() === name.toLowerCase())) throw new HttpError(409, `There is already a profile called ${name}`);
    let user: UserDto;
    try {
      user = await this.jf.createUser(name, pin ?? '');
    } catch (e) {
      this.audit(actor, 'profile.create', name, false, { error: (e as Error).message, invite: via?.inviteId });
      throw new HttpError(502, `Jellyfin didn't create the user: ${(e as Error).message}`);
    }
    const id = user.Id!;
    // security review 2026-10: a user Jellyfin made with its default policy (no rating limit, no stream limit) must not
    // survive a failed policy write — the caller sees an error, and an invite gives its use back
    try {
      await this.applyPolicy(id, user.Policy, { kidsMax: input.kidsMax ?? null, limits });
    } catch (e) {
      await this.jf.deleteUser(id).catch(() => undefined);
      this.audit(actor, 'profile.create', name, false, { error: (e as Error).message, invite: via?.inviteId, rolledBack: true });
      throw new HttpError(502, 'Jellyfin didn’t accept the profile’s limits; nothing was created.');
    }
    const warning = await this.setAvatar(id, avatar);
    const seerrUser = await this.importSeerr(id, limits);
    const meta = this.state.setMeta(id, { avatar, hasImage: false, avatarVer: 1, ...limits, seerrUser, createdBy: actor?.id ?? (via?.inviteId ? `invite:${via.inviteId}` : undefined), createdAt: this.now(), inviteId: via?.inviteId });
    this.audit(actor, 'profile.create', id, true, { name, kids: input.kidsMax ?? null, limits, invite: via?.inviteId, seerrUser, ...(warning ? { warning } : {}) });
    const fresh = warning ? user : await this.jf.getUser(id).catch(() => user);
    const v = this.view({ ...fresh, Policy: { ...(user.Policy ?? ({} as UserPolicy)), ...policyPatch(input.kidsMax ?? null, limits) } }, meta);
    return warning ? { ...v, warning } : v;
  }

  private async applyPolicy(userId: string, current: UserPolicy | null | undefined, o: { kidsMax: string | null | undefined; limits: ProfileLimits }): Promise<void> {
    const base = current ?? (await this.jf.getUser(userId)).Policy ?? ({} as UserPolicy);
    await this.jf.updatePolicy(userId, {
      ...base,
      AuthenticationProviderId: base.AuthenticationProviderId ?? 'Jellyfin.Server.Implementations.Users.DefaultAuthenticationProvider',
      PasswordResetProviderId: base.PasswordResetProviderId ?? 'Jellyfin.Server.Implementations.Users.DefaultPasswordResetProvider',
      ...policyPatch(o.kidsMax, o.limits),
      // a limits edit on the admin profile must not take its admin rights away (policyPatch is written for the profiles it creates)
      ...(base.IsAdministrator ? { IsAdministrator: true } : {}),
    });
  }

  /** Seerr user for the new Jellyfin user, with its quotas. Seerr being down never blocks profile creation. */
  private async importSeerr(jellyfinUserId: string, limits: ProfileLimits): Promise<number | undefined> {
    if (!this.seerr) return undefined;
    try {
      const created = await this.seerr.importFromJellyfin([jellyfinUserId]);
      const u = created.find((x) => x.jellyfinUserId === jellyfinUserId) ?? created[0] ?? (await this.seerr.userByJellyfinId(jellyfinUserId));
      if (u?.id !== undefined && (limits.movieQuota !== undefined || limits.tvQuota !== undefined))
        await this.seerr.setQuotas(u.id, { movieQuotaLimit: limits.movieQuota ?? null, movieQuotaDays: limits.movieQuota !== undefined ? limits.quotaDays ?? 7 : null, tvQuotaLimit: limits.tvQuota ?? null, tvQuotaDays: limits.tvQuota !== undefined ? limits.quotaDays ?? 7 : null });
      return u?.id;
    } catch {
      return undefined;
    }
  }

  /**
   * The avatar tile → 512 px PNG → Jellyfin user image (one upload), so Jellyfin's own apps show the same picture.
   * A failure doesn't undo the change (the app shows the avatar from our state): it's logged and returned as a warning
   * the app shows.
   */
  async setAvatar(userId: string, avatar: string): Promise<string | undefined> {
    try {
      const png = await this.render(avatar);
      await this.jf.setUserImage(userId, png);
      return undefined;
    } catch (e) {
      const msg = (e as { response?: { status?: number } }).response?.status ? `Jellyfin answered ${(e as { response: { status: number } }).response.status}` : (e as Error).message;
      this.warn('profile avatar: Jellyfin user image not updated', { userId, avatar, error: msg });
      return `Saved, but Jellyfin didn’t take the new picture (${msg}). Jellyfin’s own apps still show the old one.`;
    }
  }

  /** the picture changed: every signed-in device of that profile picks it up on its next poll (GET /api/me) */
  private bumpAvatar(id: string, patch: { avatar?: string; hasImage?: boolean }) {
    return this.state.setMeta(id, { ...patch, avatarVer: (this.state.meta(id)?.avatarVer ?? 0) + 1 });
  }

  /**
   * Self-service (any profile, for itself) and the admin for another profile: name and picture only. Only what
   * changed is applied: an unchanged avatar id never replaces an uploaded photo.
   */
  async updateSelf(actor: Actor, id: string, patch: Record<string, unknown>): Promise<AdminProfile> {
    const extra = Object.keys(patch ?? {}).filter((k) => k !== 'name' && k !== 'avatar');
    if (extra.length) throw new HttpError(403, 'Only the name and the picture can be changed here');
    for (const k of ['name', 'avatar'] as const) {
      if (patch[k] != null && typeof patch[k] !== 'string') throw new HttpError(400, `${k} must be text`);
    }
    return this.update(actor, id, { name: patch.name as string | undefined, avatar: patch.avatar as string | undefined });
  }

  async update(actor: Actor, id: string, patch: ProfilePatch): Promise<AdminProfile> {
    const u = await this.jf.getUser(id).catch(() => null);
    if (!u?.Id) throw new HttpError(404, 'Unknown profile');
    // validate before anything is written
    const avatar = patch.avatar !== undefined && patch.avatar !== null ? validAvatar(patch.avatar) : undefined;
    const changes: Record<string, unknown> = {};
    const shown = resolveAvatarId(this.state.meta(id)?.avatar, u.Name ?? id);
    if (patch.name !== undefined && patch.name !== null && patch.name.trim() !== u.Name) {
      const name = validateName(patch.name);
      const all = await this.jf.listUsers();
      if (all.some((x) => x.Id !== id && x.Name?.toLowerCase() === name.toLowerCase())) throw new HttpError(409, `There is already a profile called ${name}`);
      await this.jf.updateUser(id, { ...u, Name: name });
      u.Name = name;
      changes.name = name;
    }
    if (patch.pin !== undefined) {
      await this.jf.setPassword(id, validatePin(patch.pin));
      changes.pin = patch.pin ? 'set' : 'removed';
    }
    const meta = this.state.meta(id);
    let limits = { maxStreams: meta?.maxStreams, remoteMbps: meta?.remoteMbps, movieQuota: meta?.movieQuota, tvQuota: meta?.tvQuota, quotaDays: meta?.quotaDays };
    if (patch.limits || patch.kidsMax !== undefined) {
      if (patch.kidsMax && !KIDS_CERTS.includes(patch.kidsMax)) throw new HttpError(400, `Kids limit must be one of ${KIDS_CERTS.join(', ')}`);
      if (u.Policy?.IsAdministrator && patch.kidsMax) throw new HttpError(400, 'The admin profile cannot be a kids profile');
      limits = { ...limits, ...validateLimits(patch.limits) };
      const kids = patch.kidsMax !== undefined ? patch.kidsMax : u.Policy?.MaxParentalRating !== undefined && u.Policy?.MaxParentalRating !== null ? certForScore(u.Policy.MaxParentalRating) ?? null : null;
      await this.applyPolicy(id, u.Policy, { kidsMax: kids, limits });
      u.Policy = { ...(u.Policy ?? ({} as UserPolicy)), ...policyPatch(kids, limits), ...(u.Policy?.IsAdministrator ? { IsAdministrator: true } : {}) };
      if (meta?.seerrUser !== undefined && this.seerr && patch.limits)
        await this.seerr.setQuotas(meta.seerrUser, { movieQuotaLimit: limits.movieQuota ?? null, movieQuotaDays: limits.movieQuota !== undefined ? limits.quotaDays ?? 7 : null, tvQuotaLimit: limits.tvQuota ?? null, tvQuotaDays: limits.tvQuota !== undefined ? limits.quotaDays ?? 7 : null }).catch(() => undefined);
      changes.limits = limits;
      if (patch.kidsMax !== undefined) changes.kidsMax = patch.kidsMax;
    }
    let warning: string | undefined;
    // a profile that never picked a picture shows one worked out from its name: it is kept from the first edit on, so a new name keeps the face
    const keep = isAvatarId(meta?.avatar) ? undefined : shown;
    let m = this.state.setMeta(id, { ...limits, ...(keep ? { avatar: keep } : {}) });
    if (avatar) {
      // the avatar already shown (an editor that sends every field) changes nothing — above all it keeps an uploaded
      // photo; a stored legacy id is rewritten (and its tile uploaded) when it's sent back unchanged
      const unchanged = avatar === shown && (meta?.hasImage || meta?.avatar === avatar);
      if (!unchanged) {
        warning = await this.setAvatar(id, avatar);
        m = this.bumpAvatar(id, { avatar, hasImage: false });
        changes.avatar = avatar;
      }
    }
    if (warning) changes.warning = warning;
    this.audit(actor, 'profile.update', id, true, changes);
    const fresh = changes.avatar && !warning ? await this.jf.getUser(id).catch(() => u) : u;
    const v = this.view({ ...fresh, Name: u.Name, Policy: u.Policy }, m);
    return warning ? { ...v, warning } : v;
  }

  /** an uploaded picture (already cropped to a squircle by the app): re-encoded, metadata stripped, 512×512 */
  async setImage(actor: Actor, id: string, dataUrl: string | null): Promise<AdminProfile> {
    const u = await this.jf.getUser(id).catch(() => null);
    if (!u?.Id) throw new HttpError(404, 'Unknown profile');
    if (dataUrl === null) {
      // back to the avatar: its tile replaces the photo as the Jellyfin user image (one upload, no delete needed)
      const cur = this.state.meta(id);
      const avatar = resolveAvatarId(cur?.avatar, u.Name ?? id);
      const warning = await this.setAvatar(id, avatar);
      const m = this.bumpAvatar(id, { avatar, hasImage: false });
      this.audit(actor, 'profile.image.remove', id, true, warning ? { warning } : undefined);
      const fresh = warning ? u : await this.jf.getUser(id).catch(() => u);
      const v = this.view(fresh, m);
      return warning ? { ...v, warning } : v;
    }
    const m = typeof dataUrl === 'string' ? dataUrl.match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/) : null;
    if (!m) throw new HttpError(400, 'Expected a PNG, JPEG or WebP data URL');
    const raw = Buffer.from(m[2], 'base64');
    if (raw.length > MAX_PHOTO_BYTES) throw new HttpError(413, 'Pictures are limited to 4 MB');
    const { default: sharp } = await import('sharp');
    let png: Buffer;
    try {
      // the bytes must really be a PNG / JPEG / WebP (not just labelled so): never SVG, GIF, TIFF … and never stored
      // as uploaded — decoded, rotated upright, cropped to 512 × 512 and re-encoded (metadata dropped)
      const info = await sharp(raw, { limitInputPixels: 40_000_000 }).metadata();
      if (!info.format || !['png', 'jpeg', 'webp'].includes(info.format)) throw new Error('format');
      png = await sharp(raw, { limitInputPixels: 40_000_000 }).rotate().resize(512, 512, { fit: 'cover' }).png().toBuffer();
    } catch {
      throw new HttpError(400, 'That file is not a picture we can read');
    }
    try {
      await this.jf.setUserImage(id, png);
    } catch (e) {
      this.warn('profile photo: Jellyfin user image upload failed', { userId: id, error: (e as Error).message });
      this.audit(actor, 'profile.image.upload', id, false, { error: (e as Error).message });
      throw new HttpError(502, `Jellyfin didn’t save the picture: ${(e as Error).message}`);
    }
    const meta = this.bumpAvatar(id, { hasImage: true });
    this.audit(actor, 'profile.image.upload', id, true, { bytes: raw.length });
    const fresh = await this.jf.getUser(id).catch(() => u);
    return this.view(fresh, meta);
  }

  /** Delete: export the ledger first (returned to the admin, and kept next to the nightly backups). */
  async remove(actor: Actor, id: string): Promise<LedgerExport> {
    if (id === actor.id) throw new HttpError(400, 'You cannot delete the profile you are using');
    const u = await this.jf.getUser(id).catch(() => null);
    if (!u?.Id) throw new HttpError(404, 'Unknown profile');
    if (u.Policy?.IsAdministrator) throw new HttpError(400, 'Admin profiles are deleted in Jellyfin’s dashboard, not here');
    const exp = this.state.ledger.export(id, u.Name ?? undefined);
    try {
      const { mkdirSync, writeFileSync } = await import('node:fs');
      const { join } = await import('node:path');
      mkdirSync(this.cfg.backup.dir, { recursive: true });
      writeFileSync(join(this.cfg.backup.dir, `ledger-${(u.Name ?? id).replace(/[^\w-]/g, '_')}-${id.slice(0, 8)}-${Date.now()}.json`), JSON.stringify(exp));
    } catch {
      /* the export is still returned */
    }
    const meta = this.state.meta(id);
    await this.jf.deleteUser(id);
    if (this.seerr) {
      const sid = meta?.seerrUser ?? (await this.seerr.userByJellyfinId(id).catch(() => undefined))?.id;
      if (sid !== undefined) await this.seerr.deleteUser(sid).catch(() => undefined);
    }
    this.state.ledger.deleteProfile(id);
    this.state.deleteMeta(id);
    this.audit(actor, 'profile.delete', id, true, { name: u.Name, ledgerRows: exp.rows.length });
    return exp;
  }

  // ---------- invites ----------
  inviteView(r: InviteRow): Invite {
    return {
      id: r.id, label: r.label, createdAt: new Date(r.createdAt).toISOString(), expiresAt: new Date(r.expiresAt).toISOString(), maxUses: r.maxUses, uses: r.uses, revoked: r.revoked,
      kidsMax: r.kidsMax, limits: r.limits, active: !r.revoked && r.uses < r.maxUses && r.expiresAt > this.now(),
    };
  }

  createInvite(actor: Actor, o: { label?: string; hours: number; maxUses: number; kidsMax?: string | null; limits?: ProfileLimits }): CreatedInvite {
    const hours = Number(o.hours);
    const maxUses = Number(o.maxUses);
    if (!Number.isFinite(hours) || hours < 1 || hours > 24 * 30) throw new HttpError(400, 'Invites last 1 hour to 30 days');
    if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 20) throw new HttpError(400, 'An invite can be used 1 to 20 times');
    if (o.kidsMax && !KIDS_CERTS.includes(o.kidsMax)) throw new HttpError(400, 'Unknown kids limit');
    const label = o.label ? o.label.trim().slice(0, 60) : undefined;
    const code = newInviteCode();
    const row = { id: randomBytes(6).toString('hex'), label, createdBy: actor.id, createdAt: this.now(), expiresAt: this.now() + hours * 3600_000, maxUses, kidsMax: o.kidsMax ?? undefined, limits: { ...this.cfg.profileDefaults, ...validateLimits(o.limits) } };
    this.state.addInvite(row, code);
    this.audit(actor, 'invite.create', row.id, true, { label, hours, maxUses, kids: o.kidsMax ?? null });
    const base = this.cfg.publicUrl || '';
    return { invite: this.inviteView({ ...row, uses: 0, revoked: false }), code, url: `${base}/invite/${code}` };
  }

  listInvites(): Invite[] {
    return this.state.invites().map((r) => this.inviteView(r));
  }

  revokeInvite(actor: Actor, id: string): void {
    this.state.revokeInvite(id);
    this.audit(actor, 'invite.revoke', id, true);
  }

  inviteInfo(code: string): InvitePublic {
    const r = /^[A-Z0-9]{12}$/.test(normalizeCode(code)) ? this.state.inviteByCode(code) : undefined;
    const base = { serverName: this.cfg.serverName };
    if (!r) return { ...base, valid: false, reason: 'This invite code isn’t valid.' };
    if (r.revoked) return { ...base, valid: false, reason: 'This invite was withdrawn.' };
    if (r.expiresAt <= this.now()) return { ...base, valid: false, reason: 'This invite has expired. Ask for a new one.' };
    if (r.uses >= r.maxUses) return { ...base, valid: false, reason: 'This invite has already been used.' };
    return { ...base, valid: true, label: r.label, expiresAt: new Date(r.expiresAt).toISOString(), kids: !!r.kidsMax };
  }

  /** Invitee onboarding: one use is taken atomically, given back if creating the profile fails. */
  async redeem(code: string, input: RedeemInput, ip?: string): Promise<AdminProfile> {
    const info = this.inviteInfo(code);
    const r = this.state.inviteByCode(code);
    if (!info.valid || !r) {
      this.state.audit.add({ action: 'invite.redeem', target: r?.id, ip, ok: false, detail: { reason: info.reason } });
      throw new HttpError(410, info.reason ?? 'Invalid invite');
    }
    if (!this.state.useInvite(r.id, this.now())) throw new HttpError(410, 'This invite has already been used.');
    try {
      return await this.create({ id: `invite:${r.id}`, name: 'invitee', ip }, { name: input.name, pin: input.pin, avatar: input.avatar, kidsMax: r.kidsMax ?? null, limits: r.limits }, { inviteId: r.id });
    } catch (e) {
      this.state.releaseInvite(r.id);
      throw e;
    }
  }
}

function policyPatch(kidsMax: string | null | undefined, l: ProfileLimits): Partial<UserPolicy> {
  return {
    IsAdministrator: false,
    IsDisabled: false,
    IsHidden: false,
    EnableAllFolders: true,
    EnableRemoteAccess: true,
    EnableMediaPlayback: true,
    EnableLiveTvAccess: true,
    EnableLiveTvManagement: !kidsMax,
    EnableContentDeletion: false,
    EnableContentDownloading: !kidsMax,
    EnableVideoPlaybackTranscoding: true,
    EnableAudioPlaybackTranscoding: true,
    EnablePlaybackRemuxing: true,
    MaxParentalRating: kidsMax ? RATING_SCORE[kidsMax] : null,
    MaxActiveSessions: l.maxStreams ?? 0,
    RemoteClientBitrateLimit: l.remoteMbps ? Math.round(l.remoteMbps * 1e6) : 0,
  };
}

function certForScore(score: number): string | undefined {
  // every rating the kids picker offers maps back to itself (TV-Y7 = 7 used to come back as G, and the next limits edit saved G)
  const order = ['G', 'TV-Y7', 'PG', 'PG-13', 'TV-14'];
  const hit = order.filter((c) => RATING_SCORE[c] <= score);
  return hit[hit.length - 1];
}

/** a Jellyfin user + our meta → the app's Profile (avatar — legacy ids resolved —, uploaded picture, version) */
export function withMeta(p: Profile, u: UserDto, m?: ProfileMeta): Profile {
  const tile = u.PrimaryImageTag && u.Id ? { kind: 'url' as const, url: `/api/img?src=${encodeURIComponent(`jfu:${u.Id}:${u.PrimaryImageTag}`)}` } : undefined;
  const image = m?.hasImage ? tile : undefined;
  return { ...p, avatar: resolveAvatarId(m?.avatar, p.name), image, ...(tile ? { tile } : {}), avatarVersion: m?.avatarVer ?? 0 };
}

/**
 * The avatar tile as a 512 × 512 PNG for the Jellyfin user image — the same tile the app draws: the title's poster filling a
 * rounded square, or (no poster: demo, offline, TMDB token unset) the avatar's gradient with the title's initials.
 */
export async function renderAvatarPng(avatarId: string, _poster?: unknown): Promise<Buffer> {
  const e = avatarEntry(avatarId);
  if (!e) throw new Error(`unknown avatar ${avatarId}`);
  const { default: sharp } = await import('sharp');
  const size = 512;
  const tile = await sharp(Buffer.from(await loadAvatarFace(e, size)), { density: 300 }).resize(size, size).png().toBuffer();
  return sharp(tile).composite([{ input: Buffer.from(squircleMaskSvg(size)), blend: 'dest-in' }]).png().toBuffer();
}
