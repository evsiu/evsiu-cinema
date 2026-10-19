// Security simulation (security review 2026-10): the real BFF (MODE=live) against the contract fakes (Jellyfin +
// Seerr from fakes.ts, a tiny Sonarr), driven through a multi-user scenario the way browsers and attackers would:
// the admin (with 2FA), an invited guest, a kids profile, and an outsider on the internet. Every step records what
// was expected and what happened. Runs in vitest (tests/contract/security-sim.test.ts) and on its own:
//   npx tsx scripts/securitysim.ts
import { mkdtempSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { request as httpRequest } from 'node:http';
import { join } from 'node:path';
import Fastify from 'fastify';
import { API, SESSION_HEADER } from '../../shared/api';
import type { PlaybackSession } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { base32Decode, totp } from '../../server/src/totp';
import { HARBOR_TMDB, IDS } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

export interface SimRow {
  area: string;
  step: string;
  expected: string;
  actual: string;
  pass: boolean;
}

const ADMIN_ROUTES: [string, string][] = [
  ['GET', '/api/admin/profiles'],
  ['POST', '/api/admin/profiles'],
  ['PATCH', `/api/admin/profiles/${IDS.kids}`],
  ['DELETE', `/api/admin/profiles/${IDS.kids}`],
  ['GET', '/api/admin/invites'],
  ['POST', '/api/admin/invites'],
  ['DELETE', '/api/admin/invites/abc123'],
  ['GET', '/api/admin/protected'],
  ['POST', '/api/admin/protected/sync'],
  ['GET', '/api/admin/janitor'],
  ['POST', '/api/admin/janitor/run'],
  ['GET', '/api/admin/audit'],
  ['GET', '/api/admin/headstore'],
  ['POST', '/api/admin/backup'],
  ['POST', `/api/profiles/${IDS.edison}/image`],
  ['POST', '/api/2fa/setup'],
];

export async function runSecuritySim(): Promise<SimRow[]> {
  process.env.NODE_ENV = 'test';
  const rows: SimRow[] = [];
  const check = (area: string, step: string, expected: string, actual: unknown, pass: boolean) => rows.push({ area, step, expected, actual: String(actual), pass });

  // ---------- upstreams ----------
  const sonarr = Fastify();
  sonarr.get<{ Querystring: { tvdbId?: string } }>('/api/v3/series', async (req) => [{ id: 41, title: 'Low Tide', tvdbId: Number(req.query.tvdbId), monitored: true, seasons: [] }]);
  sonarr.get<{ Querystring: { seasonNumber?: string } }>('/api/v3/episode', async (req) => Array.from({ length: 8 }, (_, i) => ({ id: 7000 + i, seriesId: 41, seasonNumber: Number(req.query.seasonNumber ?? 1), episodeNumber: i + 1, monitored: false, hasFile: false })));
  sonarr.put('/api/v3/episode/monitor', async (_q, r) => r.code(202).send([]));
  sonarr.post('/api/v3/command', async (_q, r) => r.code(201).send({ id: 1 }));
  await sonarr.listen({ port: 0, host: '127.0.0.1' });
  // a 16 MB film paced at 16 Mbps (≈ 8 s), so a stream can be cut while it flows
  const fakes = await startFakes({ media: { body: Buffer.alloc(16 * 1024 * 1024, 7), type: 'video/mp4' }, mediaRateMbps: 16 });
  const dir = mkdtempSync(join(tmpdir(), 'evsiu-secsim-'));
  const prevDaily = process.env.EPISODE_GET_DAILY;
  const prevPb = process.env.PBINFO_CACHE;
  process.env.EPISODE_GET_DAILY = '1';
  // every Play asks Jellyfin (the remote bitrate cap is read from the PlaybackInfo request)
  process.env.PBINFO_CACHE = 'off';
  const { app } = await buildApp(loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    CACHE_DIR: dir, STATE_DIR: dir, WEB_DIR: '/nonexistent', PUBLIC_URL: 'https://cinema.evsiu.com',
    SONARR_URL: `http://127.0.0.1:${(sonarr.server.address() as AddressInfo).port}`, SONARR_API_KEY: 'sonarr-key',
    // NPM on the NAS is the only proxy; the home LAN; admin 2FA mandatory (as deploy/compose.yml)
    TRUSTED_PROXIES: '192.168.12.90/32', LAN_CIDRS: '192.168.12.0/24', REQUIRE_ADMIN_2FA: 'true',
  }));
  await app.listen({ port: 0, host: '127.0.0.1' });
  const port = (app.server.address() as AddressInfo).port;
  const LAN = '192.168.12.50';
  type Opts = { method?: string; headers?: Record<string, string>; payload?: unknown; ip?: string };
  const req = (url: string, o: Opts = {}) =>
    app.inject({ method: (o.method ?? 'GET') as 'GET', url, headers: o.headers, payload: o.payload as Record<string, unknown> | undefined, remoteAddress: o.ip ?? LAN });
  const as = (sid: string | undefined, url: string, o: Opts = {}) => req(url, { ...o, headers: { [SESSION_HEADER]: sid ?? 'none', ...(o.headers ?? {}) } });
  const login = async (profileId: string, pin?: string, ip?: string) => req('/api/login', { method: 'POST', payload: { profileId, pin }, ip });
  const caps = { caps: { h264: true, aac: true } };

  try {
    // ---------- admin: sign-in and 2FA ----------
    const al = await login(IDS.edison, '1234');
    const admin = al.json().session as string;
    check('admin 2FA', 'admin signs in with the PIN', '200', `${al.statusCode}${al.statusCode === 200 ? '' : ` ${al.body}`}`, al.statusCode === 200);
    const pre = await as(admin, '/api/admin/invites', { method: 'POST', payload: { hours: 48, maxUses: 1 } });
    check('admin 2FA', 'admin action before enrolling (REQUIRE_ADMIN_2FA=true)', '403 mfa_enrol', `${pre.statusCode} ${pre.json().code}`, pre.statusCode === 403 && pre.json().code === 'mfa_enrol');
    const setup = (await as(admin, '/api/2fa/setup', { method: 'POST' })).json() as { secret: string };
    const secret = base32Decode(setup.secret);
    const code0 = totp(secret);
    const conf = await as(admin, '/api/2fa/confirm', { method: 'POST', payload: { code: code0 } });
    check('admin 2FA', 'enrol with the authenticator code', '200, verified', `${conf.statusCode} verified=${conf.json().verified}`, conf.statusCode === 200 && conf.json().verified === true);
    const admin2 = (await login(IDS.edison, '1234')).json().session as string;
    const step = await as(admin2, '/api/admin/audit');
    check('admin 2FA', 'a second admin session without the code', '401 mfa_required', `${step.statusCode} ${step.json().code}`, step.statusCode === 401 && step.json().code === 'mfa_required');
    const replay = await as(admin2, '/api/2fa/verify', { method: 'POST', payload: { code: code0 } });
    check('admin 2FA', 'the same TOTP code used twice', '400 (each code works once)', replay.statusCode, replay.statusCode === 400);

    // ---------- invites ----------
    const inv = await as(admin, '/api/admin/invites', { method: 'POST', payload: { hours: 48, maxUses: 1, label: 'Friend', limits: { movieQuota: 1, maxStreams: 1 } } });
    const code = inv.json().code as string;
    check('invite', 'admin creates a one-time invite', '201, XXXX-XXXX-XXXX (60 bits)', `${inv.statusCode} ${code.replace(/[A-Z0-9]/g, 'X')}`, inv.statusCode === 201 && /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(code));
    const listed = JSON.stringify((await as(admin, '/api/admin/invites')).json());
    check('invite', 'the invite list never shows the code (stored as SHA-256)', 'code absent', listed.includes(code) ? 'present' : 'absent', !listed.includes(code));
    const guess = await req('/api/invite/AAAA-BBBB-CCCC');
    check('invite', 'a guessed code', 'valid=false', `valid=${guess.json().valid}`, guess.json().valid === false);
    const taken = await req(`/api/invite/${code}/redeem`, { method: 'POST', payload: { name: 'edison', pin: '4321' } });
    check('invite', 'redeem picking the admin’s name (any case)', '409', taken.statusCode, taken.statusCode === 409);
    const red = await req(`/api/invite/${code}/redeem`, { method: 'POST', payload: { name: 'Guest', pin: '4321' } });
    const guestId = red.json().id as string;
    check('invite', 'guest redeems with a name and PIN', '201, not admin, not kids', `${red.statusCode} admin=${red.json().isAdmin} kids=${red.json().isKids}`, red.statusCode === 201 && !red.json().isAdmin && !red.json().isKids);
    const again = await req(`/api/invite/${code}/redeem`, { method: 'POST', payload: { name: 'Guest2', pin: '4321' } });
    check('invite', 'replay the used invite', '410', again.statusCode, again.statusCode === 410);
    const inv2 = (await as(admin, '/api/admin/invites', { method: 'POST', payload: { hours: 1, maxUses: 1 } })).json().code as string;
    const race = await Promise.all(['RaceA', 'RaceB', 'RaceC'].map((name, i) => req(`/api/invite/${inv2}/redeem`, { method: 'POST', payload: { name, pin: '1111' }, ip: `192.168.12.${60 + i}` })));
    const won = race.filter((r) => r.statusCode === 201).length;
    check('invite', 'three people redeem the last use at once', 'exactly one 201', `${won} × 201, others ${race.filter((r) => r.statusCode !== 201).map((r) => r.statusCode).join('/')}`, won === 1);
    const escalate = await req(`/api/invite/${(await as(admin, '/api/admin/invites', { method: 'POST', payload: { hours: 1, maxUses: 1 } })).json().code}/redeem`, { method: 'POST', payload: { name: 'Sneaky', pin: '2222', isAdmin: true, limits: { maxStreams: 10 }, kidsMax: null } });
    const sneaky = fakes.state.users.find((u) => u.Name === 'Sneaky');
    check('invite', 'redeem body asking for admin / more screens', 'ignored: IsAdministrator=false', `${escalate.statusCode} admin=${sneaky?.Policy?.IsAdministrator} screens=${sneaky?.Policy?.MaxActiveSessions}`, escalate.statusCode === 201 && sneaky?.Policy?.IsAdministrator === false && sneaky?.Policy?.MaxActiveSessions === 2);

    // ---------- guest: sign-in, browse, requests ----------
    const gl = await login(guestId, '4321');
    const guest = gl.json().session as string;
    check('guest', 'signs in with the PIN', '200 + session', gl.statusCode, gl.statusCode === 200 && !!guest);
    const browse = await Promise.all(['/api/home', '/api/title/movie/tmdb-movie-900001', '/api/search?q=meridian'].map((u) => as(guest, u)));
    check('guest', 'browses Home / a title / search', '200 ×3', browse.map((r) => r.statusCode).join(','), browse.every((r) => r.statusCode === 200));
    const r1 = await as(guest, '/api/request', { method: 'POST', payload: { titleId: 'tmdb-movie-990006' } });
    check('requests', 'guest requests a film within the budget (1)', '200, as its Seerr user', `${r1.statusCode} seerrUser=${fakes.state.seerrRequests?.at(-1)?.user}`, r1.statusCode === 200 && (fakes.state.seerrRequests?.at(-1)?.user ?? 0) >= 100);
    const r2 = await as(guest, '/api/request', { method: 'POST', payload: { titleId: 'tmdb-movie-990009' } });
    check('requests', 'guest’s second film (over the quota)', '403 request_budget', `${r2.statusCode} ${r2.json().code}`, r2.statusCode === 403 && r2.json().code === 'request_budget');
    const r4k = await as(guest, '/api/request', { method: 'POST', payload: { titleId: 'tmdb-movie-990010', lane: 'best' } });
    check('requests', 'guest asks for the 4K lane', '403 (Seerr 4K permission)', r4k.statusCode, r4k.statusCode === 403);
    const e1 = await as(guest, '/api/request', { method: 'POST', payload: { titleId: 'tmdb-tv-900101', episodeId: 'tmdbep-900101-2-1' } });
    const e2 = await as(guest, '/api/request', { method: 'POST', payload: { titleId: 'tmdb-tv-900101', episodeId: 'tmdbep-900101-2-2' } });
    check('requests', 'single-episode Gets beyond EPISODE_GET_DAILY=1', '200 then 429', `${e1.statusCode} then ${e2.statusCode}`, e1.statusCode === 200 && e2.statusCode === 429);
    const pw = await as(guest, '/api/prewarm', { method: 'POST', payload: { titleId: 'tmdb-movie-990011', reason: 'title-open' } });
    check('requests', 'automatic pre-warm on title open', '400 (never fetches by itself)', pw.statusCode, pw.statusCode === 400);

    // ---------- guest: play + stream ----------
    const play = await as(guest, `/api/play/tmdb-movie-${HARBOR_TMDB}`, { method: 'POST', payload: caps });
    const p = play.json() as PlaybackSession;
    check('stream', 'guest plays a Ready title', '200 + /api/stream/<opaque token>/…', `${play.statusCode} ${p.url?.replace(/\/api\/stream\/[^/]+/, '/api/stream/<tok>').slice(0, 40)}…`, play.statusCode === 200 && /^\/api\/stream\/[A-Za-z0-9_-]{20,}\//.test(p.url));
    check('stream', 'the stream URL carries no session id / Jellyfin token / API key', 'none', /api_key|ApiKey|user-token|jf-api-key/i.test(p.url) || p.url.includes(guest) ? 'leaked' : 'none', !/api_key|ApiKey|user-token|jf-api-key/i.test(p.url) && !p.url.includes(guest));
    const s1 = await req(p.url, { headers: { range: 'bytes=0-99' } });
    const up = fakes.calls.findLast((c) => c.server === 'jellyfin' && /\/stream$/.test(c.path));
    check('stream', 'proxy with the guest’s own token', '206, upstream with the guest’s Jellyfin token', `${s1.statusCode} ${up?.headers.authorization?.includes(`user-token-${guestId}`) ? 'guest token' : 'other'}`, s1.statusCode === 206 && !!up?.headers.authorization?.includes(`user-token-${guestId}`));
    const tok = p.url.split('/')[3];
    const other = await req(`/api/stream/${tok}/Videos/${IDS.meridian}/stream?static=true`, { headers: { range: 'bytes=0-9' } });
    check('stream', 'the guest’s token for another item', '400', other.statusCode, other.statusCode === 400);
    const trav = await req(`/api/stream/${tok}/Videos/${p.itemId}/%252e%252e/%252e%252e/Users`);
    check('stream', 'path traversal out of /Videos/<item>/ (double-encoded ..)', '400', trav.statusCode, trav.statusCode === 400);
    const forged = await req(`/api/stream/${'A'.repeat(24)}/Videos/${p.itemId}/stream`);
    check('stream', 'a made-up token', '401', forged.statusCode, forged.statusCode === 401);
    const sessAsTok = await req(`/api/stream/${guest}/Videos/${p.itemId}/stream`);
    check('stream', 'the session id used as a stream token', '401', sessAsTok.statusCode, sessAsTok.statusCode === 401);
    const second = await as(guest, '/api/play/tmdb-movie-900001', { method: 'POST', payload: caps });
    check('limits', 'a second screen at once (limit 1)', '429 stream_limit', `${second.statusCode} ${second.json().code}`, second.statusCode === 429 && second.json().code === 'stream_limit');

    // ---------- guest: admin routes and other profiles' data ----------
    const adminTries = await Promise.all(ADMIN_ROUTES.map(([m, u]) => as(guest, u, { method: m, payload: m === 'GET' ? undefined : {} })));
    const bad = adminTries.map((r, i) => [ADMIN_ROUTES[i], r.statusCode] as const).filter(([, c]) => c !== 403);
    check('authz', `guest calls every admin route (${ADMIN_ROUTES.length})`, `403 ×${ADMIN_ROUTES.length}`, bad.length ? bad.map(([[m, u], c]) => `${m} ${u}=${c}`).join('; ') : `403 ×${ADMIN_ROUTES.length}`, bad.length === 0);
    const kidPin = await req(`/api/profiles/${IDS.kids}/app-pin`, { method: 'POST', payload: { password: 'guess', pin: '0000' } });
    check('authz', 'set an app PIN on the kids profile without its password', '401', kidPin.statusCode, kidPin.statusCode === 401);
    const ledger = JSON.stringify((await as(guest, '/api/ledger/export')).json());
    check('authz', 'progress export holds only the guest’s rows', `profile=${guestId.slice(0, 8)}…`, ledger.includes(IDS.edison) || ledger.includes(IDS.kids) ? 'other profiles present' : 'own only', !ledger.includes(IDS.edison) && !ledger.includes(IDS.kids));
    const groups = (await as(guest, '/api/together')).json() as unknown[];
    const join_ = await as(guest, '/api/together/g1/join', { method: 'POST' });
    check('authz', 'Watch Together: list / join the household’s group', '[] and 404', `${groups.length} groups, join ${join_.statusCode}`, groups.length === 0 && join_.statusCode === 404);
    const remote = await as(guest, '/api/remote/not-my-session/command', { method: 'POST', payload: { command: 'Stop' } });
    check('authz', 'remote-control a session not listed for the guest', '404', remote.statusCode, remote.statusCode === 404);

    // ---------- kids ----------
    const kids = (await login(IDS.kids)).json().session as string;
    const kt = await as(kids, '/api/title/movie/tmdb-movie-990004');
    check('kids', 'R-rated title page', '403', kt.statusCode, kt.statusCode === 403);
    const kp = await as(kids, '/api/play/tmdb-movie-900001', { method: 'POST', payload: caps });
    check('kids', 'play a PG-13 film by id', '403', kp.statusCode, kp.statusCode === 403);
    const ktr = await as(kids, '/api/trailer/movie/tmdb-movie-990004');
    check('kids', 'trailer of an R-rated film', 'trailer: null', JSON.stringify(ktr.json()), ktr.statusCode === 200 && ktr.json().trailer === null);
    const kreq = await as(kids, '/api/request', { method: 'POST', payload: { titleId: 'tmdb-movie-990004' } });
    check('kids', 'request an R-rated film', '403', kreq.statusCode, kreq.statusCode === 403);
    const kok = await as(kids, `/api/play/tmdb-movie-${HARBOR_TMDB}`, { method: 'POST', payload: caps });
    check('kids', 'play a PG film', '200', kok.statusCode, kok.statusCode === 200);

    // ---------- brute force ----------
    const victim = (await as(admin, '/api/admin/profiles', { method: 'POST', payload: { name: 'Victim', pin: '8642' } })).json().id as string;
    const tries: number[] = [];
    for (let i = 0; i < 6; i++) tries.push((await login(victim, String(1000 + i), `192.168.12.${70 + i}`)).statusCode);
    const right = await login(victim, '8642', '192.168.12.80');
    check('sign-in', 'wrong PINs from rotating LAN addresses, then the right one', '401 ×5, then 429 (locked 15 min)', `${tries.join(',')} → ${right.statusCode}`, tries.slice(0, 5).every((c) => c === 401) && tries[5] === 429 && right.statusCode === 429);
    const flood = await Promise.all(Array.from({ length: 12 }, () => login('no-such-profile', '0000', '192.168.12.99')));
    check('sign-in', '12 sign-ins at once from one address', 'some 429 (10/min per IP)', flood.filter((r) => r.statusCode === 429).length, flood.some((r) => r.statusCode === 429));

    // ---------- browser attacks ----------
    const csrf = await as(guest, '/api/request', { method: 'POST', headers: { origin: 'https://evil.example', host: 'cinema.evsiu.com' }, payload: { titleId: 'tmdb-movie-990011' } });
    check('browser', 'cross-origin POST (CSRF-style)', '403 cross_site', `${csrf.statusCode} ${csrf.json().code}`, csrf.statusCode === 403);
    const rebind = await req('/api/profiles', { headers: { host: 'attacker.example' } });
    check('browser', 'DNS rebinding (foreign Host name)', '421', rebind.statusCode, rebind.statusCode === 421);
    const cors = await req('/api/profiles', { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'GET' } });
    check('browser', 'CORS preflight from a foreign origin', 'no Access-Control-Allow-Origin', cors.headers['access-control-allow-origin'] ?? 'none', !cors.headers['access-control-allow-origin']);

    // ---------- client address / LAN trust ----------
    const capOf = async (ip: string, headers: Record<string, string> = {}) => {
      const sid = (await req('/api/login', { method: 'POST', payload: { profileId: IDS.kids }, ip, headers })).json().session as string;
      const n = fakes.calls.length;
      const pr = await as(sid, `/api/play/tmdb-movie-${HARBOR_TMDB}`, { method: 'POST', payload: caps, ip, headers });
      if (pr.statusCode !== 200) return `play ${pr.statusCode} ${pr.body}`;
      const pb = fakes.calls.slice(n).find((c) => c.server === 'jellyfin' && c.path.endsWith('/PlaybackInfo'));
      const rep = await as(sid, API.report, { method: 'POST', payload: { itemId: (pr.json() as PlaybackSession).itemId, mediaSourceId: (pr.json() as PlaybackSession).mediaSourceId, playSessionId: (pr.json() as PlaybackSession).playSessionId, positionSec: 1, event: 'stop' }, ip, headers });
      if (rep.statusCode !== 200) return `report ${rep.statusCode} ${rep.body}`;
      await as(sid, '/api/logout', { method: 'POST', ip, headers });
      return (pb?.body as { MaxStreamingBitrate?: number } | undefined)?.MaxStreamingBitrate ?? 'uncapped';
    };
    const lanCap = await capOf('192.168.12.51');
    const spoofCap = await capOf('100.101.102.103', { 'x-forwarded-for': '192.168.12.51', 'x-real-ip': '192.168.12.51' });
    const viaNpm = await capOf('192.168.12.90', { 'x-forwarded-for': '192.168.12.51, 100.101.102.104' });
    check('LAN trust', 'home LAN client', 'no remote cap', lanCap, lanCap === 'uncapped' || (typeof lanCap === 'number' && lanCap > 8_000_000));
    check('LAN trust', 'Tailscale client (not a proxy) forging X-Forwarded-For: <LAN IP>', 'remote cap 8 Mbps', spoofCap, spoofCap === 8_000_000);
    check('LAN trust', 'through NPM: forged entry left of the real Tailscale address', 'remote cap 8 Mbps', viaNpm, viaNpm === 8_000_000);
    const cfg = (await req('/api/config', { headers: { 'cf-ray': 'x', 'cf-connecting-ip': '203.0.113.7' } })).json();
    const tProfiles = await req('/api/profiles', { headers: { 'cf-ray': 'x', 'cf-connecting-ip': '203.0.113.7' }, ip: '192.168.12.90' });
    check('tunnel', 'via the Cloudflare tunnel without Access', 'profiles 403, video off', `${tProfiles.statusCode}, streaming=${cfg.streaming}`, tProfiles.statusCode === 403 && cfg.streaming === false);
    const tPlay = await as(guest, `/api/play/tmdb-movie-${HARBOR_TMDB}`, { method: 'POST', payload: caps, headers: { 'cf-ray': 'x' } });
    const tStream = await req(p.url, { headers: { 'cf-ray': 'x', range: 'bytes=0-9' } });
    check('tunnel', 'a signed-in guest plays / streams through the tunnel', '403 / 403', `${tPlay.statusCode} / ${tStream.statusCode}`, tPlay.statusCode === 403 && tStream.statusCode === 403);

    // ---------- revocation ----------
    const g2 = (await login(guestId, '4321')).json().session as string;
    const out = await as(g2, '/api/logout', { method: 'POST' });
    const afterOut = await as(g2, '/api/home');
    check('sessions', 'logout ends that session', `200, then 401`, `${out.statusCode}, then ${afterOut.statusCode}`, afterOut.statusCode === 401);
    const real = Date.now;
    Date.now = () => real() + 31 * 86_400_000;
    let idle: number;
    try {
      idle = (await as(kids, '/api/home')).statusCode;
    } finally {
      Date.now = real;
    }
    check('sessions', 'a session idle for 31 days (SESSION_IDLE_DAYS=30)', '401', idle, idle === 401);
    // a direct play in flight (one long range request over real HTTP) when the admin deletes the guest
    const g3 = (await login(guestId, '4321')).json().session as string;
    await as(g3, API.report, { method: 'POST', payload: { itemId: p.itemId, mediaSourceId: p.mediaSourceId, playSessionId: p.playSessionId, positionSec: 1, event: 'stop' } });
    const flowing = (await as(g3, `/api/play/tmdb-movie-${HARBOR_TMDB}`, { method: 'POST', payload: caps })).json() as PlaybackSession;
    let got = 0;
    const t0 = Date.now();
    let firstBytes!: () => void;
    const first = new Promise<void>((r) => (firstBytes = r));
    const ended = new Promise<number>((resolve) => {
      const hreq = httpRequest({ host: '127.0.0.1', port, path: flowing.url, headers: { range: 'bytes=0-', host: `127.0.0.1:${port}` } }, (res) => {
        res.on('data', (c: Buffer) => {
          got += c.length;
          firstBytes();
        });
        res.on('close', () => resolve(Date.now() - t0));
        res.on('error', () => resolve(Date.now() - t0));
      });
      hreq.on('error', () => resolve(Date.now() - t0));
      hreq.end();
    });
    await Promise.race([first, new Promise((r) => setTimeout(r, 3000))]);
    const del = await as(admin, `/api/admin/profiles/${guestId}`, { method: 'DELETE' });
    const cutAfter = await Promise.race([ended, new Promise<number>((r) => setTimeout(() => r(-1), 15000))]);
    check('sessions', 'deleting the guest cuts a stream that is flowing', '< 16 MB delivered, cut in < 5 s', `${(got / 1048576).toFixed(1)} MB, closed after ${cutAfter} ms`, cutAfter > 0 && cutAfter < 5000 && got < 16 * 1024 * 1024);
    const deadApi = await as(guest, '/api/home');
    const deadStream = await req(p.url, { headers: { range: 'bytes=0-9' } });
    check('sessions', 'admin deletes the guest: API session and stream link', '200; then 401 / 401', `${del.statusCode}; ${deadApi.statusCode} / ${deadStream.statusCode}`, del.statusCode === 200 && deadApi.statusCode === 401 && deadStream.statusCode === 401);
    const relog = await login(guestId, '4321');
    check('sessions', 'the deleted guest signs in again', '404', relog.statusCode, relog.statusCode === 404);
    const audit = (await as(admin, '/api/admin/audit')).json() as { action: string; ok: boolean }[];
    const actions = new Set(audit.map((a) => a.action));
    const need = ['2fa.enrol', 'invite.create', 'invite.redeem', 'profile.create', 'login', 'profile.delete', 'get.episode'];
    check('audit', 'the activity log has every security event', need.join(', '), need.filter((a) => !actions.has(a)).length ? `missing ${need.filter((a) => !actions.has(a)).join(', ')}` : 'all present', need.every((a) => actions.has(a)));
  } finally {
    if (prevDaily === undefined) delete process.env.EPISODE_GET_DAILY;
    else process.env.EPISODE_GET_DAILY = prevDaily;
    if (prevPb === undefined) delete process.env.PBINFO_CACHE;
    else process.env.PBINFO_CACHE = prevPb;
    await app.close();
    await fakes.close();
    await sonarr.close();
  }
  return rows;
}

/** a fixed-width table for the console / the review doc */
export function formatSimTable(rows: SimRow[]): string {
  const cols: (keyof SimRow)[] = ['area', 'step', 'expected', 'actual'];
  const w = cols.map((c) => Math.min(c === 'step' ? 60 : 34, Math.max(c.length, ...rows.map((r) => String(r[c]).length))));
  const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s.padEnd(n));
  const line = (vals: string[], ok: string) => `${ok.padEnd(4)} ${vals.map((v, i) => cut(v, w[i])).join(' │ ')}`;
  const out = [line(cols.map(String), ''), '─'.repeat(w.reduce((a, b) => a + b + 3, 5))];
  for (const r of rows) out.push(line(cols.map((c) => String(r[c])), r.pass ? 'PASS' : 'FAIL'));
  out.push(`${rows.filter((r) => r.pass).length}/${rows.length} passed`);
  return out.join('\n');
}
