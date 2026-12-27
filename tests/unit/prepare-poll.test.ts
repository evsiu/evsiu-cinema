// The Preparing screen's question to the server is held there until something changes, so "ready" is shown the moment it happens (24 Dec 2026).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextLookMs } from '../../shared/prepare-budget';
import type { PrepareEvent, TitleSummary } from '../../shared/types';

describe('nextLookMs', () => {
  it('asks again at once after a held answer or a change, slowly when the server does not hold', () => {
    expect(nextLookMs({ heldMs: 3000, changed: false, interval: 2000 })).toBe(50);
    expect(nextLookMs({ heldMs: 20, changed: true, interval: 2000 })).toBe(250);
    expect(nextLookMs({ heldMs: 20, changed: false, interval: 2300 })).toBe(2300);
  });
});

describe('LiveSource.prepare', () => {
  afterEach(() => vi.useRealTimers());
  const run = async (hold: boolean) => {
    vi.useFakeTimers();
    const m = new Map<string, string>([['evsiu.cinema.live.session', '"s"'], ['evsiu.cinema.live.profile', '{"id":"p1","name":"E"}']]);
    const g = globalThis as unknown as Record<string, unknown>;
    g.window ??= Object.assign(globalThis, { addEventListener: () => undefined, removeEventListener: () => undefined });
    g.document ??= { visibilityState: 'visible', addEventListener: () => undefined, removeEventListener: () => undefined };
    g.localStorage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
    g.location = { href: 'http://tv.local/', origin: 'http://tv.local' };
    const t0 = Date.now();
    const at = (): PrepareEvent => {
      const t = Date.now() - t0;
      return t < 5000 ? { step: 'searching', progress: 0.2, message: 'a' } : t < 5600 ? { step: 'library', progress: 0.9, message: 'b' } : { step: 'ready', progress: 1, message: 'c' };
    };
    let calls = 0;
    g.fetch = vi.fn(async (url: string) => {
      if (!url.includes('/api/status/')) return new Response(url.includes('/api/request') ? '{}' : '[]', { status: 200 });
      calls++;
      const seen = (new URL(url, 'http://tv.local').searchParams.get('sig') ?? '').split('|')[0];
      for (let i = 0; hold && i < 150 && at().step === seen; i++) await new Promise((r) => setTimeout(r, 20));
      return new Response(JSON.stringify({ titleId: 't', availability: { state: 'preparing' }, event: at() }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const { LiveSource } = await import('../../web/src/data/live/LiveSource');
    let readyAt = 0;
    const stop = new LiveSource('').prepare({ id: 'tmdb-movie-1', title: 'T', kind: 'movie', availability: { state: 'preparing' } } as unknown as TitleSummary, (e) => e.step === 'ready' && (readyAt ||= Date.now() - t0));
    await vi.advanceTimersByTimeAsync(20_000);
    stop();
    return { readyAt, calls };
  };
  it('ready right after another step is seen within half a second', async () => {
    const r = await run(true);
    expect(r.readyAt).toBeGreaterThanOrEqual(5600);
    expect(r.readyAt).toBeLessThan(6100);
    expect(r.calls).toBeLessThan(10);
  });
  it('a server that answers at once every time is not asked in a tight loop', async () => {
    const r = await run(false);
    expect(r.readyAt).toBeGreaterThan(0);
    expect(r.calls).toBeLessThan(8);
  });

  /** an answer that never arrives while the server itself is fine: a phone changed networks (27 Dec 2026) */
  const lose = async (lost: number, during?: (t: number, fire: (type: string) => void) => void) => {
    vi.useFakeTimers();
    const m = new Map<string, string>([['evsiu.cinema.live.session', '"s"'], ['evsiu.cinema.live.profile', '{"id":"p1","name":"E"}']]);
    const on = new Map<string, Set<() => void>>();
    const target = {
      addEventListener: (k: string, f: () => void) => void (on.get(k) ?? on.set(k, new Set()).get(k)!).add(f),
      removeEventListener: (k: string, f: () => void) => void on.get(k)?.delete(f),
    };
    vi.stubGlobal('window', Object.assign(Object.create(globalThis), target));
    vi.stubGlobal('document', { visibilityState: 'visible', ...target });
    vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) });
    vi.stubGlobal('location', { href: 'http://tv.local/', origin: 'http://tv.local' });
    const t0 = Date.now();
    const asks: number[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (!url.includes('/api/status/')) return new Response(/request|healthz/.test(url) ? '{}' : '[]', { status: 200 });
      asks.push(Date.now() - t0);
      if (asks.length <= lost) return new Promise<Response>((_, no) => init?.signal?.addEventListener('abort', () => no(new DOMException('gone', 'AbortError'))));
      return new Response(JSON.stringify({ titleId: 't', availability: { state: 'ready' }, event: { step: 'ready', progress: 1, message: 'c' } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }));
    const { LiveSource } = await import('../../web/src/data/live/LiveSource');
    let readyAt = 0;
    const stop = new LiveSource('').prepare({ id: 'tmdb-movie-1', title: 'T', kind: 'movie', availability: { state: 'preparing' } } as unknown as TitleSummary, (e) => e.step === 'ready' && (readyAt ||= Date.now() - t0));
    for (let t = 0; t < 40_000; t += 500) {
      during?.(t, (k) => on.get(k)?.forEach((f) => f()));
      await vi.advanceTimersByTimeAsync(500);
    }
    stop();
    vi.unstubAllGlobals();
    return { readyAt, asks };
  };
  it('an answer lost on the way is asked for again, with more patience each time', async () => {
    const one = await lose(1);
    expect(one.readyAt).toBeGreaterThan(8900);
    expect(one.readyAt).toBeLessThan(9600);
    expect((await lose(2)).readyAt).toBeLessThan(28_000);
  });
  it('back on a network or on screen: a question from before is asked again at once', async () => {
    const r = await lose(1, (t, fire) => t === 6000 && fire('online'));
    expect(r.readyAt).toBeGreaterThanOrEqual(6000);
    expect(r.readyAt).toBeLessThan(6600);
    // a question asked a moment ago is left alone
    expect((await lose(1, (t, fire) => t === 1000 && fire('visibilitychange'))).readyAt).toBeGreaterThan(8900);
  });
});
