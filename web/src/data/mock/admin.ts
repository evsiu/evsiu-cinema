// The demo's profile administration: profiles, invites, the audit trail and the admin's 2FA, all in browser storage.
// Mirrors server/src/catalog/profiles.ts rules (names, PINs, kids limits, invite expiry / uses) so the UI behaves the same.
import { defaultAvatarFor, normalizeAvatarInput, resolveAvatarId } from '../../../../shared/avatars';
import type { AdminProfile, AuditEntry, CreatedInvite, Invite, InvitePublic, NewProfileInput, Profile, ProfileLimits, ProfilePatch, TwoFactorStatus } from '../../../../shared/types';
import { load, save } from '../store';
import { MOCK_PIN, PROFILES } from './catalog';

const KIDS_CERTS = ['G', 'TV-Y', 'TV-G', 'TV-Y7', 'PG', 'TV-PG', 'PG-13', 'TV-14'];
const DEMO_TOTP = '246810';
const DEFAULT_LIMITS: ProfileLimits = { maxStreams: 2, remoteMbps: 8, quotaDays: 7 };
const SEED_AVATARS: Record<string, string> = { 'u-edison': 'fox', 'u-guest': 'panda', 'u-kids': 'unicorn' };

interface StoredProfile extends AdminProfile {
  pin?: string;
}
interface StoredInvite extends Invite {
  code: string;
}

/** an error the UI can act on (e.g. "mfa_required" → ask for the code) */
export class CodedError extends Error {
  constructor(message: string, public code?: string, public status = 400) {
    super(message);
  }
}

const norm = (c: string) => c.toUpperCase().replace(/[^A-Z0-9]/g, '');
const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} .'_-]{0,31}$/u;

export class MockAdmin {
  private profiles: StoredProfile[] = load<StoredProfile[] | null>('profiles.v5', null) ?? PROFILES.map((p) => ({ ...p, avatar: SEED_AVATARS[p.id] ?? defaultAvatarFor(p.name), limits: p.isAdmin ? {} : { ...DEFAULT_LIMITS }, createdAt: '2026-01-04T18:00:00.000Z', pin: p.hasPin ? MOCK_PIN : undefined }));
  private invites: StoredInvite[] = load<StoredInvite[]>('invites.v5', []);
  private audit: AuditEntry[] = load<AuditEntry[]>('audit.v5', []);
  private totp: Record<string, boolean> = load<Record<string, boolean>>('totp.v5', {});
  /** 2FA verified in this browser session (per profile) */
  private verified = new Set<string>();

  private persist() {
    save('profiles.v5', this.profiles);
    save('invites.v5', this.invites);
    save('audit.v5', this.audit.slice(0, 500));
    save('totp.v5', this.totp);
  }

  log(actor: Profile | null, action: string, target?: string, ok = true, detail?: Record<string, unknown>) {
    this.audit.unshift({ id: (this.audit[0]?.id ?? 0) + 1, at: new Date().toISOString(), actor: actor?.id, actorName: actor?.name, action, target, ip: '192.168.1.24', ok, detail });
    this.persist();
  }

  list(): Profile[] {
    return this.profiles.map(({ pin, limits: _l, createdAt: _c, createdBy: _b, inviteId: _i, seerrUserId: _s, twoFactor: _t, ...p }) => (p.hasPin ? { ...p, pinLength: (pin ?? MOCK_PIN).length } : p));
  }
  find(id: string): StoredProfile | undefined {
    return this.profiles.find((p) => p.id === id);
  }
  checkPin(p: StoredProfile, pin?: string): boolean {
    return !p.hasPin || pin === (p.pin ?? MOCK_PIN);
  }

  twoFactor(me: Profile | null): TwoFactorStatus {
    const enrolled = !!(me && this.totp[me.id]);
    return { enrolled, verified: enrolled && !!me && this.verified.has(me.id), required: !!me?.isAdmin && enrolled };
  }
  enrolTotp(me: Profile, code: string): TwoFactorStatus {
    if (code.replace(/\s/g, '') !== DEMO_TOTP) {
      this.log(me, '2fa.enrol', undefined, false);
      throw new CodedError('That code didn’t match. (Demo code: 246810)');
    }
    this.totp[me.id] = true;
    this.verified.add(me.id);
    this.log(me, '2fa.enrol');
    return this.twoFactor(me);
  }
  verifyTotp(me: Profile, code: string): TwoFactorStatus {
    const ok = !!this.totp[me.id] && code.replace(/\s/g, '') === DEMO_TOTP;
    this.log(me, '2fa.verify', undefined, ok);
    if (!ok) throw new CodedError('That code didn’t match (each code works once). Demo code: 246810');
    this.verified.add(me.id);
    return this.twoFactor(me);
  }
  disableTotp(me: Profile, code: string): TwoFactorStatus {
    if (code.replace(/\s/g, '') !== DEMO_TOTP) throw new CodedError('That code didn’t match');
    delete this.totp[me.id];
    this.verified.delete(me.id);
    this.log(me, '2fa.disable');
    return this.twoFactor(me);
  }

  /** admin + 2FA step-up, like the BFF */
  requireAdmin(me: Profile | null): Profile {
    if (!me?.isAdmin) throw new CodedError('Only the admin profile can do that', undefined, 403);
    const tf = this.twoFactor(me);
    if (tf.required && !tf.verified) throw new CodedError('Enter the 6-digit code from your authenticator app.', 'mfa_required', 401);
    return me;
  }

  adminList(): AdminProfile[] {
    return this.profiles.map(({ pin: _p, ...p }) => ({ ...p, twoFactor: !!this.totp[p.id] }));
  }

  create(actor: Profile | null, input: NewProfileInput, inviteId?: string): AdminProfile {
    const name = input.name.trim().replace(/\s+/g, ' ');
    if (!NAME_RE.test(name)) throw new CodedError('Names are 1–32 letters, numbers, spaces or . \' _ -');
    if (input.pin && !/^\d{4,8}$/.test(input.pin)) throw new CodedError('A PIN is 4 to 8 digits');
    if (this.profiles.some((p) => p.name.toLowerCase() === name.toLowerCase())) throw new CodedError(`There is already a profile called ${name}`, undefined, 409);
    if (input.kidsMax && !KIDS_CERTS.includes(input.kidsMax)) throw new CodedError('Unknown kids limit');
    const avatar = input.avatar ? normalizeAvatarInput(input.avatar) : defaultAvatarFor(name);
    if (!avatar) throw new CodedError('Unknown avatar');
    const p: StoredProfile = {
      id: `u-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now().toString(36).slice(-4)}`, name, avatarSeed: name, avatar, avatarVersion: 1,
      isAdmin: false, isKids: !!input.kidsMax, maxCert: input.kidsMax ?? undefined, hasPin: !!input.pin, pin: input.pin || undefined, limits: { ...DEFAULT_LIMITS, ...input.limits },
      createdAt: new Date().toISOString(), createdBy: actor?.id ?? (inviteId ? `invite:${inviteId}` : undefined), inviteId, seerrUserId: 10 + this.profiles.length,
    };
    this.profiles.push(p);
    this.log(actor, 'profile.create', p.id, true, { name, kids: input.kidsMax ?? null, invite: inviteId });
    const { pin: _p, ...out } = p;
    return out;
  }

  update(actor: Profile, id: string, patch: ProfilePatch): AdminProfile {
    const p = this.find(id);
    if (!p) throw new CodedError('Unknown profile', undefined, 404);
    const avatar = patch.avatar !== undefined && patch.avatar !== null ? normalizeAvatarInput(patch.avatar) : undefined;
    if (patch.avatar !== undefined && patch.avatar !== null && !avatar) throw new CodedError('Unknown avatar');
    if (patch.name !== undefined) {
      const name = patch.name.trim();
      if (!NAME_RE.test(name)) throw new CodedError('Names are 1–32 letters, numbers, spaces or . \' _ -');
      if (this.profiles.some((x) => x.id !== id && x.name.toLowerCase() === name.toLowerCase())) throw new CodedError(`There is already a profile called ${name}`, undefined, 409);
      p.avatar = resolveAvatarId(p.avatar, p.name); // (kept from now on: a new name keeps the face)
      p.name = name;
    }
    if (patch.pin !== undefined) {
      if (patch.pin && !/^\d{4,8}$/.test(patch.pin)) throw new CodedError('A PIN is 4 to 8 digits');
      p.pin = patch.pin || undefined;
      p.hasPin = !!patch.pin;
    }
    // like the BFF: the avatar already shown changes nothing (an uploaded photo stays)
    if (avatar && !(avatar === resolveAvatarId(p.avatar, p.name) && (p.image || p.avatar === avatar))) {
      p.avatar = avatar;
      p.image = undefined;
      p.avatarVersion = (p.avatarVersion ?? 0) + 1;
    }
    if (patch.kidsMax !== undefined) {
      if (p.isAdmin && patch.kidsMax) throw new CodedError('The admin profile cannot be a kids profile');
      p.isKids = !!patch.kidsMax;
      p.maxCert = patch.kidsMax ?? undefined;
    }
    if (patch.limits) p.limits = { ...p.limits, ...patch.limits };
    this.log(actor, 'profile.update', id, true, { ...patch, pin: patch.pin === undefined ? undefined : patch.pin ? 'set' : 'removed' });
    const { pin: _p, ...out } = p;
    return out;
  }

  setImage(actor: Profile, id: string, dataUrl: string | null): Profile {
    const p = this.find(id);
    if (!p) throw new CodedError('Unknown profile', undefined, 404);
    p.image = dataUrl ? { kind: 'url', url: dataUrl } : undefined;
    p.avatarVersion = (p.avatarVersion ?? 0) + 1;
    this.log(actor, dataUrl ? 'profile.image.upload' : 'profile.image.remove', id);
    return this.list().find((x) => x.id === id)!;
  }

  remove(actor: Profile, id: string): StoredProfile {
    const p = this.find(id);
    if (!p) throw new CodedError('Unknown profile', undefined, 404);
    if (p.id === actor.id) throw new CodedError('You cannot delete the profile you are using');
    if (p.isAdmin) throw new CodedError('Admin profiles are deleted in Jellyfin’s dashboard, not here');
    this.profiles = this.profiles.filter((x) => x.id !== id);
    this.log(actor, 'profile.delete', id, true, { name: p.name });
    return p;
  }

  // ---------- invites ----------
  private view(i: StoredInvite): Invite {
    const { code: _c, ...v } = i;
    return { ...v, active: !i.revoked && i.uses < i.maxUses && Date.parse(i.expiresAt) > Date.now() };
  }
  createInvite(actor: Profile, o: { label?: string; hours: number; maxUses: number; kidsMax?: string | null; limits?: ProfileLimits }, baseUrl: string): CreatedInvite {
    if (!(o.hours >= 1 && o.hours <= 720)) throw new CodedError('Invites last 1 hour to 30 days');
    if (!(Number.isInteger(o.maxUses) && o.maxUses >= 1 && o.maxUses <= 20)) throw new CodedError('An invite can be used 1 to 20 times');
    const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let raw = '';
    const bytes = new Uint8Array(12);
    try {
      crypto.getRandomValues(bytes);
    } catch {
      for (let k = 0; k < 12; k++) bytes[k] = Math.floor(Math.random() * 256);
    }
    for (const b of bytes) raw += A[b % 32];
    const code = `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8)}`;
    const inv: StoredInvite = { id: Math.random().toString(16).slice(2, 14), code, label: o.label?.trim() || undefined, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + o.hours * 3600_000).toISOString(), maxUses: o.maxUses, uses: 0, revoked: false, kidsMax: o.kidsMax ?? undefined, limits: { ...DEFAULT_LIMITS, ...o.limits }, active: true };
    this.invites.unshift(inv);
    this.log(actor, 'invite.create', inv.id, true, { label: inv.label, hours: o.hours, maxUses: o.maxUses });
    return { invite: this.view(inv), code, url: `${baseUrl}invite/${code}` };
  }
  listInvites(): Invite[] {
    return this.invites.map((i) => this.view(i));
  }
  revokeInvite(actor: Profile, id: string) {
    const i = this.invites.find((x) => x.id === id);
    if (i) i.revoked = true;
    this.log(actor, 'invite.revoke', id);
  }
  inviteInfo(code: string): InvitePublic {
    const i = this.invites.find((x) => norm(x.code) === norm(code));
    const base = { serverName: 'evsiu' };
    if (!i) return { ...base, valid: false, reason: 'This invite code isn’t valid.' };
    if (i.revoked) return { ...base, valid: false, reason: 'This invite was withdrawn.' };
    if (Date.parse(i.expiresAt) <= Date.now()) return { ...base, valid: false, reason: 'This invite has expired. Ask for a new one.' };
    if (i.uses >= i.maxUses) return { ...base, valid: false, reason: 'This invite has already been used.' };
    return { ...base, valid: true, label: i.label, expiresAt: i.expiresAt, kids: !!i.kidsMax };
  }
  redeem(code: string, input: { name: string; pin?: string; avatar?: string }): AdminProfile {
    const info = this.inviteInfo(code);
    const i = this.invites.find((x) => norm(x.code) === norm(code));
    if (!info.valid || !i) {
      this.log(null, 'invite.redeem', i?.id, false, { reason: info.reason });
      throw new CodedError(info.reason ?? 'Invalid invite', undefined, 410);
    }
    const p = this.create(null, { name: input.name, pin: input.pin, avatar: input.avatar, kidsMax: i.kidsMax ?? null, limits: i.limits }, i.id);
    i.uses++;
    this.persist();
    return p;
  }

  auditLog(): AuditEntry[] {
    return this.audit;
  }
}
