// What an owner sees about updates in Settings: the Software update row's words, the words an update ends with, and what the
// server passes on from the updater's files (Dec 2026: a friend on 0.18.4 saw no newer version because a failed update hid it; the
// owner's own server, which has no updater by design, said "Updater not running"; a red dot said nothing at all)
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readUpdateLog, readUpdateStatus } from '../../server/src/routes/setup';
import { parseResult, resultWords, UPDATE_STEPS } from '../../shared/software-update';
import { setupLine, softwareLine } from '../../web/src/pages/setupLine';

describe('Settings rows', () => {
  it('a newer release shows even when the last update failed', () => {
    expect(softwareLine({ update: 'v0.18.6', current: 'v0.18.4', failed: true })).toBe('Version 0.18.6 was not installed');
    expect(softwareLine({ update: 'v0.18.6', current: 'v0.18.4' })).toBe('Version 0.18.6 is available');
    expect(softwareLine({ update: 'v0.18.6', current: 'v0.18.4', updating: true })).toBe('Updating…');
    expect(softwareLine({ current: 'v0.18.4', failed: true })).toBe('The last update failed');
  });
  it('up to date, on a friend install and on a server its deploys keep current', () => {
    expect(softwareLine({ current: 'v0.18.6' })).toBe('Version 0.18.6 · Up to date');
    expect(softwareLine({ current: 'v0.18.6', deploys: true })).toBe('Version 0.18.6 · Updated automatically');
  });
  it('Setup names the services', () => {
    expect(setupLine(['Jellyfin'])).toBe('Needs attention: Jellyfin');
    expect(setupLine(['A', 'B', 'C', 'D'])).toBe('Needs attention: A, B, C +1');
  });
});

describe('how an update ended', () => {
  const script = readFileSync(resolve(__dirname, '../../deploy/home/updater.sh'), 'utf8');
  it('every code the updater writes has its own words', () => {
    const codes = [...script.matchAll(/result (?:later|failed) ([a-z-]+) /g), ...script.matchAll(/go_back "[^"]*" ([a-z-]+)/g), ...script.matchAll(/\b(?:c|why)=([a-z-]+)\b/g)].map((m) => m[1]!);
    expect(new Set(codes).size).toBeGreaterThan(9);
    for (const code of codes) expect(resultWords({ state: 'failed', code, from: 'v1.0.0', to: 'v1.1.0' }).text, code).not.toMatch(/without giving a reason/);
  });
  it("the page's steps are the updater's", () => {
    const steps = [...script.matchAll(/(?:progress|watch_run) update (\d) (\d) /g)];
    expect(new Set(steps.map((m) => m[2]))).toEqual(new Set([String(UPDATE_STEPS.length)]));
    expect([...new Set(steps.map((m) => Number(m[1])))].sort()).toEqual(UPDATE_STEPS.map((_, i) => i + 1));
  });
  it('reads only what it knows', () => {
    expect(parseResult({ at: 1, state: 'failed', code: '<b>', from: 'x', to: 'v1.1.0' })).toEqual({ at: 1, state: 'failed', code: undefined, from: undefined, to: 'v1.1.0' });
    expect(parseResult({ at: 1, state: 'odd' })).toBeUndefined();
    expect(resultWords({ state: 'failed', to: 'v1.1.0' }).title).toBe('Version 1.1.0 was not installed');
  });
});

describe('updater status: expected only where the home stack runs one', () => {
  const old = process.env.EVSIU_UPDATER;
  afterEach(() => {
    if (old === undefined) delete process.env.EVSIU_UPDATER;
    else process.env.EVSIU_UPDATER = old;
  });
  const empty = () => mkdtempSync(join(tmpdir(), 'evsiu-updst-'));
  it('no updater, not a home install (the owner\'s server): not expected, no warning', () => {
    delete process.env.EVSIU_UPDATER;
    expect(readUpdateStatus(empty())).toMatchObject({ present: false, expected: false });
  });
  it('no updater on a home install: expected (Settings warns it stopped)', () => {
    process.env.EVSIU_UPDATER = 'home';
    expect(readUpdateStatus(empty())).toMatchObject({ present: false, expected: true });
  });
  it('an updater that reported: present and expected', () => {
    const d = empty();
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, 'status.json'), JSON.stringify({ current: 'v0.18.4', latest: 'v0.18.6', checkedAt: 1, last: null }));
    expect(readUpdateStatus(d)).toMatchObject({ present: true, expected: true, latest: 'v0.18.6' });
  });
  it('an update that runs shows its bar, one that is over its result; the log never shows a key', () => {
    const d = empty();
    const put = (f: string, x: unknown) => writeFileSync(join(d, f), typeof x === 'string' ? x : JSON.stringify(x));
    put('status.json', { current: 'v0.18.4', latest: 'v0.18.6', checkedAt: 1, last: null });
    put('result.json', { at: 5, state: 'failed', code: 'build', from: 'v0.18.4', to: 'v0.18.6' });
    put('progress-update.json', { job: 'update', step: 3, steps: 7, label: 'Building', frac: 0.5, at: Date.now() });
    expect(readUpdateStatus(d)).toMatchObject({ progress: { step: 3, frac: 0.5 } });
    expect(readUpdateStatus(d).result).toBeUndefined();
    put('progress-update.json', 'gone');
    expect(readUpdateStatus(d).result).toMatchObject({ state: 'failed', code: 'build' });
    put('update.log', `one\ntoken ghp_${'a'.repeat(36)} here\n`);
    expect(readUpdateLog(d)).toEqual(['one', 'token •••• here']);
  });
});
