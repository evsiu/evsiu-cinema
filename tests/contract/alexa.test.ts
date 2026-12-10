// Contract: the Alexa custom-skill endpoints against the fake Jellyfin + Seerr stack. Request bodies follow the envelope Amazon documents
// (LaunchRequest / IntentRequest with slots / SessionEndedRequest; see docs/alexa.md for the pages). Signature verification itself is
// covered by tests/unit/alexa-verify.test.ts (real certificate chain); here it is replaced so the handlers can be exercised.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SearchResults } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { IDS } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';

const SKILL = 'amzn1.ask.skill.11111111-2222-3333-4444-555555555555';
const REDIRECT = 'https://pitangui.amazon.com/api/skill/link/M2AAAAAAAAAAAA';
const ENV_ON = { ALEXA_ENABLED: '1', ALEXA_SKILL_ID: SKILL, ALEXA_CLIENT_ID: 'alexa-client-id', ALEXA_CLIENT_SECRET: 'a-long-client-secret-123', ALEXA_LINK_PASSPHRASE: 'correct horse battery' };
const ENV_KEYS = Object.keys(ENV_ON).concat(['ALEXA_ALLOW_KIDS', 'ALEXA_REDIRECT_URIS']);

let fakes: Awaited<ReturnType<typeof startFakes>>;
const apps: FastifyInstance[] = [];

async function build(env: Record<string, string>): Promise<FastifyInstance> {
  for (const k of ENV_KEYS) delete process.env[k];
  Object.assign(process.env, env);
  const cfg = loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-alexa-')), WEB_DIR: '/nonexistent', APP_VERSION: '9.9.9', PUBLIC_URL: 'https://media.example.test',
  });
  const { app } = await buildApp(cfg, {
    // the signature check is unit-tested separately: here a header says whether the "signature" is good
    alexaVerify: async (h, raw) => (h['x-test-bad'] ? { ok: false, reason: 'bad signature' } : { ok: true, body: JSON.parse(raw.toString('utf8')) }),
  });
  await app.ready();
  apps.push(app);
  return app;
}

beforeAll(async () => {
  fakes = await startFakes();
});
afterAll(async () => {
  for (const a of apps) await a.close();
  await fakes?.close();
  for (const k of ENV_KEYS) delete process.env[k];
});

const signIn = async (app: FastifyInstance, profileId = IDS.kids, pin = '') => {
  const r = await app.inject({ method: 'POST', url: '/api/login', payload: { profileId, pin } });
  expect(r.statusCode).toBe(200);
  return { 'x-evsiu-session': r.json().session as string };
};

describe('off by default', () => {
  it('has no /alexa routes, reports itself off, and the helper routes still need a session', async () => {
    const app = await build({});
    expect((await app.inject({ method: 'POST', url: '/alexa/skill', payload: '{}' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/alexa/link' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/alexa/token', payload: 'grant_type=refresh_token', headers: { 'content-type': 'application/x-www-form-urlencoded' } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/alexa/status' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/voice/pending' })).statusCode).toBe(401);
    const h = await signIn(app);
    expect((await app.inject({ method: 'GET', url: '/api/alexa/status', headers: h })).json()).toMatchObject({ enabled: false, requested: false, missing: [], linked: false });
    expect((await app.inject({ method: 'GET', url: '/api/voice/pending', headers: h })).json()).toEqual({ commands: [], enabled: false }) // off: the TV polls every 5 minutes, not every 4 s;
  });
  it('asked for but not configured: still off, says what is missing, never leaks the values', async () => {
    const app = await build({ ALEXA_ENABLED: '1', ALEXA_CLIENT_SECRET: 'short' });
    expect((await app.inject({ method: 'POST', url: '/alexa/skill', payload: '{}' })).statusCode).toBe(404);
    const h = await signIn(app);
    const st = (await app.inject({ method: 'GET', url: '/api/alexa/status', headers: h })).json();
    expect(st).toMatchObject({ enabled: false, requested: true });
    expect(st.missing.join(' ')).toMatch(/ALEXA_SKILL_ID.*ALEXA_CLIENT_ID.*ALEXA_CLIENT_SECRET.*ALEXA_LINK_PASSPHRASE/);
    expect(JSON.stringify(st)).not.toContain('short');
  });
});

describe('/api/voice/resolve', () => {
  it('turns a phrase into a decision for the signed-in profile', async () => {
    const app = await build({});
    const h = await signIn(app, IDS.edison, '1234');
    const r = await app.inject({ method: 'GET', url: '/api/voice/resolve?q=' + encodeURIComponent('play low tide season 1 episode 1'), headers: h });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ request: { title: 'low tide', season: 1, episode: 1 }, decision: 'play', best: { id: 'tmdb-tv-900101', kind: 'show' } });
    expect((await app.inject({ method: 'GET', url: '/api/voice/resolve?q=resume', headers: h })).json()).toMatchObject({ decision: 'resume' });
    expect((await app.inject({ method: 'GET', url: '/api/voice/resolve?q=zzzqqq%20nothing', headers: h })).json()).toMatchObject({ decision: 'none' });
    expect((await app.inject({ method: 'GET', url: '/api/voice/resolve', headers: h })).statusCode).toBe(400);
  });
});

describe('enabled: account linking and the skill', () => {
  let app: FastifyInstance;
  let access = '';
  let refresh = '';
  const q = (o: Record<string, string> = {}) => new URLSearchParams({ client_id: 'alexa-client-id', response_type: 'code', redirect_uri: REDIRECT, state: 'st4te', scope: 'x', ...o }).toString();
  const form = (o: Record<string, string>) => ({ payload: new URLSearchParams(o).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const link = (o: Record<string, string>) => app.inject({ method: 'POST', url: '/alexa/link', ...form({ client_id: 'alexa-client-id', response_type: 'code', redirect_uri: REDIRECT, state: 'st4te', passphrase: ENV_ON.ALEXA_LINK_PASSPHRASE, ...o }) });
  const skill = (body: unknown, headers: Record<string, string> = {}) => app.inject({ method: 'POST', url: '/alexa/skill', payload: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } });
  let n = 0;
  const env = (request: Record<string, unknown>, token: string | null = access, attrs?: Record<string, unknown>) => ({
    version: '1.0',
    session: { new: !attrs, sessionId: 'sid', application: { applicationId: SKILL }, user: { userId: 'u', ...(token ? { accessToken: token } : {}) }, ...(attrs ? { attributes: attrs } : {}) },
    request: { requestId: `amzn1.echo-api.request.${++n}`, timestamp: new Date().toISOString(), locale: 'en-US', ...request },
  });
  const intent = (name: string, slots: Record<string, string> = {}) => ({ type: 'IntentRequest', intent: { name, slots: Object.fromEntries(Object.entries(slots).map(([k, v]) => [k, { name: k, value: v }])) } });

  beforeAll(async () => {
    app = await build(ENV_ON);
  });

  it('the authorize page needs the right client, response type, redirect and state', async () => {
    expect((await app.inject({ method: 'GET', url: '/alexa/link?' + q() })).statusCode).toBe(200);
    for (const bad of <Record<string, string>[]>[{ client_id: 'nope' }, { response_type: 'token' }, { redirect_uri: 'https://evil.example/cb' }, { redirect_uri: 'https://pitangui.amazon.com.evil.example/api/skill/link/M2AAAAAAAAAAAA' }, { state: '' }])
      expect((await app.inject({ method: 'GET', url: '/alexa/link?' + q(bad) })).statusCode, JSON.stringify(bad)).toBe(400);
    const page = await app.inject({ method: 'GET', url: '/alexa/link?' + q({ state: '"><script>x</script>' }) });
    expect(page.body).not.toContain('<script>x');
    expect(page.headers['content-security-policy']).toContain("default-src 'none'");
    // the page never lists profiles
    expect(page.body).not.toContain('Edison');
  });

  it('wrong passphrase, unknown profile, kids profile and a wrong PIN are refused; none issues a code', async () => {
    for (const o of <Record<string, string>[]>[{ passphrase: 'wrong wrong wrong', profile: 'Edison', pin: '1234' }, { profile: 'Nobody' }, { profile: 'Kids' }, { profile: 'Edison', pin: '0000' }]) {
      const r = await link(o);
      expect(r.statusCode, JSON.stringify(o)).toBe(400);
      expect(r.headers.location).toBeUndefined();
    }
  });

  it('links Edison (PIN profile) with the passphrase, redeems the code once, refreshes, and the token is useless as a refresh', async () => {
    const r = await link({ profile: 'edison', pin: '1234' });
    expect(r.statusCode).toBe(302);
    const loc = new URL(String(r.headers.location));
    expect(`${loc.origin}${loc.pathname}`).toBe(REDIRECT);
    expect(loc.searchParams.get('state')).toBe('st4te');
    const code = loc.searchParams.get('code')!;
    const bad = await app.inject({ method: 'POST', url: '/alexa/token', ...form({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: 'alexa-client-id', client_secret: 'wrong-secret-wrong-secret' }) });
    expect(bad.statusCode).toBe(401);
    const wrongRedirect = await app.inject({ method: 'POST', url: '/alexa/token', ...form({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT + 'X', client_id: 'alexa-client-id', client_secret: ENV_ON.ALEXA_CLIENT_SECRET }) });
    expect(wrongRedirect.statusCode).toBe(400);
    // (a redeem attempt with a wrong redirect burns the code)
    const again = await link({ profile: 'edison', pin: '1234' });
    const code2 = new URL(String(again.headers.location)).searchParams.get('code')!;
    const basic = 'Basic ' + Buffer.from(`alexa-client-id:${ENV_ON.ALEXA_CLIENT_SECRET}`).toString('base64');
    const ok = await app.inject({ method: 'POST', url: '/alexa/token', headers: { authorization: basic, 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams({ grant_type: 'authorization_code', code: code2, redirect_uri: REDIRECT }).toString() });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['cache-control']).toBe('no-store');
    const t = ok.json();
    expect(t).toMatchObject({ token_type: 'Bearer', expires_in: 3600 });
    access = t.access_token;
    refresh = t.refresh_token;
    expect((await app.inject({ method: 'POST', url: '/alexa/token', ...form({ grant_type: 'authorization_code', code: code2, redirect_uri: REDIRECT, client_id: 'alexa-client-id', client_secret: ENV_ON.ALEXA_CLIENT_SECRET }) })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/alexa/token', ...form({ grant_type: 'refresh_token', refresh_token: access, client_id: 'alexa-client-id', client_secret: ENV_ON.ALEXA_CLIENT_SECRET }) })).statusCode).toBe(400);
    const rf = await app.inject({ method: 'POST', url: '/alexa/token', ...form({ grant_type: 'refresh_token', refresh_token: refresh, client_id: 'alexa-client-id', client_secret: ENV_ON.ALEXA_CLIENT_SECRET }) });
    expect(rf.statusCode).toBe(200);
    expect(rf.json().refresh_token).toBe(refresh);
    access = rf.json().access_token;
  });

  it('refuses an unsigned request (400, no body detail) and a replayed request id', async () => {
    const r = await skill(env({ type: 'LaunchRequest' }), { 'x-test-bad': '1' });
    expect(r.statusCode).toBe(400);
    expect(r.body).not.toMatch(/signature/i);
    const once = env({ type: 'LaunchRequest' });
    expect((await skill(once)).statusCode).toBe(200);
    expect((await skill(once)).statusCode).toBe(400);
  });

  it('answers a request without a linked account with a LinkAccount card', async () => {
    const r = (await skill(env({ ...intent('PlayTitleIntent', { query: 'low tide' }) }, null))).json();
    expect(r.response.card).toEqual({ type: 'LinkAccount' });
    const bogus = (await skill(env({ type: 'LaunchRequest' }, 'not-a-token'))).json();
    expect(bogus.response.card).toEqual({ type: 'LinkAccount' });
  });

  it('launch, help, stop, session end', async () => {
    const l = (await skill(env({ type: 'LaunchRequest' }))).json();
    expect(l.response.shouldEndSession).toBe(false);
    expect(l.response.outputSpeech.text).toMatch(/evsiu Media/);
    expect((await skill(env(intent('AMAZON.HelpIntent') as never))).json().response.outputSpeech.text).toMatch(/play/i);
    expect((await skill(env({ ...intent('AMAZON.StopIntent') }))).json().response.shouldEndSession).toBe(true);
    expect((await skill(env({ type: 'SessionEndedRequest', reason: 'USER_INITIATED' }))).json()).toEqual({ version: '1.0', response: {} });
  });

  it('"play low tide season 1 episode 1" queues one command for the linked profile and the TV drains it once', async () => {
    const search = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json();
    const h = { 'x-evsiu-session': search.session as string };
    const sr = (await app.inject({ method: 'GET', url: '/api/search?q=low%20tide', headers: h })).json() as SearchResults;
    const name = (sr.top as { title: { title: string } }).title.title;
    const r = (await skill(env({ ...intent('PlayTitleIntent', { query: 'low tide season 1 episode 1' }) }))).json();
    expect(r.response.outputSpeech.text).toContain(`Playing ${name}`);
    expect(r.response.shouldEndSession).toBe(true);
    const first = (await app.inject({ method: 'GET', url: '/api/voice/pending', headers: h })).json();
    expect(first.commands).toHaveLength(1);
    expect(first.commands[0]).toMatchObject({ mode: 'play', titleId: 'tmdb-tv-900101', kind: 'show', season: 1, episode: 1, heard: 'low tide season 1 episode 1' });
    expect((await app.inject({ method: 'GET', url: '/api/voice/pending', headers: h })).json()).toEqual({ commands: [], enabled: true });
    // and the TV has just polled, so the next answer does not tell the speaker to open the app
    const r2 = (await skill(env({ ...intent('PlayTitleIntent', { query: 'low tide' }) }))).json();
    expect(r2.response.outputSpeech.text).not.toMatch(/open evsiu Media there/);
    // another profile never sees Edison's commands
    const kids = await signIn(app);
    expect((await app.inject({ method: 'GET', url: '/api/voice/pending', headers: kids })).json()).toEqual({ commands: [], enabled: true });
    // status: linked, TV listening
    expect((await app.inject({ method: 'GET', url: '/api/alexa/status', headers: h })).json()).toMatchObject({ enabled: true, linked: true, tvListening: true, endpoint: 'https://media.example.test/alexa/skill', publicHttps: true, linkedProfiles: 1, last: { result: 'ok' } });
  });

  it('continue watching and next episode queue a resume / next command; an unknown title is answered, not queued', async () => {
    const h = await signIn(app, IDS.edison, '1234');
    await app.inject({ method: 'GET', url: '/api/voice/pending', headers: h });
    const c = (await skill(env({ ...intent('ContinueIntent') }))).json();
    expect(c.response.outputSpeech.text).toMatch(/Resuming/);
    const nx = (await skill(env({ ...intent('NextEpisodeIntent', { query: '' }) }))).json();
    expect(nx.response.outputSpeech.text).toMatch(/next episode/i);
    expect((await app.inject({ method: 'GET', url: '/api/voice/pending', headers: h })).json().commands.map((x: { mode: string }) => x.mode)).toEqual(['resume', 'next']);
    const none = (await skill(env({ ...intent('PlayTitleIntent', { query: 'zzzqqq nothing here' }) }))).json();
    expect(none.response.outputSpeech.text).toMatch(/could not find/);
    expect((await app.inject({ method: 'GET', url: '/api/voice/pending', headers: h })).json()).toEqual({ commands: [], enabled: true });
    const odd = (await skill(env({ ...intent('SomethingElseIntent') }))).json();
    expect(odd.response.shouldEndSession).toBe(false);
  });

  it('a season the show does not have is answered, not played', async () => {
    const h = await signIn(app, IDS.edison, '1234');
    await app.inject({ method: 'GET', url: '/api/voice/pending', headers: h });
    const r = (await skill(env({ ...intent('PlayTitleIntent', { query: 'low tide season 99' }) }))).json();
    expect(r.response.outputSpeech.text).toMatch(/season/i);
    expect((await app.inject({ method: 'GET', url: '/api/voice/pending', headers: h })).json()).toEqual({ commands: [], enabled: true });
  });

  it('unlinking removes the tokens: the skill asks to link again', async () => {
    const h = await signIn(app, IDS.edison, '1234');
    expect((await app.inject({ method: 'DELETE', url: '/api/alexa/link', headers: h })).json()).toMatchObject({ ok: true });
    expect((await skill(env({ type: 'LaunchRequest' }))).json().response.card).toEqual({ type: 'LinkAccount' });
    expect((await app.inject({ method: 'POST', url: '/alexa/token', ...form({ grant_type: 'refresh_token', refresh_token: refresh, client_id: 'alexa-client-id', client_secret: ENV_ON.ALEXA_CLIENT_SECRET }) })).statusCode).toBe(400);
  });

  it('rejects a bad JSON content type and an oversized body without crashing', async () => {
    expect((await app.inject({ method: 'POST', url: '/alexa/skill', payload: 'x'.repeat(70_000), headers: { 'content-type': 'application/json' } })).statusCode).toBe(413);
    expect((await app.inject({ method: 'POST', url: '/alexa/skill', payload: 'hello', headers: { 'content-type': 'text/plain' } })).statusCode).toBe(415);
  });
});
