// Settings sync between devices compares the BFF's write stamps, never a device clock with the server's (LiveSource.saveSettings / syncSettings).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};

describe('settings sync across devices', () => {
  let serverAt = 0;
  let serverSettings: Record<string, unknown> | null = null;
  const puts: unknown[] = [];
  beforeEach(() => {
    vi.useFakeTimers();
    const g = globalThis as unknown as Record<string, unknown>;
    g.window ??= globalThis;
    g.document ??= { visibilityState: 'visible', addEventListener: () => undefined, removeEventListener: () => undefined, hidden: false };
    g.localStorage = mem();
    g.location = { href: 'http://tv.local/', origin: 'http://tv.local' };
    localStorage.setItem('evsiu.cinema.live.session', JSON.stringify('sess'));
    localStorage.setItem('evsiu.cinema.live.profile', JSON.stringify({ id: 'p1', name: 'E' }));
    g.fetch = vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
      const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } });
      if (url.endsWith('/api/settings') && init?.method === 'PUT') {
        puts.push(JSON.parse(init.body ?? '{}'));
        const b = JSON.parse(init.body ?? '{}') as { settings: Record<string, unknown>; changed?: string[] };
        if (b.changed && serverSettings) {
          const out: Record<string, unknown> = { ...serverSettings };
          for (const k of b.changed) if (k in b.settings) out[k] = b.settings[k]; else delete out[k];
          serverSettings = out;
        } else serverSettings = b.settings;
        serverAt = serverClock();
        return json({ ok: true, at: serverAt, ...(b.changed ? { settings: serverSettings } : {}) });
      }
      if (url.endsWith('/api/settings')) return json({ settings: serverSettings, at: serverAt });
      return json([]);
    });
  });
  afterEach(() => vi.useRealTimers());
  let skewMs = 0;
  const serverClock = () => Date.now() - skewMs;

  it('a TV whose clock runs fast still adopts a newer change made on another device', async () => {
    const { LiveSource } = await import('../../web/src/data/live/LiveSource');
    skewMs = 5 * 60_000; // the TV is 5 min ahead of the NAS
    const tv = new LiveSource('');
    tv.saveSettings({ ...tv.getSettings(), autoplayNext: true });
    await vi.advanceTimersByTimeAsync(700); // the debounced PUT
    expect(puts).toHaveLength(1);
    // a minute later the phone turns autoplay off (the BFF stamps it with its own clock)
    await vi.advanceTimersByTimeAsync(60_000);
    serverSettings = { ...serverSettings, autoplayNext: false };
    serverAt = serverClock();
    let adopted: unknown;
    tv.onSettingsChanged = (s) => void (adopted = s);
    await tv.syncSettings();
    expect((adopted as { autoplayNext?: boolean } | undefined)?.autoplayNext).toBe(false);
    expect(puts).toHaveLength(1); // and the TV did not push its older copy back over it
  });

  it('a device with an older copy sends only what it changed, so teams followed elsewhere survive (R18)', async () => {
    const { LiveSource } = await import('../../web/src/data/live/LiveSource');
    skewMs = 0;
    serverSettings = null;
    const tv = new LiveSource('');
    await vi.advanceTimersByTimeAsync(10);
    // the phone follows a team after the TV loaded its copy
    serverSettings = { ...tv.getSettings(), favoriteTeams: ['nba:14'], sportsWinProb: true };
    serverAt = serverClock();
    puts.length = 0;
    let adopted: { favoriteTeams?: string[]; spoilerFree?: boolean } | undefined;
    tv.onSettingsChanged = (s) => void (adopted = s);
    tv.saveSettings({ ...tv.getSettings(), spoilerFree: !tv.getSettings().spoilerFree });
    await vi.advanceTimersByTimeAsync(700);
    expect(puts).toHaveLength(1);
    expect((puts[0] as { changed: string[] }).changed).toEqual(['spoilerFree']);
    expect(serverSettings).toMatchObject({ favoriteTeams: ['nba:14'], sportsWinProb: true });
    // and the TV takes the merged copy, so its own page shows the team too
    expect(adopted?.favoriteTeams).toEqual(['nba:14']);
    expect(tv.getSettings().favoriteTeams).toEqual(['nba:14']);
  });
});
