import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Answer = 'hang' | 'ok' | 'refuse';
let healthz: Answer = 'ok';
let reach: typeof import('../../web/src/app/reach');

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  healthz = 'ok';
  vi.stubGlobal('fetch', vi.fn((_u: string, i?: RequestInit) => new Promise<Response>((ok, no) => {
    if (healthz === 'ok') ok(new Response('{"ok":true}'));
    if (healthz === 'refuse') no(new TypeError('Failed to fetch'));
    i?.signal?.addEventListener('abort', () => no(new DOMException('aborted', 'AbortError')));
  })));
  reach = await import('../../web/src/app/reach');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const never = () => new Promise<Response>(() => undefined);

describe('a server that says nothing', () => {
  it('a quick answer asks nothing extra', async () => {
    await reach.watched(async () => new Response('x'), 'http://tv', true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('a slow page of a server that is there is left alone', async () => {
    let failed = false;
    void reach.watched(never, 'http://tv', true).catch(() => (failed = true));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetch).toHaveBeenCalledWith('http://tv/healthz', expect.anything());
    expect(reach.isSilent()).toBe(false);
    expect(failed).toBe(false);
  });
  it('is told while it hangs or is down, and the old request is asked again once it is back', async () => {
    healthz = 'hang';
    let failed = '';
    void reach.watched(never, '', true).catch((e: Error) => (failed = e.name));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(reach.isSilent()).toBe(true);
    healthz = 'refuse';
    await vi.advanceTimersByTimeAsync(20_000);
    expect(reach.isSilent()).toBe(true);
    expect(failed).toBe('');
    healthz = 'ok';
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reach.isSilent()).toBe(false);
    expect(failed).toBe('TypeError');
  });
  it('something being saved is never sent twice', async () => {
    healthz = 'refuse';
    let failed = false;
    void reach.watched(never, '', false).catch(() => (failed = true));
    await vi.advanceTimersByTimeAsync(10_000);
    healthz = 'ok';
    await vi.advanceTimersByTimeAsync(20_000);
    expect(failed).toBe(false);
  });
});
