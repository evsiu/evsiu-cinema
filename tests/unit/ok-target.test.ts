// OK presses what the ring is on (9 Dec 2026, Fire TV: ring on Severance, OK opened The Greatest three rows up; ring on Dan Da Dan,
// OK opened Obsession). The pure rules: a web-view click after an OK that lands off the ring is dropped; the echo window covers the
// key coming up too; a page change after an OK that the ring's control did not make is reported.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ECHO_MS, STRAY_MS, noteOk, noteOkUp, pressGuard, strayClick } from '../../web/src/nav/okPress';
import { OK_NAV_MS, mismatch, type OkSnap } from '../../web/src/nav/okAudit';

const src = (p: string) => readFileSync(fileURLToPath(new URL(`../../web/src/${p}`, import.meta.url)), 'utf8');

describe('a key-made click after OK', () => {
  it('off the ring, soon after an OK (down or up): dropped', () => {
    expect(strayClick(false, 1000 + STRAY_MS - 1, 1000, -1e9)).toBe(true);
    expect(strayClick(false, 5000, 1000, 4000)).toBe(true);
  });
  it('on the ring, or long after any OK: left alone', () => {
    expect(strayClick(true, 1100, 1000, 1050)).toBe(false);
    expect(strayClick(false, 1000 + STRAY_MS + 1, 1000, 900)).toBe(false);
  });
  it('the echo window also starts when OK comes up (a press held longer than the window)', () => {
    noteOk(10_000);
    noteOkUp(10_900);
    expect(pressGuard(10_900 + ECHO_MS - 1)).toBe(true);
    expect(pressGuard(10_900 + ECHO_MS + 1)).toBe(false);
    // the app's own el.click() (untrusted) after the key came up is not an echo
    expect(pressGuard(10_000 + ECHO_MS + 10, false)).toBe(false);
  });
});

describe('a page change after OK', () => {
  const snap: OkSnap = { at: 100, ring: 'ROW-ready-0', tile: 'card-tmdb-tv-95396', dom: 'ROW-ready-0', lit: ['ROW-ready-0'] };
  it('made by another control than the ring: reported', () => {
    expect(mismatch(snap, { at: 150, key: 'ROW-new-18', how: 'key-click' }, 300)).toBe(true);
  });
  it('made by the ring, made long after, or not made by a press: not reported', () => {
    expect(mismatch(snap, { at: 150, key: 'ROW-ready-0', how: 'click' }, 300)).toBe(false);
    expect(mismatch(snap, { at: 150, key: 'ROW-new-18', how: 'click' }, 100 + OK_NAV_MS + 1)).toBe(false);
    expect(mismatch(snap, null, 300)).toBe(false);
    expect(mismatch(snap, { at: 50, key: 'ROW-new-18', how: 'click' }, 300)).toBe(false);
  });
});

describe('what OK presses is the engine key, never "the first lit tile"', () => {
  it('Hold-Select takes the ring element', () => {
    const s = src('nav/holdKeys.ts');
    expect(s).toMatch(/const el = ringElement\(\);/);
    expect(s).not.toMatch(/querySelector<HTMLElement>\('\[data-hold\]\[data-focused="true"\]'\)/);
  });
  it('the stray guard and the audit are installed with the D-pad engine, and OK coming up is noted', () => {
    const s = src('nav/spatial.tsx');
    expect(s).toMatch(/installStrayGuard\(\);/);
    expect(s).toMatch(/installOkAudit\(\);/);
    expect(s).toMatch(/if \(isSelectKey\(e\)\) noteOkUp\(\);/);
  });
});
