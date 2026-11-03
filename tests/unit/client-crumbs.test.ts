import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { crumb, recentCrumbs, safePath, sendClientLog } from '../../web/src/app/crumbs';

describe('client breadcrumbs', () => {
  const calls: { body: string }[] = [];
  beforeEach(() => {
    calls.length = 0;
    vi.stubGlobal('fetch', (_u: string, init: { body: string }) => { calls.push({ body: init.body }); return Promise.resolve(); });
    vi.stubGlobal('navigator', { userAgent: 'test-ua' });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('keeps a bounded ring, newest last, collapsing repeats', () => {
    for (let i = 0; i < 100; i++) crumb('focus', 'tile-' + i);
    crumb('focus', 'tile-99');
    const r = recentCrumbs();
    expect(r.length).toBeLessThanOrEqual(14);
    expect(r[r.length - 1]!.d).toBe('tile-99');
    expect(r.filter((c) => c.d === 'tile-99').length).toBe(1);
  });
  it('clips long text and stays under the byte budget', () => {
    for (let i = 0; i < 30; i++) crumb('x' + i, 'y'.repeat(500));
    const r = recentCrumbs();
    expect(r.every((c) => (c.d?.length ?? 0) <= 60)).toBe(true);
    expect(JSON.stringify(r).length).toBeLessThan(1600);
  });
  it('safePath drops query, hash and long opaque segments', () => {
    expect(safePath('/play/abc?token=SECRET&x=1')).toBe('/play/abc');
    expect(safePath('/a/' + 'z'.repeat(40) + '#frag')).toBe('/a/zzzzzzzz~');
  });
  it('attaches the trail and rate-limits per kind and in total', () => {
    crumb('route', '/home');
    expect(sendClientLog('one')).toBe(true);
    expect(JSON.parse(calls[0]!.body).crumbs.some((c: { k: string }) => c.k === 'route')).toBe(true);
    expect(sendClientLog('one')).toBe(false); // same kind inside the gap
    let sent = 0;
    for (let i = 0; i < 40; i++) if (sendClientLog('k' + i)) sent++;
    expect(sent).toBeLessThan(20); // per-launch cap
  });
});
