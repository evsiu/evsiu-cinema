import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isLite, liteStaleFor, recoverLite, bootPendingVerdict } from '../../web/src/app/diag';

const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }; };

describe('lite flag', () => {
  beforeEach(() => { (globalThis as unknown as { localStorage: unknown }).localStorage = mem(); });
  it('a flag from an older build is cleared once, on the first launch of a new build', () => {
    localStorage.setItem('evsiu-lite', '1');
    expect(isLite()).toBe(true);
    expect(recoverLite('b2')).toBe(true);
    expect(isLite()).toBe(false);
    localStorage.setItem('evsiu-lite', '1'); // chosen again on this build: kept
    expect(recoverLite('b2')).toBe(false);
    expect(isLite()).toBe(true);
  });
  it('an auto flag is cleared too', () => {
    localStorage.setItem('evsiu-lite', `auto:${Date.now()}`);
    expect(recoverLite('b3')).toBe(true);
    expect(localStorage.getItem('evsiu-lite')).toBeNull();
  });
  it('stale check', () => { expect(liteStaleFor(null, 'x')).toBe(true); expect(liteStaleFor('x', 'x')).toBe(false); });
  it('a launch that never painted is still detected (for the log)', () => {
    expect(bootPendingVerdict('1', Date.now()).neverPainted).toBe(true);
  });
});

describe('boot painted report', () => {
  beforeEach(() => { (globalThis as unknown as { localStorage: unknown }).localStorage = mem(); });
  it('posts once per launch, however often Home is shown again', async () => {
    vi.resetModules();
    const sent: string[] = [];
    vi.doMock('../../web/src/app/crumbs', () => ({ crumb: () => undefined, installCrumbs: () => undefined, sendClientLog: (what: string) => void sent.push(what) }));
    const d = await import('../../web/src/app/diag');
    vi.useFakeTimers();
    localStorage.setItem('evsiu-boot-pending', '1');
    d.markPainted('home');
    expect(localStorage.getItem('evsiu-boot-pending')).toBeNull();
    d.markPainted('home');
    d.markPainted('home');
    // the report (with its GPU name) waits until the page has settled, off the first frames of Home
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(3000);
    expect(sent).toEqual(['boot:painted:home']);
    vi.useRealTimers();
    vi.doUnmock('../../web/src/app/crumbs');
  });
});
