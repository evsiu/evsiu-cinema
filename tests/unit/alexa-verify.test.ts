// Alexa request verification against a throw-away CA made with openssl (the same chain shape Amazon uses:
// root -> leaf with SAN echo-api.amazon.com). Request bodies follow the documented envelope (docs/alexa.md cites the pages).
import { execFileSync } from 'node:child_process';
import { createSign } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkCertUrl, makeVerifier } from '../../server/src/voice/alexa-verify';

const SKILL = 'amzn1.ask.skill.11111111-2222-3333-4444-555555555555';
const URL_OK = 'https://s3.amazonaws.com/echo.api/echo-api-cert-7.pem';
let dir = '';
let rootPem = '', chainPem = '', leafKey = '', otherRoot = '', noSanChain = '';

const sh = (args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });
function makeChain(name: string, san: string | null, days: number): { chain: string; root: string; key: string } {
  sh(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${name}-ca.key`, '-out', `${name}-ca.pem`, '-subj', `/CN=Test Root ${name}`, '-days', '30', '-addext', 'basicConstraints=critical,CA:TRUE']);
  sh(['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${name}.key`, '-out', `${name}.csr`, '-subj', '/CN=echo-api.amazon.com']);
  writeFileSync(join(dir, `${name}.ext`), san ? `subjectAltName=DNS:${san}\n` : 'basicConstraints=CA:FALSE\n');
  sh(['x509', '-req', '-in', `${name}.csr`, '-CA', `${name}-ca.pem`, '-CAkey', `${name}-ca.key`, '-CAcreateserial', '-out', `${name}.pem`, '-extfile', `${name}.ext`, '-days', String(days)]);
  return { chain: readFileSync(join(dir, `${name}.pem`), 'utf8'), root: readFileSync(join(dir, `${name}-ca.pem`), 'utf8'), key: readFileSync(join(dir, `${name}.key`), 'utf8') };
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'alexa-pki-'));
  const good = makeChain('good', 'echo-api.amazon.com', 10);
  ({ root: rootPem, chain: chainPem, key: leafKey } = good);
  otherRoot = makeChain('other', 'echo-api.amazon.com', 10).root;
  noSanChain = makeChain('nosan', 'example.com', 10).chain;
  T0 = Date.now() + 1500;
}, 120_000); // (several RSA-2048 keygens: slow when the machine is busy)
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let T0 = Date.now(); // reset after the certificates exist (their notBefore is the moment they were made: on a busy machine that is later than module load)
const envelope = (over: Record<string, unknown> = {}, ts = new Date(T0).toISOString()) =>
  Buffer.from(JSON.stringify({ version: '1.0', session: { new: true, sessionId: 'amzn1.echo-api.session.1', application: { applicationId: SKILL }, user: { userId: 'amzn1.ask.account.X' } }, request: { type: 'LaunchRequest', requestId: 'amzn1.echo-api.request.1', timestamp: ts, locale: 'en-US' }, ...over }));
const sign = (body: Buffer, algo = 'sha256') => createSign(algo).update(body).sign(leafKey, 'base64');
const hdrs = (body: Buffer, o: Record<string, string> = {}) => ({ signaturecertchainurl: URL_OK, 'signature-256': sign(body), ...o });
const verifier = (over: { chain?: string; roots?: string[]; skillId?: string; now?: number } = {}) => makeVerifier({ skillId: over.skillId ?? SKILL, now: over.now ?? T0, fetchCert: async () => over.chain ?? chainPem, roots: over.roots ?? [rootPem] });

describe('checkCertUrl (Amazon\'s documented rules)', () => {
  it('accepts the canonical URL, with or without the port', () => {
    expect(checkCertUrl(URL_OK)).toBe(URL_OK);
    expect(checkCertUrl('https://s3.amazonaws.com:443/echo.api/echo-api-cert.pem')).toContain('/echo.api/');
    expect(checkCertUrl('https://S3.AMAZONAWS.COM/echo.api/x.pem')).not.toBeNull();
    expect(checkCertUrl('https://s3.amazonaws.com/echo.api/../echo.api/echo-api-cert.pem')).not.toBeNull();
  });
  it.each([
    'http://s3.amazonaws.com/echo.api/c.pem',
    'https://s3.amazonaws.com:8443/echo.api/c.pem',
    'https://s3.amazonaws.com/EcHo.api/c.pem',
    'https://s3.amazonaws.com/invalid.path/c.pem',
    'https://s3.amazonaws.com/echo.api/../evil/c.pem',
    'https://s3.amazonaws.com.evil.com/echo.api/c.pem',
    'https://evil.com/s3.amazonaws.com/echo.api/c.pem',
    'https://user:pw@s3.amazonaws.com/echo.api/c.pem',
    'https://s3.amazonaws.com@evil.com/echo.api/c.pem',
    'ftp://s3.amazonaws.com/echo.api/c.pem',
    '',
    'not a url',
  ])('rejects %s', (u) => expect(checkCertUrl(u)).toBeNull());
  it('rejects a missing header', () => expect(checkCertUrl(undefined)).toBeNull());
});

describe('verifyAlexaRequest', () => {
  it('accepts a signed, fresh request for our skill', async () => {
    const body = envelope();
    const r = await verifier()(hdrs(body), body);
    expect(r).toMatchObject({ ok: true });
  });
  it('falls back to the SHA-1 Signature header only when Signature-256 is absent', async () => {
    const body = envelope();
    const r = await verifier()({ signaturecertchainurl: URL_OK, signature: sign(body, 'sha1') }, body);
    expect(r.ok).toBe(true);
    const bad = await verifier()({ signaturecertchainurl: URL_OK, 'signature-256': sign(body, 'sha1') }, body);
    expect(bad).toMatchObject({ ok: false, reason: 'signature mismatch' });
  });
  it('refuses a changed body', async () => {
    const body = envelope();
    const other = envelope({ request: { type: 'IntentRequest', requestId: 'x', timestamp: new Date(T0).toISOString() } });
    expect(await verifier()(hdrs(body), other)).toMatchObject({ ok: false, reason: 'signature mismatch' });
  });
  it('refuses a signature from another key', async () => {
    const body = envelope();
    const sig = createSign('sha256').update(body).sign(readFileSync(join(dir, 'other.key'), 'utf8'), 'base64');
    expect(await verifier()({ signaturecertchainurl: URL_OK, 'signature-256': sig }, body)).toMatchObject({ ok: false, reason: 'signature mismatch' });
  });
  it('refuses missing headers and bad URLs', async () => {
    const body = envelope();
    expect(await verifier()({ 'signature-256': sign(body) }, body)).toMatchObject({ ok: false, reason: 'bad certificate url' });
    expect(await verifier()({ signaturecertchainurl: URL_OK }, body)).toMatchObject({ ok: false, reason: 'no signature' });
    expect(await verifier()({ signaturecertchainurl: 'https://evil.com/echo.api/c.pem', 'signature-256': sign(body) }, body)).toMatchObject({ ok: false });
  });
  it('refuses a chain that does not end at a trusted root, lacks the SAN, or is expired', async () => {
    const body = envelope();
    expect(await verifier({ roots: [otherRoot] })(hdrs(body), body)).toMatchObject({ ok: false, reason: 'certificate: chain does not end at a trusted root' });
    expect(await verifier({ chain: noSanChain, roots: [rootPem] })(hdrs(body), body)).toMatchObject({ ok: false });
    // 20 days later the 10-day leaf has expired (the request itself is fresh for that clock)
    const late = T0 + 20 * 86_400_000;
    const fresh = envelope({}, new Date(late).toISOString());
    expect(await verifier({ now: late })(hdrs(fresh), fresh)).toMatchObject({ ok: false, reason: 'certificate: certificate expired or not yet valid' });
    // Node's real root store: our throw-away root is not in it
    expect(await makeVerifier({ skillId: SKILL, now: T0, fetchCert: async () => chainPem })(hdrs(body), body)).toMatchObject({ ok: false });
  });
  it('refuses a timestamp more than 150 s off, either way, or missing', async () => {
    const stale = envelope({}, new Date(T0 - 151_000).toISOString());
    expect(await verifier()(hdrs(stale), stale)).toMatchObject({ ok: false, reason: 'stale or missing timestamp' });
    const future = envelope({}, new Date(T0 + 151_000).toISOString());
    expect(await verifier()(hdrs(future), future)).toMatchObject({ ok: false });
    const edge = envelope({}, new Date(T0 - 149_000).toISOString());
    expect((await verifier()(hdrs(edge), edge)).ok).toBe(true);
    const none = Buffer.from(JSON.stringify({ session: { application: { applicationId: SKILL } }, request: { type: 'LaunchRequest' } }));
    expect(await verifier()(hdrs(none), none)).toMatchObject({ ok: false });
  });
  it('refuses another skill\'s id (session or context)', async () => {
    const other = envelope({ session: { application: { applicationId: 'amzn1.ask.skill.someone-else' } } });
    expect(await verifier()(hdrs(other), other)).toMatchObject({ ok: false, reason: 'wrong skill id' });
    const ctx = Buffer.from(JSON.stringify({ context: { System: { application: { applicationId: SKILL } } }, request: { type: 'IntentRequest', timestamp: new Date(T0).toISOString() } }));
    expect((await verifier()(hdrs(ctx), ctx)).ok).toBe(true);
    const none = Buffer.from(JSON.stringify({ request: { type: 'LaunchRequest', timestamp: new Date(T0).toISOString() } }));
    expect(await verifier()(hdrs(none), none)).toMatchObject({ ok: false, reason: 'wrong skill id' });
  });
  it('refuses a body that is not JSON', async () => {
    const body = Buffer.from('not json');
    expect(await verifier()(hdrs(body), body)).toMatchObject({ ok: false, reason: 'body is not JSON' });
  });
});
