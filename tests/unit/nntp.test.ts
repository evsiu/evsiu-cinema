import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NntpClient, nntpConfigFromEnv, redactor, validMessageId } from '../../server/src/usenet/nntp';
import { inspectYenc } from '../../server/src/usenet/yenc';
import { FakeNntp, buildNzb, yencEncode } from './nntp-fakes';

let srv: FakeNntp;
const clients: NntpClient[] = [];
const mk = (over: Parameters<FakeNntp['cfg']>[0] = {}, logs: string[] = []) => {
  const c = new NntpClient(srv.cfg(over), { sleep: async () => undefined, log: (m, d) => logs.push(`${m} ${JSON.stringify(d ?? {})}`) });
  clients.push(c);
  return c;
};
beforeEach(async () => {
  srv = new FakeNntp();
  await srv.start();
});
afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
  await srv.stop();
});

describe('nntp config', () => {
  it('is off without NNTP_HOST and reads the documented env', () => {
    expect(nntpConfigFromEnv({})).toBeNull();
    const c = nntpConfigFromEnv({ NNTP_HOST: 'news.example', NNTP_USER: 'u', NNTP_PASS: 'p' })!;
    expect([c.host, c.port, c.tls, c.maxConns]).toEqual(['news.example', 563, true, 6]);
    expect(nntpConfigFromEnv({ NNTP_HOST: 'h', NNTP_PROBE_CONNS: '3', NNTP_PORT: '119', NNTP_TLS: 'off' })).toMatchObject({ maxConns: 3, port: 119, tls: false });
    expect(nntpConfigFromEnv({ NNTP_HOST: 'h', NNTP_PROBE_CONNS: '9999' })!.maxConns).toBe(32);
    expect(nntpConfigFromEnv({ NNTP_HOST: 'h', NNTP_PROBE_CONNS: '0' })!.maxConns).toBe(1);
  });
  it('refuses message-ids that could break out of the command line', () => {
    expect(validMessageId('abc.1@news.test')).toBe(true);
    for (const bad of ['a b', 'a\r\nQUIT', 'a>b', '', 'x\u0000']) expect(validMessageId(bad)).toBe(false);
  });
});

describe('NntpClient', () => {
  it('classifies present / missing and pipelines STAT', async () => {
    const nz = buildNzb('a', [{ name: 'movie.mkv', segments: 60 }]);
    srv.publish(nz, (_n, i) => i % 10 === 0);
    const r = await mk().statMany(nz.ids['movie.mkv']);
    expect(r.filter((x) => x.state === 'missing').length).toBe(6);
    expect(r.filter((x) => x.state === 'present').length).toBe(54);
    expect(r.some((x) => x.state === 'error')).toBe(false);
  });

  it('a 502 / too-many-connections greeting is transient: retried, then answered', async () => {
    srv.greetingFailures = 2;
    const nz = buildNzb('b', [{ name: 'x.mkv', segments: 5 }]);
    srv.publish(nz);
    const r = await mk().statMany(nz.ids['x.mkv']);
    expect(r.every((x) => x.state === 'present')).toBe(true);
  });

  it('a provider that stays busy yields error, NEVER missing', async () => {
    srv.alwaysBusy = true;
    const nz = buildNzb('c', [{ name: 'x.mkv', segments: 5 }]);
    srv.publish(nz);
    const r = await mk({ retries: 2 }).statMany(nz.ids['x.mkv']);
    expect(r.map((x) => x.state)).toEqual(Array(5).fill('error'));
    expect(r[0].detail).toMatch(/greeting 502/);
  });

  it('a 502 at login (provider at its connection limit) is transient and is called that, not an auth failure', async () => {
    srv.authError = '502 Too many connections for this account';
    const nz = buildNzb('c2', [{ name: 'x.mkv', segments: 3 }]);
    srv.publish(nz);
    const r = await mk({ retries: 2 }).statMany(nz.ids['x.mkv']);
    expect(r.map((x) => x.state)).toEqual(Array(3).fill('error'));
    expect(r[0].detail).toMatch(/too many connections at login \(502\)/);
    expect(r[0].detail).not.toMatch(/auth failed/);
    srv.authError = null;
    const ok = await mk().statMany(nz.ids['x.mkv']);
    expect(ok.every((x) => x.state === 'present')).toBe(true);
  });

  it('socket resets mid-window are retried; 4xx/5xx other than 430/423 are errors, not missing', async () => {
    srv.resetOnStat = 3;
    const nz = buildNzb('d', [{ name: 'x.mkv', segments: 80 }]);
    srv.publish(nz);
    const ids = nz.ids['x.mkv'];
    srv.statTrouble.add(ids[5]);
    const r = await mk().statMany(ids);
    expect(srv.resets).toBe(3);
    expect(r[5].state).toBe('error');
    expect(r.filter((x) => x.state === 'present').length).toBe(79);
    expect(r.some((x) => x.state === 'missing')).toBe(false);
  });

  it('never opens more sockets than the cap', async () => {
    const nz = buildNzb('e', [{ name: 'big.mkv', segments: 1500 }]);
    srv.publish(nz);
    const c = mk({ maxConns: 3 });
    const r = await c.statMany(nz.ids['big.mkv']);
    expect(r.every((x) => x.state === 'present')).toBe(true);
    expect(srv.peak).toBeLessThanOrEqual(3);
    expect(c.pool.peak).toBeLessThanOrEqual(3);
    // the server enforces it too: with a cap of 2 live connections and 6 allowed, 502s would appear if the client exceeded it
    expect(srv.connections).toBeLessThanOrEqual(3 + 1);
  });

  it('BODY returns the article, 430 is missing, a stall is error', async () => {
    const nz = buildNzb('f', [{ name: 'x.mkv', segments: 3 }]);
    srv.publish(nz, (_n, i) => i === 1);
    const c = mk();
    const ids = nz.ids['x.mkv'];
    const ok = await c.body(ids[0]);
    expect(ok.state).toBe('present');
    expect(inspectYenc(ok.data!).ok).toBe(true);
    expect((await c.body(ids[1])).state).toBe('missing');
    srv.blackhole = true;
    const stalled = await mk({ cmdTimeoutMs: 60, retries: 1 }).body(ids[2]);
    expect(stalled.state).toBe('error');
  });

  it('a wrong login is permanent: error, no hammering, and the password never appears in the detail or the logs', async () => {
    const logs: string[] = [];
    const nz = buildNzb('g', [{ name: 'x.mkv', segments: 4 }]);
    srv.publish(nz);
    const c = new NntpClient(srv.cfg({ pass: 'wrong-hunter2' }), { sleep: async () => undefined, log: (m, d) => logs.push(`${m} ${JSON.stringify(d ?? {})}`) });
    clients.push(c);
    const r = await c.statMany(nz.ids['x.mkv']);
    expect(r.every((x) => x.state === 'error')).toBe(true);
    expect(srv.connections).toBeLessThanOrEqual(2);
    const b = await c.body(nz.ids['x.mkv'][0]);
    const all = JSON.stringify([r, b, logs]);
    expect(all).not.toContain('wrong-hunter2');
    expect(all).toMatch(/auth failed \(481\)/);
  });

  it('redactor scrubs credentials from any text', () => {
    const rd = redactor({ user: 'edison', pass: 'hunter2-secret' });
    expect(rd('481 bad hunter2-secret for edison')).toBe('481 bad *** for ***');
  });

  it('refuses to send an invalid id at all', async () => {
    const r = await mk().statMany(['ok@x', 'bad\r\nQUIT']);
    expect(r[1]).toMatchObject({ state: 'error', detail: 'invalid message-id' });
    expect(srv.commands.some((c) => c.includes('QUIT'))).toBe(false);
  });
});

describe('yEnc inspection', () => {
  const data = Buffer.from('hello yenc world '.repeat(20));
  it('accepts an intact part and flags header / size / crc / truncation problems', () => {
    expect(inspectYenc(yencEncode(data, { name: 'a.mkv' })).ok).toBe(true);
    expect(inspectYenc(yencEncode(data, { name: 'a.mkv', noHeader: true })).reason).toMatch(/ybegin/);
    expect(inspectYenc(yencEncode(data, { name: 'a.mkv', badSize: true })).reason).toMatch(/size mismatch/);
    expect(inspectYenc(yencEncode(data, { name: 'a.mkv', badCrc: true })).reason).toMatch(/crc32/);
    expect(inspectYenc(yencEncode(data, { name: 'a.mkv', truncate: true })).reason).toMatch(/yend/);
  });
  it('stopWhen ends a check at the first answer that settles it, and spreads a small check over every socket (10 Dec: slow "missing" answers)', async () => {
    const nz = buildNzb('sw', [{ name: 'x.mkv', segments: 64 }]);
    srv.publish(nz, () => true); // every article taken down
    srv.missingDelayMs = 150;
    const t0 = Date.now();
    const r = await mk().statMany(nz.ids['x.mkv'], { stopWhen: (x) => x.state === 'missing' });
    const ms = Date.now() - t0;
    expect(r.some((x) => x.state === 'missing')).toBe(true);
    expect(r.filter((x) => x.state === 'error').every((x) => x.detail === 'stopped')).toBe(true);
    expect(ms).toBeLessThan(1_500); // 64 x 150 ms one after another on 3 sockets would be ~3.2 s
    srv.missingDelayMs = 0;
    // the client still works after sockets with answers in flight were dropped
    const again = await mk().statMany(nz.ids['x.mkv'].slice(0, 5));
    expect(again.every((x) => x.state === 'missing')).toBe(true);
  });
  it('a small check uses every allowed socket', async () => {
    const nz = buildNzb('sp', [{ name: 'x.mkv', segments: 64 }]);
    srv.publish(nz);
    const r = await mk().statMany(nz.ids['x.mkv']);
    expect(r.every((x) => x.state === 'present')).toBe(true);
    expect(srv.peak).toBe(6);
  });
});
