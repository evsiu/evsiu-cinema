// Device diagnostics store (server/src/diag.ts): what the TV apps send is validated, kept newest-first and on disk per day.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DiagStore, parseDiag } from '../../server/src/diag';

const dirs: string[] = [];
afterEach(async () => { for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true }); });

describe('parseDiag', () => {
  it('takes a well-formed report and keeps who sent it', () => {
    const r = parseDiag({ device: 'zidoo-abc12345', app: 'com.evsiu.home', version: '0.1.0-main.270', kind: 'anr', body: { stack: 'x' } }, 'p-edison', 5);
    expect(r).toEqual({ at: 5, device: 'zidoo-abc12345', app: 'com.evsiu.home', version: '0.1.0-main.270', kind: 'anr', profile: 'p-edison', body: { stack: 'x' } });
  });
  it('refuses unknown kinds, odd device ids and app names', () => {
    expect(parseDiag({ device: 'zidoo-abc12345', app: 'com.evsiu.home', kind: 'install' }, 'p', 1)).toBeNull();
    expect(parseDiag({ device: '../../etc', app: 'com.evsiu.home', kind: 'log' }, 'p', 1)).toBeNull();
    expect(parseDiag({ device: 'zidoo-abc12345', app: 'Bad App', kind: 'log' }, 'p', 1)).toBeNull();
  });
});

describe('DiagStore', () => {
  it('lists newest first with filters, summarises devices, writes a day file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'diag-'));
    dirs.push(dir);
    const t = Date.UTC(2026, 11, 20, 10);
    const s = new DiagStore(dir, () => t);
    const mk = (at: number, kind: string, app = 'com.evsiu.cinema.tv') => parseDiag({ device: 'zidoo-abc12345', app, version: 'v', kind, body: { at } }, 'p', at)!;
    await s.add(mk(t, 'log'));
    await s.add(mk(t + 1, 'play'));
    await s.add(mk(t + 2, 'anr', 'com.evsiu.home'));
    expect(s.list({}).map((r) => r.kind)).toEqual(['anr', 'play', 'log']);
    expect(s.list({ app: 'com.evsiu.cinema.tv', kind: 'play' })).toHaveLength(1);
    expect(s.list({ since: t + 1 })).toHaveLength(2);
    expect(s.devices().map((d) => [d.app, d.kinds])).toEqual([['com.evsiu.home', { anr: 1 }], ['com.evsiu.cinema.tv', { log: 1, play: 1 }]]);
    const lines = (await readFile(join(dir, '2026-12-20.jsonl'), 'utf8')).trim().split('\n');
    expect(lines).toHaveLength(3);
  });
});
