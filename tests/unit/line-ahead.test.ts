// Away from home the line is measured when a title page opens, so that Play does not wait for it (PR 402).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { whenPicturesIn } from '../../web/src/app/picturesIn';

const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};

describe('the line is measured ahead of a play', () => {
  let away = true, bytes = 4 * 1024 * 1024, probes = 0;
  const seen: string[] = [];
  const bodies: Record<string, unknown>[] = [];
  beforeEach(() => {
    vi.resetModules();
    vi.doMock('../../web/src/app/boot', async (real) => ({ ...(await real<object>()), countedAway: () => away }));
    away = true; bytes = 4 * 1024 * 1024; probes = 0; seen.length = 0; bodies.length = 0;
    const g = globalThis as unknown as Record<string, unknown>;
    g.window ??= globalThis;
    g.document ??= { visibilityState: 'visible', addEventListener: () => undefined, removeEventListener: () => undefined, hidden: false };
    g.localStorage = mem();
    g.location = { href: 'http://tv.local/', origin: 'http://tv.local' };
    localStorage.setItem('evsiu.cinema.live.session', JSON.stringify('sess'));
    localStorage.setItem('evsiu.cinema.live.profile', JSON.stringify({ id: 'p1', name: 'E' }));
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { body?: string }) => {
      if (/\/api\/probe/.test(url)) {
        probes++; seen.push('probe');
        await new Promise((r) => setTimeout(r, 20));
        let left = 1;
        return { ok: true, status: 200, body: { getReader: () => ({ read: async () => (left-- > 0 ? { done: false, value: new Uint8Array(bytes) } : { done: true }) }) } };
      }
      if (/\/api\/play\//.test(url)) { seen.push('play'); bodies.push(JSON.parse(init!.body!)); }
      return new Response(url.includes('/api/play/') ? '{}' : '[]', { status: 200, headers: { 'content-type': 'application/json' } });
    }));
  });
  afterEach(() => { vi.doUnmock('../../web/src/app/boot'); vi.unstubAllGlobals(); vi.useRealTimers(); });
  const source = async () => new (await import('../../web/src/data/live/LiveSource')).LiveSource('');

  it('Play sends the line the title page measured and measures nothing itself', async () => {
    const s = await source();
    await s.measureLine();
    expect(seen).toEqual(['probe']);
    await s.startPlayback('m1').catch(() => undefined);
    await s.measureLine();
    expect(seen).toEqual(['probe', 'play']);
    expect(bodies[0].lineMbps).toBeGreaterThan(100);
  });
  it('a Play pressed while it is being measured joins it; without a title page Play still measures', async () => {
    const s = await source();
    void s.measureLine();
    await s.startPlayback('m1').catch(() => undefined);
    expect(probes).toBe(1);
    expect(bodies[0].lineMbps).toBeGreaterThan(100);
  });
  it('a line that gave no answer is left alone for a few minutes, then tried again', async () => {
    bytes = 1000;
    const s = await source();
    await s.measureLine();
    await s.measureLine();
    await s.startPlayback('m1').catch(() => undefined);
    expect(probes).toBe(1);
    expect(bodies[0].lineMbps).toBeUndefined();
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 4 * 60_000);
    await s.measureLine();
    vi.mocked(Date.now).mockRestore();
    expect(probes).toBe(2);
  });
  it('the player measures alone: one still running for the title page is cut off and says nothing', async () => {
    away = false;
    const s = await source();
    const cut: boolean[] = [];
    vi.mocked(fetch).mockImplementation((async (_: string, init: RequestInit) => {
      const n = cut.push(false) - 1;
      const stopped = new Promise<never>((__, no) => init.signal!.addEventListener('abort', () => { cut[n] = true; no(new Error('aborted')); }));
      let left = 1;
      return { ok: true, status: 200, body: { getReader: () => ({ read: () => (left-- > 0 ? Promise.resolve({ done: false, value: new Uint8Array(n === 0 ? 300_000 : bytes) }) : n === 0 ? stopped : Promise.resolve({ done: true })) }) } };
    }) as unknown as typeof fetch);
    const first = s.measureLine();
    await new Promise((r) => setTimeout(r, 10));
    const mine = await s.clientLinkMbps({ probe: true, force: true });
    await first;
    expect(cut).toEqual([true, false]);
    expect(mine).toBeGreaterThan(100);
    expect(await s.clientLinkMbps({ measured: true })).toBeCloseTo(mine!, 0);
  });
  it('at home: measured once for the player, a play sends no limit-lifting line and never waits for one', async () => {
    away = false;
    const s = await source();
    expect(await s.clientLinkMbps({ measured: true })).toBeNull();
    await s.measureLine();
    await s.measureLine();
    expect(probes).toBe(1);
    expect(await s.clientLinkMbps({ measured: true })).toBeGreaterThan(100);
    await s.startPlayback('m1').catch(() => undefined);
    expect(probes).toBe(1);
    expect(bodies[0].lineMbps).toBeUndefined();
  });
  it('a line measured a while ago is no ground for lowering a picture: it may be another network', async () => {
    away = false;
    const s = await source();
    await s.measureLine();
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 3 * 60_000);
    const old = await s.clientLinkMbps({ measured: true });
    vi.mocked(Date.now).mockRestore();
    expect(old).toBeNull();
  });
});

describe('whenPicturesIn', () => {
  const pic = (complete: boolean, top = 0) => ({ complete, getBoundingClientRect: () => ({ width: 10, top, bottom: top + 10, left: 0, right: 10 }) });
  let images: ReturnType<typeof pic>[] = [];
  beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal('document', { get images() { return images; } }); vi.stubGlobal('innerHeight', 100); vi.stubGlobal('innerWidth', 100); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  it('waits for the pictures on screen, not for those further down', () => {
    const run = vi.fn();
    images = [pic(false), pic(false, 500)];
    whenPicturesIn(run);
    vi.advanceTimersByTime(1000);
    expect(run).not.toHaveBeenCalled();
    images[0].complete = true;
    vi.advanceTimersByTime(300);
    expect(run).toHaveBeenCalledTimes(1);
  });
  it('a picture that never comes does not hold it back for good, and a closed page calls it off', () => {
    const run = vi.fn(), off = vi.fn();
    images = [pic(false)];
    whenPicturesIn(run);
    whenPicturesIn(off)();
    vi.advanceTimersByTime(6000);
    expect(run).toHaveBeenCalledTimes(1);
    expect(off).not.toHaveBeenCalled();
  });
});
