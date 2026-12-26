import { describe, expect, it, vi } from 'vitest';
import { AltMountWatcher, altMountWatchConfigFromEnv, StageMachine, StatusWaiters, arrEventsConfigFromEnv, hookTokenOk, parseHook, restartGuard } from '../../server/src/arr/arr-events';

describe('hookTokenOk', () => {
  it('accepts only the exact secret, whatever the length', () => {
    expect(hookTokenOk('s3cret', 's3cret')).toBe(true);
    expect(hookTokenOk('s3cre', 's3cret')).toBe(false);
    expect(hookTokenOk('s3cret!', 's3cret')).toBe(false);
    expect(hookTokenOk(undefined, 's3cret')).toBe(false);
    expect(hookTokenOk(['s3cret'], 's3cret')).toBe(false);
    expect(hookTokenOk('', '')).toBe(false);
  });
});

describe('parseHook', () => {
  it('reads ids only; paths, titles and messages never survive', () => {
    const ev = parseHook({ eventType: 'Download', movie: { tmdbId: 603, title: 'EVIL', folderPath: '/etc/passwd' }, movieFile: { path: '/etc/shadow' }, downloadId: 'ABC123' });
    expect(ev).toEqual({ type: 'Download', app: 'radarr', tmdbId: 603, tvdbId: undefined, imdbId: undefined, episodes: [], downloadId: 'ABC123' });
    expect(JSON.stringify(ev)).not.toMatch(/etc|EVIL/);
  });
  it('Sonarr episodes: season / episode numbers and ids, bounded', () => {
    const ev = parseHook({ eventType: 'Grab', series: { tvdbId: 81189, tmdbId: 1396 }, episodes: [{ id: 5, seasonNumber: 1, episodeNumber: 2, title: 'x' }, ...Array.from({ length: 80 }, () => ({}))] });
    expect(ev?.app).toBe('sonarr');
    expect(ev?.episodes.length).toBe(50);
    expect(ev?.episodes[0]).toEqual({ id: 5, season: 1, episode: 2 });
  });
  it('unknown events, junk and hostile numbers are ignored or dropped', () => {
    expect(parseHook(null)).toBeNull();
    expect(parseHook('x')).toBeNull();
    expect(parseHook({ eventType: 'Rename' })).toBeNull();
    expect(parseHook({ eventType: 'Download', movie: { tmdbId: -1 } })?.tmdbId).toBeUndefined();
    expect(parseHook({ eventType: 'Download', movie: { tmdbId: 1.5 } })?.tmdbId).toBeUndefined();
    expect(parseHook({ eventType: 'Download', movie: { tmdbId: '603' } })?.tmdbId).toBeUndefined();
  });
  it('Health keeps level and type, not the message', () => {
    const ev = parseHook({ eventType: 'Health', level: 'warning', type: 'IndexerStatusCheck', message: 'http://secret?apikey=zzz' });
    expect(ev?.health).toEqual({ level: 'warning', type: 'IndexerStatusCheck' });
    expect(JSON.stringify(ev)).not.toContain('zzz');
  });
});

describe('StageMachine', () => {
  it('moves forward only and says whether it moved', () => {
    const m = new StageMachine();
    expect(m.advance('tv:1', 'grabbed')).toBe(true);
    expect(m.advance('tv:1', 'grabbed')).toBe(false);
    expect(m.advance('tv:1', 'searching')).toBe(false);
    expect(m.advance('tv:1', 'importing')).toBe(true);
    expect(m.get('tv:1')).toBe('importing');
    m.reset('tv:1');
    expect(m.advance('tv:1', 'searching')).toBe(true);
  });
  it('flags an item that needs a human and keeps the stage', () => {
    const m = new StageMachine();
    m.advance('movie:1', 'grabbed');
    m.flag('movie:1', 'ManualInteractionRequired');
    expect(m.get('movie:1')).toBe('grabbed');
    expect(m.attention('movie:1')).toBe('ManualInteractionRequired');
  });
  it('expires', () => {
    let t = 0;
    const m = new StageMachine(1000, () => t);
    m.advance('a', 'ready');
    t = 1500;
    expect(m.get('a')).toBeUndefined();
  });
});

describe('StatusWaiters', () => {
  it('wakes the waiters of one item, times out the rest', async () => {
    const w = new StatusWaiters();
    const a = w.wait('movie:1', 5000);
    const b = w.wait('movie:2', 40);
    w.notify('movie:1');
    expect(await a).toBe(true);
    expect(await b).toBe(false);
    expect(w.waiting).toBe(0);
  });
  it('a wake that lands while the status is being read is not lost: wait(since) answers at once (9 Dec)', async () => {
    let t = 1000;
    const w = new StatusWaiters(300, () => t);
    const readAt = t;
    t += 400;
    w.notify('movie:1'); // the import event arrives during the first read
    t += 300;
    const t0 = Date.now();
    expect(await w.wait('movie:1', 3000, readAt)).toBe(true);
    expect(Date.now() - t0).toBeLessThan(50);
    expect(await w.wait('movie:2', 30, readAt)).toBe(false); // another item's event does not count
    expect(await w.wait('movie:1', 30, t)).toBe(false); // nothing new since the second read
  });
  it('notify() without a key wakes everyone; a full house answers at once', async () => {
    const w = new StatusWaiters(2);
    const a = w.wait('x', 5000);
    const b = w.wait('y', 5000);
    expect(await w.wait('z', 5000)).toBe(false);
    w.notify();
    expect(await Promise.all([a, b])).toEqual([true, true]);
  });
});

describe('restartGuard', () => {
  it('refuses while streaming or within 15 min of a playback report', () => {
    const now = 1_000_000_000;
    expect(restartGuard({ streams: 1, lastReportAt: 0, now }).allowed).toBe(false);
    expect(restartGuard({ streams: 0, lastReportAt: now - 14 * 60_000, now }).allowed).toBe(false);
    expect(restartGuard({ streams: 0, lastReportAt: now - 16 * 60_000, now }).allowed).toBe(true);
    expect(restartGuard({ streams: 0, lastReportAt: 0, now }).allowed).toBe(true);
  });
});

describe('config', () => {
  it('has kill switches', () => {
    expect(arrEventsConfigFromEnv({ ARR_EVENTS: 'off', ALTMOUNT_WATCH: 'off', STATUS_WAIT: 'off', JF_DIRECT_REFRESH: 'off' } as never)).toMatchObject({ extra: false, watch: false, statusWait: false, directRefresh: false });
    expect(arrEventsConfigFromEnv({} as never)).toMatchObject({ extra: true, watch: true, statusWait: true, maxBodyBytes: 65536, watchPollMs: 400 });
  });
});

describe('AltMountWatcher', () => {
  const mk = (slots: () => unknown[], opts: { exists?: (p: string) => Promise<boolean>; pathWaitMs?: number } = {}) => {
    const calls: { url: string; method: string; body?: string }[] = [];
    const now = Date.now();
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body as string | undefined });
      if (String(url).includes('/sabnzbd/api')) return new Response(JSON.stringify({ history: { slots: slots() } }), { status: 200 });
      return new Response('{}', { status: 201 });
    }) as unknown as typeof fetch;
    const kicked: unknown[] = [];
    const w = new AltMountWatcher({ url: 'http://am:8080', apiKey: 'K', pathMap: [['/mnt/altmount', '/mnt/remote']], timeoutMs: 2000, pollMs: 400, pathWaitMs: opts.pathWaitMs ?? 1000 }, {
      fetchImpl,
      arrs: () => ({ sonarr: { url: 'http://sonarr:8989', apiKey: 'SK' }, radarr: { url: 'http://radarr:7878', apiKey: 'RK' } }),
      exists: opts.exists ?? (async () => true),
      onKicked: (i) => kicked.push(i),
    });
    return { w, calls, kicked, now };
  };
  const doneNow = () => Math.floor(Date.now() / 1000);

  it('kicks Sonarr (and only Sonarr) the moment a tv item completes and its path is visible', async () => {
    const { w, calls, kicked } = mk(() => [{ nzo_id: 'n1', status: 'Completed', storage: '/mnt/altmount/tv/Show.S01E01', category: 'tv', completed: doneNow() }]);
    await w.tick(); // first tick primes; a completion within the last 2 min still counts
    const kick = calls.filter((c) => c.method === 'POST');
    expect(kick).toHaveLength(1);
    expect(kick[0].url).toBe('http://sonarr:8989/api/v3/command');
    expect(JSON.parse(kick[0].body!)).toEqual({ name: 'RefreshMonitoredDownloads' });
    expect(kicked).toHaveLength(1);
    await w.tick(); // the same item is never kicked twice
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });

  it('tells the arr at once when AltMount gave a copy up, once, and warms nothing (The Odyssey, 22 Dec)', async () => {
    const { w, calls, kicked } = mk(() => [{ nzo_id: 'f1', status: 'Failed', storage: '', category: 'movies', completed: doneNow() }]);
    await w.tick();
    await w.tick();
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.url)).toEqual(['http://radarr:7878/api/v3/command']);
    expect(kicked).toHaveLength(0);
  });

  it('waits for the path to appear (mapped to the BFF mount) before kicking', async () => {
    const seen: string[] = [];
    let n = 0;
    const { w, calls } = mk(() => [{ nzo_id: 'n2', status: 'Completed', storage: '/mnt/altmount/movies/Film.2024', category: 'movies', completed: doneNow() }], {
      exists: async (p) => { seen.push(p); return ++n >= 3; },
    });
    await w.tick();
    expect(seen[0]).toBe('/mnt/remote/movies/Film.2024');
    expect(n).toBeGreaterThanOrEqual(3);
    expect(calls.find((c) => c.method === 'POST')?.url).toBe('http://radarr:7878/api/v3/command');
  });

  it('a path that never appears does not block the kick forever', async () => {
    const { w, calls, kicked } = mk(() => [{ nzo_id: 'n3', status: 'Completed', storage: '/mnt/altmount/x', category: 'tv', completed: doneNow() }], { exists: async () => false, pathWaitMs: 300 });
    await w.tick();
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
    expect(w.counters.pathTimeouts).toBe(1);
    expect((kicked[0] as { visible: boolean }).visible).toBe(false);
  });

  it('old history and unfinished items are not news; unknown category kicks both arrs', async () => {
    const { w, calls } = mk(() => [
      { nzo_id: 'old', status: 'Completed', storage: '/mnt/altmount/a', category: 'tv', completed: doneNow() - 3600 },
      { nzo_id: 'run', status: 'Downloading', storage: '/mnt/altmount/b', category: 'tv', completed: doneNow() },
      { nzo_id: 'any', status: 'Completed', storage: '/mnt/altmount/c', category: '', completed: doneNow() },
    ]);
    await w.tick();
    const urls = calls.filter((c) => c.method === 'POST').map((c) => c.url).sort();
    expect(urls).toEqual(['http://radarr:7878/api/v3/command', 'http://sonarr:8989/api/v3/command']);
  });

  it('kicks again while the arr still waits to import (its first try failed), and stops once it is imported', async () => {
    const posts: string[] = [];
    let queueReads = 0;
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.includes('/sabnzbd/api')) return new Response(JSON.stringify({ history: { slots: [{ nzo_id: 'ABC', status: 'Completed', storage: '', category: 'movies', completed: doneNow() }] } }), { status: 200 });
      if (u.includes('/api/v3/queue')) {
        queueReads++;
        // 1st read: the arr's import failed (ffprobe could not read the file yet); 2nd: importing; 3rd: gone = imported
        const recs = queueReads === 1 ? [{ downloadId: 'abc', trackedDownloadState: 'importBlocked' }] : queueReads === 2 ? [{ downloadId: 'abc', trackedDownloadState: 'importing' }] : [{ downloadId: 'other', trackedDownloadState: 'importBlocked' }];
        return new Response(JSON.stringify({ records: recs }), { status: 200 });
      }
      if (init?.method === 'POST') posts.push(u);
      return new Response('{}', { status: 201 });
    }) as unknown as typeof fetch;
    const w = new AltMountWatcher({ url: 'http://am:8080', apiKey: 'K', pathMap: [], timeoutMs: 2000, pollMs: 400, pathWaitMs: 0, rekickMs: [5, 5, 5, 5, 5] }, {
      fetchImpl,
      arrs: () => ({ radarr: { url: 'http://radarr:7878', apiKey: 'RK' } }),
    });
    await w.tick();
    await new Promise((r) => setTimeout(r, 120));
    expect(posts).toEqual(['http://radarr:7878/api/v3/command', 'http://radarr:7878/api/v3/command']);
    expect(w.counters.rekicks).toBe(1);
    expect(w.counters.rekickImported).toBe(1);
    expect(queueReads).toBe(3);
  });

  it('warms only what the import reads at the kick; the long head waits until the arr has imported (Spirited Away, 11 Dec)', async () => {
    const phases: string[] = [];
    const imported: { nzoId: string; arr: string; ms: number }[] = [];
    let queueReads = 0;
    const fetchImpl = (async (url: string) => {
      const u = String(url);
      if (u.includes('/sabnzbd/api')) return new Response(JSON.stringify({ history: { slots: [{ nzo_id: 'SA1', status: 'Completed', storage: '/mnt/altmount/movies/Spirited.Away', category: 'movies', completed: doneNow() }] } }), { status: 200 });
      if (u.includes('/api/v3/queue')) {
        queueReads++;
        phases.push(`queue${queueReads}`);
        // still importing (Radarr's ffprobe is reading the head) for three reads, then gone = imported
        return new Response(JSON.stringify({ records: queueReads <= 3 ? [{ downloadId: 'sa1', trackedDownloadState: 'importing' }] : [] }), { status: 200 });
      }
      return new Response('{}', { status: 201 });
    }) as unknown as typeof fetch;
    const w = new AltMountWatcher({ url: 'http://am:8080', apiKey: 'K', pathMap: [['/mnt/altmount', '/mnt/remote']], timeoutMs: 2000, pollMs: 400, pathWaitMs: 0, rekickMs: [5, 5, 5, 5, 5, 5] }, {
      fetchImpl,
      arrs: () => ({ radarr: { url: 'http://radarr:7878', apiKey: 'RK' } }),
      exists: async () => true,
      prewarm: async (dir, phase) => { phases.push(`${phase}:${dir}`); },
      fullPrewarmAfterMs: 5_000,
      onImported: (i) => imported.push(i),
    });
    await w.tick();
    await new Promise((r) => setTimeout(r, 150));
    expect(phases[0]).toBe('import:/mnt/remote/movies/Spirited.Away');
    const full = phases.indexOf('full:/mnt/remote/movies/Spirited.Away');
    expect(full).toBeGreaterThan(phases.indexOf('queue4')); // only after the queue no longer lists it
    expect(phases.filter((p) => p.startsWith('full:'))).toHaveLength(1);
    expect(imported).toHaveLength(1);
    expect(imported[0]).toMatchObject({ nzoId: 'SA1', arr: 'radarr' });
    expect(imported[0].ms).toBeGreaterThanOrEqual(0);
  });

  it('with no import report the long head still starts after fullPrewarmAfterMs; a failed import read does not block it', async () => {
    const phases: string[] = [];
    const fetchImpl = (async (url: string) => {
      if (String(url).includes('/sabnzbd/api')) return new Response(JSON.stringify({ history: { slots: [{ nzo_id: 'X9', status: 'Completed', storage: '/mnt/altmount/movies/Film', category: 'movies', completed: doneNow() }] } }), { status: 200 });
      return new Response('{}', { status: 201 });
    }) as unknown as typeof fetch;
    const w = new AltMountWatcher({ url: 'http://am:8080', apiKey: 'K', pathMap: [], timeoutMs: 2000, pollMs: 400, pathWaitMs: 0, rekickMs: [] }, {
      fetchImpl,
      arrs: () => ({ radarr: { url: 'http://radarr:7878', apiKey: 'RK' } }),
      exists: async () => true,
      prewarm: async (_dir, phase) => { phases.push(phase); if (phase === 'import') throw new Error('mount gave up'); },
      fullPrewarmAfterMs: 60,
    });
    await w.tick();
    expect(phases).toEqual(['import']);
    await new Promise((r) => setTimeout(r, 30));
    expect(phases).toEqual(['import']);
    await new Promise((r) => setTimeout(r, 80));
    expect(phases).toEqual(['import', 'full']);
  });

  it('a short ask (a status read) never cuts a longer one, and after a restart it alone brings the kick (26 Dec)', async () => {
    vi.useFakeTimers();
    try {
      const { w, calls } = mk(() => [{ nzo_id: 'r1', status: 'Completed', storage: '', category: 'tv', completed: doneNow() - 20 }]);
      w.activate('tv:1', 30_000); // a new process: nothing else knows about the request
      await vi.advanceTimersByTimeAsync(500);
      expect(calls.filter((c) => c.method === 'POST' && c.url === 'http://sonarr:8989/api/v3/command').length).toBeGreaterThanOrEqual(1);
      await vi.advanceTimersByTimeAsync(31_000);
      expect(w.activeCount).toBe(0);
      w.activate('tv:1');
      w.activate('tv:1', 30_000);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(w.activeCount).toBe(1);
      w.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('ALTMOUNT_REKICK=off keeps the single kick', () => {
    expect(altMountWatchConfigFromEnv({ ALTMOUNT_URL: 'http://am', ALTMOUNT_API_KEY: 'k', ALTMOUNT_REKICK: 'off' })?.rekickMs).toEqual([]);
    expect(altMountWatchConfigFromEnv({ ALTMOUNT_URL: 'http://am', ALTMOUNT_API_KEY: 'k' })?.rekickMs).toBeUndefined();
  });

  it('polls only while a request is active, and a failing AltMount is just counted', async () => {
    vi.useFakeTimers();
    try {
      const { w, calls } = mk(() => []);
      await vi.advanceTimersByTimeAsync(2000);
      expect(calls).toHaveLength(0);
      w.activate('tv:1');
      await vi.advanceTimersByTimeAsync(1300);
      expect(calls.length).toBeGreaterThanOrEqual(3);
      w.release('tv:1');
      const n = calls.length;
      await vi.advanceTimersByTimeAsync(3000);
      expect(calls.length).toBeLessThanOrEqual(n + 1);
      w.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('prewarmPlan', () => {
  it('import phase = the arr probe bytes (64 MB, 2 at a time, tail); full = the long head, 6 at a time, no tail; streaming = small import read only', async () => {
    const { prewarmPlan } = await import('../../server/src/arr/arr-events');
    expect(prewarmPlan('import', false, {})).toEqual({ mb: 64, tailMb: 16, par: 2 });
    expect(prewarmPlan('full', false, {})).toEqual({ mb: 768, tailMb: 0, par: 6 });
    expect(prewarmPlan('import', true, {})).toEqual({ mb: 48, tailMb: 16, par: 1 });
    expect(prewarmPlan('full', true, {})).toBeNull();
    expect(prewarmPlan('full', false, { ALTMOUNT_PREWARM_MB: '0' })).toBeNull();
    expect(prewarmPlan('import', false, { ALTMOUNT_PREWARM_IMPORT_MB: '96', ALTMOUNT_PREWARM_TAIL_MB: '8' })).toEqual({ mb: 96, tailMb: 8, par: 2 });
    expect(prewarmPlan('full', false, { ALTMOUNT_PREWARM_MB: 'junk', ALTMOUNT_PREWARM_PAR: '3' })).toEqual({ mb: 768, tailMb: 0, par: 3 });
  });
});

describe('prewarmHead', () => {
  it('reads the head of the largest video one level deep and tolerates missing paths', async () => {
    const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { prewarmHead } = await import('../../server/src/arr/arr-events');
    const root = await mkdtemp(`${tmpdir()}/prewarm-`);
    try {
      await mkdir(`${root}/Movie (2024)`);
      await writeFile(`${root}/Movie (2024)/sample.mkv`, Buffer.alloc(1024));
      await writeFile(`${root}/Movie (2024)/movie.mkv`, Buffer.alloc(6 * 1024 * 1024));
      await writeFile(`${root}/notes.txt`, 'x');
      const MB = 1024 * 1024;
      await expect(prewarmHead(root, 1)).resolves.toBe(MB);
      // head and tail of the 6 MB file: 1 MB + the last 2 MB; overlapping spans never read a byte twice
      await expect(prewarmHead(root, 1, 2)).resolves.toBe(3 * MB);
      await expect(prewarmHead(root, 5, 4)).resolves.toBe(6 * MB);
      await expect(prewarmHead(`${root}/Movie (2024)/movie.mkv`, 48)).resolves.toBe(6 * MB);
      // parallel pieces read the same bytes once
      await expect(prewarmHead(root, 5, 0, 4)).resolves.toBe(5 * MB);
      await expect(prewarmHead(root, 48, 0, 6)).resolves.toBe(6 * MB);
      await expect(prewarmHead(`${root}/missing`, 48)).resolves.toBe(0);
      await expect(prewarmHead(root, 0)).resolves.toBe(0);
      // a play that starts meanwhile stops the read at the next 4 MB (12 Dec 2026, Spider-Man: the head warm ate the home line)
      let reads = 0;
      await expect(prewarmHead(root, 6, 0, 1, () => reads++ >= 1)).resolves.toBe(4 * MB);
      await expect(prewarmHead(root, 6, 2, 2, () => true)).resolves.toBe(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
