// Alexa voice control (docs/alexa.md). Off unless ALEXA_ENABLED=1 AND the skill id, the account-linking client id/secret and
// the link passphrase are all set; until then no /alexa route exists (404) and /api/alexa/status says what is missing.
//
// What this is: a CUSTOM Alexa skill ("Alexa, ask evsiu Media to play Severance season 2 episode 3") hosted on this server
// as an HTTPS web service, with OAuth account linking to a profile. The skill resolves the spoken title for that profile
// and queues a "play" command; the TV app (WebView shell) polls GET /api/voice/pending and starts playback. It is NOT the
// Fire TV Video Skill API (closed to new partners) and does not appear in Fire TV universal search.
//
//   POST /alexa/skill        Alexa -> us. Signature, timestamp and skill id verified (alexa-verify.ts), rate limited, replay-checked.
//   GET|POST /alexa/link     OAuth authorize page (opened by the Alexa app): link passphrase + profile name (+ PIN) -> code
//   POST /alexa/token        OAuth token endpoint (authorization_code + refresh_token); only a SHA-256 of each token is stored
//   GET  /api/voice/resolve  (signed-in) what a phrase would play for this profile; used by the /voice route and diagnostics
//   GET  /api/voice/pending  (signed-in) commands queued for this profile, consumed once
//   GET  /api/alexa/status   (signed-in) configuration and link state; DELETE /api/alexa/link unlinks this profile
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TitleSummary } from '../../../shared/types';
import { chooseFrom, normalizeTitle, parseSpoken, pickTitle, spokenName, type Candidate, type SpokenRequest } from '../../../shared/voice-match';
import { makeVerifier, type AlexaEnvelope } from './alexa-verify';
import type { LiveCatalog, Session } from '../catalog/catalog';
import type { Config } from '../config';
import { HttpError } from '../errors';
import { RateLimiter } from '../security/ratelimit';

// ---------------------------------------------------------------- configuration

export interface AlexaConfig {
  /** ALEXA_ENABLED asked for it */
  requested: boolean;
  /** requested and fully configured */
  enabled: boolean;
  missing: string[];
  skillId: string;
  clientId: string;
  clientSecret: string;
  passphrase: string;
  /** exact redirect URIs (ALEXA_REDIRECT_URIS, comma separated) — else the three documented Alexa hosts are accepted */
  redirectUris: string[];
  allowKids: boolean;
}

const ALEXA_REDIRECT = /^https:\/\/(?:pitangui\.amazon\.com|layla\.amazon\.com|alexa\.amazon\.co\.jp)\/api\/skill\/link\/[A-Za-z0-9]{6,40}$/;

export function alexaConfigFromEnv(env: NodeJS.ProcessEnv = process.env): AlexaConfig {
  const requested = /^(1|true|on|yes)$/i.test(env.ALEXA_ENABLED ?? '');
  const c: AlexaConfig = {
    requested,
    enabled: false,
    missing: [],
    skillId: (env.ALEXA_SKILL_ID ?? '').trim(),
    clientId: (env.ALEXA_CLIENT_ID ?? '').trim(),
    clientSecret: env.ALEXA_CLIENT_SECRET ?? '',
    passphrase: env.ALEXA_LINK_PASSPHRASE ?? '',
    redirectUris: (env.ALEXA_REDIRECT_URIS ?? '').split(',').map((x) => x.trim()).filter(Boolean),
    allowKids: /^(1|true|on|yes)$/i.test(env.ALEXA_ALLOW_KIDS ?? ''),
  };
  if (requested) {
    if (!/^amzn1\.ask\.skill\.[0-9a-f-]{20,}$/i.test(c.skillId)) c.missing.push('ALEXA_SKILL_ID (amzn1.ask.skill.…)');
    if (c.clientId.length < 8) c.missing.push('ALEXA_CLIENT_ID');
    if (c.clientSecret.length < 16) c.missing.push('ALEXA_CLIENT_SECRET (16+ characters)');
    if (c.passphrase.length < 8) c.missing.push('ALEXA_LINK_PASSPHRASE (8+ characters)');
    c.enabled = c.missing.length === 0;
  }
  return c;
}

// ---------------------------------------------------------------- tokens and codes

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const same = (a: string, b: string) => {
  const x = createHash('sha256').update(a).digest();
  const y = createHash('sha256').update(b).digest();
  return timingSafeEqual(x, y);
};
const ACCESS_TTL_SEC = 3600;
const REFRESH_TTL_MS = 365 * 86_400_000;
const CODE_TTL_MS = 5 * 60_000;
export const COMMAND_TTL_MS = 2 * 60_000;

export class AlexaLinks {
  private codes = new Map<string, { profile: string; redirect: string; exp: number }>();
  constructor(private db: DatabaseSync, private now: () => number = Date.now) {
    db.exec('CREATE TABLE IF NOT EXISTS alexa_tokens (hash TEXT PRIMARY KEY, kind TEXT NOT NULL, profile TEXT NOT NULL, exp INTEGER NOT NULL, created INTEGER NOT NULL);');
    db.exec('CREATE INDEX IF NOT EXISTS alexa_tokens_profile ON alexa_tokens(profile);');
  }
  newCode(profile: string, redirect: string): string {
    const code = randomBytes(24).toString('base64url');
    this.codes.set(sha(code), { profile, redirect, exp: this.now() + CODE_TTL_MS });
    if (this.codes.size > 200) for (const [k, v] of this.codes) if (v.exp < this.now()) this.codes.delete(k);
    return code;
  }
  /** one use */
  redeem(code: string, redirect: string): string | null {
    const k = sha(code);
    const c = this.codes.get(k);
    this.codes.delete(k);
    if (!c || c.exp < this.now() || c.redirect !== redirect) return null;
    return c.profile;
  }
  issue(profile: string, keepRefresh?: string): { access: string; refresh: string; expiresIn: number } {
    const n = this.now();
    const access = randomBytes(32).toString('base64url');
    const refresh = keepRefresh ?? randomBytes(32).toString('base64url');
    const ins = this.db.prepare('INSERT OR REPLACE INTO alexa_tokens (hash, kind, profile, exp, created) VALUES (?, ?, ?, ?, ?)');
    ins.run(sha(access), 'access', profile, n + ACCESS_TTL_SEC * 1000, n);
    if (!keepRefresh) ins.run(sha(refresh), 'refresh', profile, n + REFRESH_TTL_MS, n);
    this.db.prepare("DELETE FROM alexa_tokens WHERE kind = 'access' AND exp < ?").run(n);
    return { access, refresh, expiresIn: ACCESS_TTL_SEC };
  }
  profileOf(token: string, kind: 'access' | 'refresh'): string | null {
    const r = this.db.prepare('SELECT profile, exp FROM alexa_tokens WHERE hash = ? AND kind = ?').get(sha(token), kind) as { profile: string; exp: number } | undefined;
    return r && r.exp > this.now() ? r.profile : null;
  }
  unlink(profile: string): number {
    return Number(this.db.prepare('DELETE FROM alexa_tokens WHERE profile = ?').run(profile).changes);
  }
  linked(profile: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM alexa_tokens WHERE profile = ? AND kind = 'refresh' AND exp > ?").get(profile, this.now());
  }
  count(): number {
    return Number((this.db.prepare("SELECT COUNT(DISTINCT profile) AS n FROM alexa_tokens WHERE kind = 'refresh' AND exp > ?").get(this.now()) as { n: number }).n);
  }
}

// ---------------------------------------------------------------- the command queue the TV app drains

export interface VoiceCommand {
  id: string;
  at: number;
  mode: 'play' | 'resume' | 'next';
  titleId?: string;
  kind?: 'movie' | 'show';
  title?: string;
  episodeId?: string;
  season?: number;
  episode?: number;
  /** what the speaker said, for the on-screen toast */
  heard?: string;
}

export class VoiceQueue {
  private q = new Map<string, VoiceCommand[]>();
  private polled = new Map<string, number>();
  constructor(private now: () => number = Date.now) {}
  push(profile: string, c: Omit<VoiceCommand, 'id' | 'at'>): VoiceCommand {
    const cmd: VoiceCommand = { ...c, id: randomBytes(6).toString('hex'), at: this.now() };
    const list = (this.q.get(profile) ?? []).filter((x) => this.now() - x.at < COMMAND_TTL_MS);
    list.push(cmd);
    this.q.set(profile, list.slice(-5));
    return cmd;
  }
  /** the TV asks: hand over the fresh commands once */
  take(profile: string): VoiceCommand[] {
    this.polled.set(profile, this.now());
    const fresh = (this.q.get(profile) ?? []).filter((x) => this.now() - x.at < COMMAND_TTL_MS);
    this.q.delete(profile);
    return fresh;
  }
  /** a TV polled this profile's queue in the last `ms` */
  listening(profile: string, ms = 20_000): boolean {
    return this.now() - (this.polled.get(profile) ?? 0) < ms;
  }
}

// ---------------------------------------------------------------- resolving a phrase

export interface Resolution {
  request: SpokenRequest;
  decision: 'play' | 'ambiguous' | 'none' | 'resume' | 'next';
  best?: { id: string; kind: 'movie' | 'show'; title: string; year?: number };
  alternatives: { id: string; kind: 'movie' | 'show'; title: string; year?: number }[];
  episodeId?: string;
  /** a season/episode that this title doesn't have */
  problem?: string;
}

const asCandidate = (t: TitleSummary): Candidate => ({ id: t.id, kind: t.kind, title: t.title, year: t.year || undefined, popularity: t.popularity, ready: t.availability.state === 'ready' || t.availability.state === 'partial' });
type Pending = { id: string; kind: 'movie' | 'show'; title: string; year?: number };
const brief = (c: Candidate) => ({ id: c.id, kind: c.kind, title: c.title, year: c.year });

export async function resolvePhrase(catalog: Pick<LiveCatalog, 'search' | 'title'>, s: Session, phrase: string): Promise<Resolution> {
  const request = parseSpoken(phrase.slice(0, 200));
  if (!request.title) return { request, decision: request.mode === 'next' ? 'next' : 'resume', alternatives: [] };
  const found = await catalog.search(s, request.title);
  // the search puts its best hit in `top` and leaves it out of the lists
  const top = found.top?.type === 'title' ? [found.top.title] : [];
  const seen = new Set<string>();
  const cands = [...top, ...found.movies, ...found.shows].filter((t) => !seen.has(t.id) && !!seen.add(t.id)).map(asCandidate);
  const pick = pickTitle(request, cands);
  if (!pick.best || pick.decision === 'none') return { request, decision: 'none', alternatives: [] };
  const best = brief(pick.best.item);
  const alternatives = pick.alternatives.map((a) => brief(a.item));
  if (pick.decision === 'ambiguous') return { request, decision: 'ambiguous', best, alternatives: [best, ...alternatives].slice(0, 3) };
  return withEpisode(catalog, s, { request, decision: request.mode === 'next' ? 'next' : request.mode === 'resume' ? 'resume' : 'play', best, alternatives });
}

/** season/episode phrases against the real title page, so "season 9" of a 2-season show is answered, not played */
async function withEpisode(catalog: Pick<LiveCatalog, 'title'>, s: Session, r: Resolution): Promise<Resolution> {
  const { season, episode } = r.request;
  if (!r.best || r.best.kind !== 'show' || (season === undefined && episode === undefined)) return r;
  try {
    const t = await catalog.title(s, 'show', r.best.id);
    const seasons = t.seasons ?? [];
    if (!seasons.length) return r;
    const sn = season ?? 1;
    const se = seasons.find((x) => x.number === sn);
    if (!se) return { ...r, problem: `${r.best.title} has ${seasons.length === 1 ? 'one season' : `${seasons.length} seasons`}, not ${sn}.` };
    if (episode === undefined) return { ...r, request: { ...r.request, mode: 'play' }, episodeId: se.episodes[0]?.id };
    const ep = se.episodes.find((x) => x.number === episode);
    if (!ep) return { ...r, problem: `Season ${sn} of ${r.best.title} has ${se.episodes.length} episodes, not ${episode}.` };
    return { ...r, episodeId: ep.id };
  } catch {
    return r; // the title page is slow: play anyway, the player reports a missing episode itself
  }
}

// ---------------------------------------------------------------- the skill's answers

interface AlexaResponse {
  version: '1.0';
  sessionAttributes?: Record<string, unknown>;
  response: {
    outputSpeech?: { type: 'PlainText'; text: string };
    reprompt?: { outputSpeech: { type: 'PlainText'; text: string } };
    card?: { type: 'LinkAccount' } | { type: 'Simple'; title: string; content: string };
    shouldEndSession?: boolean;
  };
}
const say = (text: string, o: { end?: boolean; reprompt?: string; attrs?: Record<string, unknown>; card?: AlexaResponse['response']['card'] } = {}): AlexaResponse => ({
  version: '1.0',
  ...(o.attrs ? { sessionAttributes: o.attrs } : {}),
  response: { outputSpeech: { type: 'PlainText', text }, ...(o.reprompt ? { reprompt: { outputSpeech: { type: 'PlainText', text: o.reprompt } } } : {}), ...(o.card ? { card: o.card } : {}), shouldEndSession: o.end ?? true },
});
const linkAccount = () => say('To use evsiu Media, link your account in the Alexa app. I sent a card there.', { card: { type: 'LinkAccount' } });

export interface AlexaDeps {
  session: (req: FastifyRequest) => Session;
  ip: (req: FastifyRequest) => string;
  fetchImpl: typeof fetch;
  /** tests: verify differently */
  verify?: ReturnType<typeof makeVerifier>;
  now?: () => number;
}

export interface AlexaStatus {
  enabled: boolean;
  requested: boolean;
  missing: string[];
  endpoint?: string;
  linkUrl?: string;
  tokenUrl?: string;
  publicHttps: boolean;
  linked: boolean;
  linkedProfiles?: number;
  tvListening: boolean;
  last?: { at: number; type: string; intent?: string; result: string };
}

export function registerAlexa(app: FastifyInstance, cfg: Config, catalog: LiveCatalog, deps: AlexaDeps, ac: AlexaConfig = alexaConfigFromEnv()): { queue: VoiceQueue; links: AlexaLinks; config: AlexaConfig } {
  const now = deps.now ?? Date.now;
  const links = new AlexaLinks(catalog.state.db, now);
  const queue = new VoiceQueue(now);
  const limiter = new RateLimiter({ skill: { perMinute: 120, burst: 40 }, link: { perMinute: 6, burst: 8 }, token: { perMinute: 30, burst: 20 } }, now);
  const seen = new Map<string, number>();
  let last: AlexaStatus['last'];
  const publicHttps = cfg.publicUrl.startsWith('https://');

  // ---- signed-in helpers (always registered; the queue is simply empty while Alexa is off)
  app.get<{ Querystring: { q?: string } }>('/api/voice/resolve', async (req) => {
    const s = deps.session(req);
    const q = String(req.query.q ?? '').trim();
    if (!q) throw new HttpError(400, 'Expected ?q=<what was said>');
    return resolvePhrase(catalog, s, q);
  });
  app.get('/api/voice/pending', async (req, reply) => {
    const s = deps.session(req);
    reply.header('cache-control', 'no-store');
    // `enabled`: while Alexa is off nothing can be queued, so the TV polls every 5 minutes instead of every 4 s (VoiceBridge)
    return { commands: queue.take(s.userId), enabled: ac.enabled };
  });
  app.get('/api/alexa/status', async (req): Promise<AlexaStatus> => {
    const s = deps.session(req);
    return {
      enabled: ac.enabled, requested: ac.requested, missing: ac.missing, publicHttps,
      ...(ac.enabled ? { endpoint: `${cfg.publicUrl}/alexa/skill`, linkUrl: `${cfg.publicUrl}/alexa/link`, tokenUrl: `${cfg.publicUrl}/alexa/token` } : {}),
      linked: ac.enabled && links.linked(s.userId),
      ...(s.profile.isAdmin && ac.enabled ? { linkedProfiles: links.count() } : {}),
      tvListening: queue.listening(s.userId),
      ...(last && s.profile.isAdmin ? { last } : {}),
    };
  });
  app.delete('/api/alexa/link', async (req) => {
    const s = deps.session(req);
    const n = ac.enabled ? links.unlink(s.userId) : 0;
    catalog.state.audit.add({ actor: s.userId, actorName: s.profile.name, action: 'alexa.unlink', ok: true, detail: { tokens: n } });
    return { ok: true, removed: n };
  });

  if (!ac.enabled) {
    if (ac.requested) app.log.warn(`ALEXA_ENABLED is set but ${ac.missing.join(', ')} ${ac.missing.length > 1 ? 'are' : 'is'} missing: the Alexa endpoints stay off`);
    return { queue, links, config: ac };
  }

  const verify = deps.verify ?? makeVerifier({ skillId: ac.skillId }, deps.fetchImpl);

  /** the profile's signed-in session: reuse a live one, else sign in (profiles are open) */
  async function sessionFor(profile: string): Promise<Session | null> {
    const idle = cfg.sessionIdleDays * 86_400_000;
    const live = [...catalog.sessions.values()].filter((x) => x.userId === profile && now() - (x.lastSeen ?? 0) < idle).sort((a, b) => (b.lastSeen ?? 0) - (a.lastSeen ?? 0))[0];
    if (live) return live;
    try {
      return await catalog.login(profile, '');
    } catch {
      return null;
    }
  }

  async function onIntent(env: AlexaEnvelope, profile: string): Promise<AlexaResponse> {
    const intent = env.request?.intent?.name ?? '';
    const slots = env.request?.intent?.slots ?? {};
    const attrs = (env.session?.attributes ?? {}) as { pending?: Pending[]; phrase?: string };
    if (intent === 'AMAZON.StopIntent' || intent === 'AMAZON.CancelIntent' || intent === 'AMAZON.NavigateHomeIntent') return say('Okay.');
    if (intent === 'AMAZON.HelpIntent') return say('Say, play, then a title. For example, play Severance season 2 episode 3, or continue watching.', { end: false, reprompt: 'What would you like to watch?' });
    const s = await sessionFor(profile);
    if (!s) return say('I could not sign in to evsiu Media. Open the app on your TV once and try again.');
    let phrase = '';
    let chosen: Pending | undefined;
    if (intent === 'ChooseIntent' && attrs.pending?.length) {
      const idx = chooseFrom(attrs.pending, slots.choice?.value ?? '');
      if (idx < 0) return say(`Sorry, which one? ${attrs.pending.map((p, i) => `${i + 1}, ${spokenName(p)}`).join('. ')}`, { end: false, attrs: env.session?.attributes, reprompt: 'Say, the first one, or the second one.' });
      chosen = attrs.pending[idx];
      phrase = attrs.phrase ?? chosen?.title ?? '';
    } else if (intent === 'PlayTitleIntent') phrase = slots.query?.value ?? '';
    else if (intent === 'ContinueIntent') phrase = 'resume';
    else if (intent === 'NextEpisodeIntent') phrase = `next episode ${slots.query?.value ?? ''}`;
    else if (intent === 'AMAZON.FallbackIntent') return say('Sorry, I did not get that. Say, play, then a title.', { end: false, reprompt: 'What would you like to watch?' });
    else return say('Sorry, I can only play titles. Say, play, then a title.', { end: false, reprompt: 'What would you like to watch?' });
    if (!phrase.trim() && !chosen) return say('What would you like to watch?', { end: false, reprompt: 'Say, play, then a title.' });

    const r = chosen ? await resolveChosen(catalog, s, phrase, chosen) : await resolvePhrase(catalog, s, phrase);
    const heard = phrase.slice(0, 120);
    const tv = queue.listening(profile);
    const tail = tv ? '' : ' If the app is not open on your TV, open evsiu Media there.';
    if (r.problem) return say(r.problem);
    if (r.decision === 'none') return say(`I could not find ${r.request.title || 'that'} in evsiu Media.`);
    if (r.decision === 'ambiguous') {
      const alts = r.alternatives.slice(0, 3);
      return say(`Which one? ${alts.map((p, i) => `${i + 1}, ${spokenName(p)}`).join('. ')}`, { end: false, attrs: { pending: alts, phrase }, reprompt: 'Say, the first one, or the second one.' });
    }
    if (r.decision === 'resume' || r.decision === 'next') {
      queue.push(profile, { mode: r.decision, titleId: r.best?.id, kind: r.best?.kind, title: r.best?.title, heard });
      return say(r.best ? `${r.decision === 'next' ? 'Next episode of' : 'Resuming'} ${r.best.title}.${tail}` : `${r.decision === 'next' ? 'Playing your next episode' : 'Resuming'}.${tail}`);
    }
    const best = r.best!;
    queue.push(profile, { mode: 'play', titleId: best.id, kind: best.kind, title: best.title, episodeId: r.episodeId, season: r.request.season, episode: r.request.episode, heard });
    const where = r.request.season !== undefined ? ` season ${r.request.season}${r.request.episode !== undefined ? ` episode ${r.request.episode}` : ''}` : '';
    return say(`Playing ${best.title}${where}.${tail}`);
  }

  // ---- the skill endpoint: raw JSON body (the signature is over the exact bytes), own form parser for /alexa/token
  void app.register(async (a) => {
    a.removeAllContentTypeParsers();
    a.addContentTypeParser('application/json', { parseAs: 'buffer', bodyLimit: 64 * 1024 }, (_req, body, done) => done(null, body));
    a.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 8 * 1024 }, (_req, body, done) => {
      try {
        done(null, Object.fromEntries(new URLSearchParams(body as string)));
      } catch (e) {
        done(e as Error);
      }
    });

    a.post('/alexa/skill', async (req, reply) => {
      const wait = limiter.take('skill', 'all');
      if (wait) return reply.code(429).header('Retry-After', String(wait)).send({ error: 'slow down' });
      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const v = await verify(req.headers, raw);
      if (!v.ok) {
        app.log.warn(`alexa: refused a request (${v.reason}) from ${deps.ip(req)}`);
        last = { at: now(), type: 'refused', result: v.reason };
        return reply.code(400).send({ error: 'bad request' });
      }
      const env = v.body;
      const rid = env.request?.requestId ?? '';
      if (rid) {
        if (seen.has(rid)) return reply.code(400).send({ error: 'replay' });
        seen.set(rid, now());
        if (seen.size > 500) for (const [k, t] of seen) if (now() - t > 300_000) seen.delete(k);
      }
      const type = env.request?.type ?? '';
      let res: AlexaResponse;
      try {
        if (type === 'SessionEndedRequest') {
          last = { at: now(), type, result: 'ok' };
          return reply.send({ version: '1.0', response: {} });
        }
        const token = env.session?.user?.accessToken ?? env.context?.System?.user?.accessToken;
        const profile = token ? links.profileOf(token, 'access') : null;
        if (!profile) res = linkAccount();
        else if (type === 'LaunchRequest') res = say('evsiu Media. What would you like to watch?', { end: false, reprompt: 'Say, play, then a title.' });
        else if (type === 'IntentRequest') res = await onIntent(env, profile);
        else res = say('Sorry, I cannot do that.');
        last = { at: now(), type, intent: env.request?.intent?.name, result: profile ? 'ok' : 'not linked' };
      } catch (e) {
        app.log.error(e, 'alexa: handler failed');
        last = { at: now(), type, intent: env.request?.intent?.name, result: 'error' };
        res = say('Something went wrong in evsiu Media. Try again in a moment.');
      }
      return reply.header('cache-control', 'no-store').send(res);
    });

    // ---- account linking: authorization page
    const redirectOk = (u: string) => (ac.redirectUris.length ? ac.redirectUris.includes(u) : ALEXA_REDIRECT.test(u));
    const checkAuthParams = (q: Record<string, string | undefined>) => {
      if (!q.client_id || !same(q.client_id, ac.clientId)) throw new HttpError(400, 'Unknown client');
      if (q.response_type !== 'code') throw new HttpError(400, 'Only response_type=code is supported');
      if (!q.redirect_uri || !redirectOk(q.redirect_uri)) throw new HttpError(400, 'Redirect address not allowed');
      if (!q.state || q.state.length > 600) throw new HttpError(400, 'Missing state');
    };
    const page = (reply: FastifyReply, q: Record<string, string | undefined>, message = '') =>
      reply.code(message ? 400 : 200).header('content-type', 'text/html; charset=utf-8').header('cache-control', 'no-store').header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'")
        .send(linkPage({ client_id: q.client_id!, redirect_uri: q.redirect_uri!, state: q.state!, response_type: 'code', scope: q.scope ?? '' }, message));

    a.get('/alexa/link', async (req, reply) => {
      checkAuthParams(req.query as Record<string, string | undefined>);
      return page(reply, req.query as Record<string, string | undefined>);
    });
    a.post('/alexa/link', async (req, reply) => {
      const b = (req.body ?? {}) as Record<string, string | undefined>;
      checkAuthParams(b);
      const wait = limiter.take('link', deps.ip(req));
      if (wait) return reply.code(429).header('Retry-After', String(wait)).send({ error: 'Too many attempts. Wait a minute.' });
      if (!b.passphrase || !same(b.passphrase, ac.passphrase)) {
        catalog.state.audit.add({ action: 'alexa.link', ip: deps.ip(req), ok: false, detail: { reason: 'passphrase' } });
        return page(reply, b, 'That passphrase is not right.');
      }
      const want = normalizeTitle(b.profile ?? '');
      const p = (await catalog.profiles()).find((x) => normalizeTitle(x.name) === want);
      if (!p || (p.isKids && !ac.allowKids)) return page(reply, b, 'No profile with that name can be linked.');
      if (p.hasPin) {
        try {
          const probe = await catalog.login(p.id, b.pin ?? '');
          catalog.sessions.delete(probe.id);
        } catch {
          catalog.state.audit.add({ action: 'alexa.link', target: p.id, ip: deps.ip(req), ok: false, detail: { reason: 'pin' } });
          return page(reply, b, 'Wrong PIN.');
        }
      }
      const code = links.newCode(p.id, b.redirect_uri!);
      catalog.state.audit.add({ actor: p.id, actorName: p.name, action: 'alexa.link', ip: deps.ip(req), ok: true });
      const to = new URL(b.redirect_uri!);
      to.searchParams.set('state', b.state!);
      to.searchParams.set('code', code);
      return reply.header('cache-control', 'no-store').redirect(to.toString(), 302);
    });

    // ---- token endpoint
    a.post('/alexa/token', async (req, reply) => {
      reply.header('cache-control', 'no-store').header('pragma', 'no-cache');
      const wait = limiter.take('token', deps.ip(req));
      if (wait) return reply.code(429).header('Retry-After', String(wait)).send({ error: 'invalid_request' });
      const b = (req.body ?? {}) as Record<string, string | undefined>;
      let id = b.client_id;
      let secret = b.client_secret;
      const basic = /^Basic (.+)$/.exec(String(req.headers.authorization ?? ''));
      if (basic) {
        const [i, ...rest] = Buffer.from(basic[1]!, 'base64').toString('utf8').split(':');
        id = decodeURIComponent(i ?? '');
        secret = decodeURIComponent(rest.join(':'));
      }
      if (!id || !secret || !same(id, ac.clientId) || !same(secret, ac.clientSecret)) return reply.code(401).send({ error: 'invalid_client' });
      if (b.grant_type === 'authorization_code') {
        const profile = b.code && b.redirect_uri ? links.redeem(b.code, b.redirect_uri) : null;
        if (!profile) return reply.code(400).send({ error: 'invalid_grant' });
        const t = links.issue(profile);
        return { access_token: t.access, token_type: 'Bearer', expires_in: t.expiresIn, refresh_token: t.refresh };
      }
      if (b.grant_type === 'refresh_token') {
        const profile = b.refresh_token ? links.profileOf(b.refresh_token, 'refresh') : null;
        if (!profile) return reply.code(400).send({ error: 'invalid_grant' });
        const t = links.issue(profile, b.refresh_token);
        return { access_token: t.access, token_type: 'Bearer', expires_in: t.expiresIn, refresh_token: b.refresh_token };
      }
      return reply.code(400).send({ error: 'unsupported_grant_type' });
    });
  });

  return { queue, links, config: ac };
}

/** the user picked one of the offered titles: play that exact title, with the season/episode of the original phrase */
async function resolveChosen(catalog: Pick<LiveCatalog, 'title'>, s: Session, phrase: string, chosen: { id: string; kind: 'movie' | 'show'; title: string; year?: number }): Promise<Resolution> {
  const request = parseSpoken(phrase);
  return withEpisode(catalog, s, { request, decision: request.mode === 'next' ? 'next' : request.mode === 'resume' ? 'resume' : 'play', best: chosen, alternatives: [] });
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
function linkPage(h: Record<string, string>, message: string): string {
  const hidden = Object.entries(h).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Link evsiu Media to Alexa</title>
<style>body{font:16px system-ui,sans-serif;background:#0b0b10;color:#eee;margin:0;display:grid;place-items:center;min-height:100vh}form{width:min(92vw,380px);display:grid;gap:12px}
input,button{font:inherit;padding:12px;border-radius:10px;border:1px solid #444;background:#16161d;color:#eee}button{background:#e50914;border:0;font-weight:600}p.err{color:#ff8a8a;margin:0}small{color:#999}</style></head>
<body><form method="post" action="/alexa/link" autocomplete="off"><h1>Link evsiu Media</h1>${message ? `<p class="err">${esc(message)}</p>` : ''}${hidden}
<label>Link passphrase<input name="passphrase" type="password" required autocomplete="off"></label>
<label>Profile name<input name="profile" type="text" required autocomplete="off"></label>
<label>PIN <small>(only if the profile has one)</small><input name="pin" type="password" inputmode="numeric" autocomplete="off"></label>
<button type="submit">Link this profile</button><small>Alexa will then play titles from this profile's library.</small></form></body></html>`;
}
