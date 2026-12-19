// Settings › Setup row and Settings › Setup › Automatic updates: what an owner sees about updates (Dec 2026: a friend on
// 0.18.4 saw no "Update available" because a failed update's "Needs attention" hid it; the owner's own server, which
// has no updater by design, said "Updater not running")
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readUpdateStatus } from '../../server/src/routes/setup';
import { setupLine } from '../../web/src/pages/setupLine';

describe('Settings › Setup row', () => {
  it('a newer release shows even when the last update failed', () => {
    expect(setupLine(['Updates'], '0.18.6', '0.18.4', false)).toBe('Update available: 0.18.6 · Needs attention: Updates');
    expect(setupLine([], '0.18.6', '0.18.4', false)).toBe('Update available: 0.18.6');
  });
  it('up to date, on a friend install and on a server its deploys keep current', () => {
    expect(setupLine([], '', '0.18.6', false)).toBe('Version 0.18.6 · Up to date');
    expect(setupLine([], '', '0.18.6', true)).toBe('Version 0.18.6 · Kept up to date automatically');
    expect(setupLine(['Jellyfin'], '', '0.18.6', true)).toBe('Needs attention: Jellyfin');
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
});
