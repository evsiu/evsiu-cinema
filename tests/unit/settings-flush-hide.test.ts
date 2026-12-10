// A settings change made just before the app is put away still reaches the server (LiveSource.saveSettings): the debounced PUT goes at
// once, as a keepalive request, when the page is hidden or unloads. It used to wait 600 ms and die with the page.
import { describe, expect, it, vi } from 'vitest';

const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};

describe('settings write on hide', () => {
  it('a pending change is PUT with keepalive when the page is hidden, and only once', async () => {
    vi.useFakeTimers();
    const listeners: Record<string, Array<() => void>> = {};
    const on = (t: string, f: () => void) => void (listeners[t] ??= []).push(f);
    const g = globalThis as unknown as Record<string, unknown>;
    g.window = Object.assign(globalThis, { addEventListener: on, removeEventListener: () => undefined });
    const doc = { visibilityState: 'visible', hidden: false, addEventListener: on, removeEventListener: () => undefined };
    g.document = doc;
    g.localStorage = mem();
    g.location = { href: 'http://tv.local/', origin: 'http://tv.local' };
    localStorage.setItem('evsiu.cinema.live.session', JSON.stringify('sess'));
    localStorage.setItem('evsiu.cinema.live.profile', JSON.stringify({ id: 'p1', name: 'E' }));
    const puts: { keepalive?: boolean; body: { settings: { ads?: boolean } } }[] = [];
    g.fetch = vi.fn(async (url: string, init?: { method?: string; body?: string; keepalive?: boolean }) => {
      if (url.endsWith('/api/settings') && init?.method === 'PUT') puts.push({ keepalive: init.keepalive, body: JSON.parse(init.body ?? '{}') });
      const body = url.endsWith('/api/settings') ? { ok: true, at: 1 } : [];
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const { LiveSource } = await import('../../web/src/data/live/LiveSource');
    const s = new LiveSource('');
    s.saveSettings({ ...s.getSettings(), ads: false });
    expect(puts).toHaveLength(0); // debounced
    doc.visibilityState = 'hidden';
    (listeners['visibilitychange'] ?? []).forEach((f) => f());
    await vi.advanceTimersByTimeAsync(0);
    expect(puts).toHaveLength(1);
    expect(puts[0]!.keepalive).toBe(true);
    expect(puts[0]!.body.settings.ads).toBe(false);
    (listeners['pagehide'] ?? []).forEach((f) => f()); // nothing pending any more
    await vi.advanceTimersByTimeAsync(1000); // and the debounce timer was cancelled
    expect(puts).toHaveLength(1);
    vi.useRealTimers();
  });
});
