import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { masterForSound, parseMediaPlaylist, pickMaster, RewindStore, rewindConfigFromEnv, rewindRole, saveCap, stitchedPlaylist, stitchPlan, joinedPlaylist, type RewindConfig } from '../../server/src/live/rewind';

/** a channel whose server keeps `win` segments of `dur` s; `head` is the newest sequence number */
function channel(o: { win?: number; dur?: number; key?: boolean; ivLess?: boolean; base?: string; noPdt?: boolean } = {}) {
  const win = o.win ?? 5;
  const dur = o.dur ?? 6;
  const base = o.base ?? 'https://cdn.example/ch/720p/';
  let head = 100;
  let restartAt: number | null = null;
  const text = () => {
    const first = Math.max(restartAt ?? 0, head - win + 1);
    const out = ['#EXTM3U', '#EXT-X-VERSION:3', `#EXT-X-TARGETDURATION:${dur}`, `#EXT-X-MEDIA-SEQUENCE:${first}`];
    if (o.key) out.push(`#EXT-X-KEY:METHOD=AES-128,URI="../keys/k1.key"${o.ivLess ? '' : ',IV=0x00000000000000000000000000000001'}`);
    for (let sn = first; sn <= head; sn++) {
      if (sn === 103) out.push('#EXT-X-CUE-OUT:30');
      if (!o.noPdt) out.push(`#EXT-X-PROGRAM-DATE-TIME:2026-12-15T02:00:${String(sn % 60).padStart(2, '0')}.000Z`);
      out.push(`#EXTINF:${dur}.000,`, `seg${sn}.ts?tok=abc`);
    }
    return out.join('\n');
  };
  return {
    base,
    get head() { return head; },
    advance(n = 1) { head += n; },
    restart(sn: number) { head = sn; restartAt = sn - 2; },
    text,
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function store(ch: ReturnType<typeof channel>, over: Partial<RewindConfig> = {}, failing = new Set<string>()) {
  const dir = mkdtempSync(join(tmpdir(), 'rw-'));
  const fetched: string[] = [];
  const s = new RewindStore(
    { dir: join(dir, 'store'), hours: 4, maxBytes: 1e9, idleMs: 60_000, ...over },
    {
      fetchText: async () => ({ text: ch.text(), url: `${ch.base}index.m3u8` }),
      fetchBytes: async (u) => {
        fetched.push(u);
        if ([...failing].some((f) => u.includes(f))) return null;
        return Buffer.from(`bytes of ${u}`);
      },
    },
  );
  return { s, dir, fetched };
}

const stores: RewindStore[] = [];
afterEach(async () => { await Promise.all(stores.splice(0).map((s) => s.close())); });

describe('live rewind store (server/src/live/rewind.ts)', () => {
  it('a Streaming quality step keeps its own copy: a 480p viewer never gets the full-quality copy, nor the other way round (15 Dec)', async () => {
    expect(rewindRole('v')).toBe('v');
    expect(rewindRole('a0')).toBe('a0');
    expect(rewindRole('v', 480)).toBe('v480');
    expect(rewindRole('a0', 480)).toBe('q480a0');
    const ch = channel();
    const { s } = store(ch);
    stores.push(s);
    // the live order that failed: an Auto viewer opens the channel, a 480p viewer opens it ~5 s later (another rendition URL)
    const full = s.track('CBS Sports HQ', rewindRole('v'), 'https://cdn.example/ch/1080p/index.m3u8');
    const small = s.track('CBS Sports HQ', rewindRole('v', 480), 'https://cdn.example/ch/432p/index.m3u8');
    expect(small).not.toBe(full);
    expect(small.src).toBe('https://cdn.example/ch/432p/index.m3u8');
    expect(full.src).toBe('https://cdn.example/ch/1080p/index.m3u8');
    // and the other way round, both while the first is still being watched
    expect(s.track('CBS Sports HQ', rewindRole('v'), 'https://cdn.example/ch/1080p/index.m3u8')).toBe(full);
    expect(s.track('CBS Sports HQ', rewindRole('v', 480), 'https://cdn.example/ch/432p/index.m3u8')).toBe(small);
    expect(small.id).not.toBe(full.id);
  });

  it('config: on by default, 4 h, off with LIVE_REWIND=off', () => {
    expect(rewindConfigFromEnv('/c', {})).toMatchObject({ dir: '/c/live-rewind', hours: 4 });
    expect(rewindConfigFromEnv('/c', { LIVE_REWIND: 'off' })).toBeNull();
    expect(rewindConfigFromEnv('/c', { LIVE_REWIND_HOURS: '2', LIVE_REWIND_GB: '5' })).toMatchObject({ hours: 2, maxBytes: 5 * 1024 ** 3 });
  });

  it('parses a live media playlist: sequence numbers, discontinuities, keys, cue tags', () => {
    const t = ['#EXTM3U', '#EXT-X-TARGETDURATION:6', '#EXT-X-MEDIA-SEQUENCE:50', '#EXT-X-DISCONTINUITY-SEQUENCE:3', '#EXT-X-KEY:METHOD=AES-128,URI="k.key",KEYFORMAT="identity"', '#EXTINF:6,', 'a.ts', '#EXT-X-DISCONTINUITY', '#EXT-X-CUE-OUT:30', '#EXTINF:5.5,', 'b.ts'].join('\n');
    const p = parseMediaPlaylist(t, 'https://x.example/p/index.m3u8')!;
    expect(p.segs.map((s) => [s.sn, s.dseq, s.dur])).toEqual([[50, 3, 6], [51, 4, 5.5]]);
    expect(p.segs[0]!.key).toMatchObject({ method: 'AES-128', uri: 'https://x.example/p/k.key', rest: 'KEYFORMAT="identity"' });
    expect(p.segs[1]!.tags).toEqual(['#EXT-X-CUE-OUT:30']);
    expect(p.segs[1]!.uri).toBe('https://x.example/p/b.ts');
    expect(parseMediaPlaylist('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nv.m3u8', 'https://x.example/')).toBeNull();
  });

  it('keeps the best H.264 rendition and its audio group; drops HEVC, the other rungs and text renditions', () => {
    const m = [
      '#EXTM3U',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",DEFAULT=YES,URI="a/en.m3u8"',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="other",NAME="X",URI="a/x.m3u8"',
      '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="en",URI="s/en.m3u8"',
      '#EXT-X-MEDIA:TYPE=CLOSED-CAPTIONS,GROUP-ID="cc",NAME="CC1",INSTREAM-ID="CC1"',
      '#EXT-X-STREAM-INF:BANDWIDTH=2000000,CODECS="avc1.4d401f,mp4a.40.2",AUDIO="aud"',
      'v720.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=5000000,CODECS="avc1.640028,mp4a.40.2",AUDIO="aud",CLOSED-CAPTIONS="cc"',
      'v1080.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=15000000,CODECS="hvc1.2.4.L150,mp4a.40.2",AUDIO="aud"',
      'v2160.m3u8',
    ].join('\n');
    const p = pickMaster(m, 'https://x.example/ch/master.m3u8', (r) => `/rw/${r}`)!;
    expect(p.video).toBe('https://x.example/ch/v1080.m3u8');
    expect(p.audio).toEqual([{ name: 'English', uri: 'https://x.example/ch/a/en.m3u8' }]);
    expect(p.text).toContain('URI="/rw/a0"');
    expect(p.text).toContain('CLOSED-CAPTIONS');
    expect(p.text).not.toContain('SUBTITLES');
    expect(p.text).not.toContain('v720');
    expect(p.text.match(/#EXT-X-STREAM-INF/g)).toHaveLength(1);
    expect(p.text.trim().split('\n').at(-1)).toBe('/rw/v');
    // the TV app on a 4K HEVC screen keeps the 4K rung
    expect(pickMaster(m, 'https://x.example/ch/master.m3u8', (r) => r, true)!.video).toBe('https://x.example/ch/v2160.m3u8');
  });

  it('a device without Dolby keeps the channel’s AAC version, apart from the Dolby viewers’ copy', () => {
    const v = (bw: number, sound: string, group: string, uri: string) => [`#EXT-X-STREAM-INF:BANDWIDTH=${bw},CODECS="avc1.640028,${sound}",AUDIO="${group}",RESOLUTION=1920x1080`, uri];
    const m = ['#EXTM3U', '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",NAME="English",URI="aac.m3u8"', '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="dd",NAME="English",URI="dd.m3u8"', '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="ddp",NAME="English",URI="ddp.m3u8"',
      ...v(5_000_000, 'mp4a.40.2', 'aac', 'a.m3u8'), ...v(5_400_000, 'ac-3', 'dd', 'd.m3u8'), ...v(5_200_000, 'ec-3', 'ddp', 'e.m3u8')].join('\n');
    const got = (sound?: { ac3: boolean; eac3: boolean }) => { const h = masterForSound(m, sound); return [h.role, pickMaster(h.text, 'https://x.example/', (r) => r)!.audio[0]!.uri.split('/').pop()]; };
    expect(got({ ac3: false, eac3: false })).toEqual(['p', 'aac.m3u8']); // Chrome, Firefox, phones
    expect(got({ ac3: true, eac3: false })).toEqual(['d', 'dd.m3u8']); // Soundbar audio: Dolby Digital
    expect(got({ ac3: true, eac3: true })).toEqual(['', 'dd.m3u8']);
    expect(rewindRole('v', 480, 'p')).not.toBe(rewindRole('v', 480));
    // a channel with Dolby only is left as it is (the player says so, or asks for a conversion)
    const only = ['#EXTM3U', ...v(5_000_000, 'ec-3', 'ddp', 'e.m3u8')].join('\n');
    expect(masterForSound(only, { ac3: false, eac3: false })).toEqual({ text: only, role: '' });
    // no sound named in CODECS: nothing to judge by
    const bare = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nv.m3u8';
    expect(masterForSound(bare, { ac3: false, eac3: false }).text).toBe(bare);
  });

  it('the first playlist is the channel’s own window, then it grows past what the channel keeps', async () => {
    const ch = channel({ win: 5 });
    const { s } = store(ch);
    stores.push(s);
    const t = s.track('ESPN', 'v', `${ch.base}index.m3u8`);
    await t.ready();
    const link = (n: string) => `/rw/${n}`;
    const first = t.playlist(link);
    expect(first).toContain('#EXT-X-MEDIA-SEQUENCE:96'); // same numbering as the channel: an instant, identical start
    expect(first.match(/#EXTINF/g)).toHaveLength(5);
    for (let i = 0; i < 20; i++) {
      ch.advance();
      await (t as unknown as { poll: () => Promise<void> }).poll();
    }
    const later = t.playlist(link);
    expect(later).toContain('#EXT-X-MEDIA-SEQUENCE:96'); // the start stays where the keeping began
    expect(later.match(/#EXTINF/g)).toHaveLength(25); // 25 × 6 s kept while the channel itself keeps 30 s
    expect(later).toContain('/rw/120.ts');
    expect(later).toContain('#EXT-X-CUE-OUT:30'); // the channel's own break markers ride along
    expect(later).toContain('#EXT-X-PROGRAM-DATE-TIME:');
    const f = await t.file('97.ts');
    expect(f?.buf.toString()).toBe('bytes of https://cdn.example/ch/720p/seg97.ts?tok=abc');
    expect(f?.type).toBe('video/mp2t');
  });

  it('two screens on one channel share one keeping', async () => {
    const ch = channel();
    const { s, fetched } = store(ch);
    stores.push(s);
    const a = s.track('ESPN', 'v', `${ch.base}index.m3u8`);
    const b = s.track('espn', 'v', `${ch.base}index.m3u8?other=1`);
    expect(b).toBe(a);
    await a.ready();
    await sleep(20);
    expect(new Set(fetched).size).toBe(fetched.length);
  });

  it('an AES key without an IV keeps working: the numbering is the channel’s own (IV = sequence number)', async () => {
    const ch = channel({ key: true, ivLess: true });
    const { s } = store(ch);
    stores.push(s);
    const t = s.track('Pluto X', 'v', `${ch.base}index.m3u8`);
    await t.ready();
    const pl = t.playlist((n) => `/rw/${n}`);
    expect(pl).toContain('#EXT-X-KEY:METHOD=AES-128,URI="/rw/k0.key"');
    expect(pl).not.toContain('IV=');
    expect(pl).toContain('#EXT-X-MEDIA-SEQUENCE:96');
    expect((await t.file('k0.key'))?.buf.toString()).toBe('bytes of https://cdn.example/ch/keys/k1.key');
  });

  it('a segment that can’t be fetched is listed as a gap, not a stall', async () => {
    const ch = channel();
    const { s } = store(ch, {}, new Set(['seg98.ts']));
    stores.push(s);
    const t = s.track('ESPN', 'v', `${ch.base}index.m3u8`);
    await t.ready();
    expect(await t.file('98.ts')).toBeNull();
    const pl = t.playlist((n) => `/rw/${n}`);
    expect(pl).toMatch(/#EXT-X-GAP\n#EXTINF:6,\n\/rw\/98\.ts/);
  }, 15_000);

  it('a channel that restarts its numbering starts the keeping again (no hole listed)', async () => {
    const ch = channel();
    const { s } = store(ch);
    stores.push(s);
    const t = s.track('ESPN', 'v', `${ch.base}index.m3u8`);
    await t.ready();
    ch.restart(10);
    await (t as unknown as { poll: () => Promise<void> }).poll();
    const pl = t.playlist((n) => `/rw/${n}`);
    expect(pl).toContain('#EXT-X-MEDIA-SEQUENCE:8');
    expect(pl).not.toContain('/rw/100.ts');
  });

  it('time-based retention drops the oldest and deletes its file; an idle channel is deleted whole', async () => {
    let now = 1_000_000;
    const ch = channel();
    const dir = mkdtempSync(join(tmpdir(), 'rw-'));
    const s = new RewindStore({ dir: join(dir, 's'), hours: 0.01, maxBytes: 1e9, idleMs: 60_000 }, { fetchText: async () => ({ text: ch.text(), url: `${ch.base}i.m3u8` }), fetchBytes: async (u) => Buffer.from(u), now: () => now });
    stores.push(s);
    const t = s.track('ESPN', 'v', `${ch.base}i.m3u8`);
    await t.ready();
    await sleep(30);
    now += 40_000; // past 36 s of retention
    ch.advance(5);
    await (t as unknown as { poll: () => Promise<void> }).poll();
    await sleep(30);
    const pl = t.playlist((n) => n);
    expect(pl).not.toContain('\n96.ts');
    expect(pl).toContain('\n105.ts');
    const tdir = join(dir, 's', t.id);
    expect(existsSync(tdir)).toBe(true);
    now += 120_000;
    (s as unknown as { sweep: () => void }).sweep();
    await sleep(50);
    expect(existsSync(tdir)).toBe(false);
    expect(s.byId(t.id)).toBeUndefined();
  });
  it('a starred game is held whole: pieces since kickoff outlive the hours limit until the game ends, then age out as usual', async () => {
    let now = 1_000_000;
    const ch = channel();
    const dir = mkdtempSync(join(tmpdir(), 'rw-'));
    const s = new RewindStore({ dir: join(dir, 's'), hours: 0.01, maxBytes: 1e9, idleMs: 600_000 }, { fetchText: async () => ({ text: ch.text(), url: `${ch.base}i.m3u8` }), fetchBytes: async (u) => Buffer.from(u), now: () => now });
    stores.push(s);
    const t = s.track('ESPN', 's', `${ch.base}i.m3u8`);
    t.hold(now - 60_000, now + 3_600_000); // kickoff a minute ago, ends in an hour
    await t.ready();
    await sleep(30);
    const poll = () => (t as unknown as { poll: () => Promise<void> }).poll();
    now += 40_000; // past 36 s of retention
    ch.advance(5);
    await poll();
    expect(t.playlist((n) => n)).toContain('\n96.ts'); // kept: it is part of the game
    now += 3_700_000; // the game (and its hold) is over
    ch.advance(1);
    await poll();
    expect(t.playlist((n) => n)).not.toContain('\n96.ts');
  });

  it('falling behind the channel (a network blip) keeps the game: the missed pieces are listed as a gap with a discontinuity after it', async () => {
    const ch = channel();
    const { s } = store(ch);
    stores.push(s);
    const t = s.track('ESPN', 'v', `${ch.base}index.m3u8`);
    await t.ready();
    ch.advance(12); // 101..112 published while we weren't looking; the channel now lists 108..112
    await (t as unknown as { poll: () => Promise<void> }).poll();
    const pl = t.playlist((n) => `/rw/${n}`);
    const lines = pl.split('\n');
    expect(pl).toContain('#EXT-X-MEDIA-SEQUENCE:96');
    expect(lines).toContain('/rw/100.ts');
    expect(lines).toContain('/rw/112.ts');
    // 101..107 are gaps, then one discontinuity before 108; numbering stays contiguous for players
    const at = (n: string) => lines.indexOf(n);
    for (let sn = 101; sn <= 107; sn++) expect(lines[at(`/rw/${sn}.ts`) - 2]).toBe('#EXT-X-GAP');
    expect(lines.slice(at('/rw/101.ts'), at('/rw/108.ts')).filter((l) => l === '#EXT-X-DISCONTINUITY')).toHaveLength(1);
    expect(lines.slice(at('/rw/100.ts'), at('/rw/101.ts') + 1)).toContain('#EXT-X-DISCONTINUITY');
  });

  it('a restart or deploy picks a starred game up again: the kept pieces are listed and still play, and keeping carries on', async () => {
    const ch = channel();
    const dir = mkdtempSync(join(tmpdir(), 'rw-'));
    const cfg = { dir: join(dir, 's'), hours: 4, maxBytes: 1e9, idleMs: 600_000 };
    const deps = { fetchText: async () => ({ text: ch.text(), url: `${ch.base}i.m3u8` }), fetchBytes: async (u: string) => Buffer.from(`bytes of ${u}`) };
    const a = new RewindStore(cfg, deps);
    await a.loaded;
    const t = a.track('ESPN', 's', `${ch.base}i.m3u8`);
    t.hold(Date.now() - 60_000, Date.now() + 3_600_000);
    const watched = a.track('NBA TV', 'v', `${ch.base}i.m3u8`); // watched only: not kept across a restart
    await Promise.all([t.ready(), watched.ready()]);
    await sleep(50);
    await t.saveNow();
    // the process stops without deleting anything (a container restart): no close()
    (a as unknown as { sweeper: ReturnType<typeof setInterval> }).sweeper && clearInterval((a as unknown as { sweeper: ReturnType<typeof setInterval> }).sweeper);
    (t as unknown as { stopped: boolean }).stopped = true;
    (watched as unknown as { stopped: boolean }).stopped = true;
    ch.advance(2);
    const b = new RewindStore(cfg, deps);
    stores.push(b);
    await b.loaded;
    expect(existsSync(join(cfg.dir, watched.id))).toBe(false);
    const t2 = b.track('ESPN', 's', `${ch.base}i.m3u8?new-session`);
    await t2.ready();
    await sleep(30);
    const pl = t2.playlist((n) => `/rw/${n}`);
    expect(pl).toContain('#EXT-X-MEDIA-SEQUENCE:96');
    expect(pl).toContain('/rw/102.ts');
    expect(pl).not.toContain('#EXT-X-GAP');
    expect((await t2.file('96.ts'))?.buf.toString()).toBe(`bytes of ${ch.base}seg96.ts?tok=abc`);
    expect(t2.held).toBe(true);
  });

  it('over the size cap, a watched-only copy gives way before a starred game', async () => {
    const ch = channel();
    const dir = mkdtempSync(join(tmpdir(), 'rw-'));
    const s = new RewindStore({ dir: join(dir, 's'), hours: 4, maxBytes: 1e9, idleMs: 600_000 }, { fetchText: async () => ({ text: ch.text(), url: `${ch.base}i.m3u8` }), fetchBytes: async () => Buffer.alloc(1000) });
    stores.push(s);
    const game = s.track('ESPN', 's', `${ch.base}i.m3u8`);
    game.hold(Date.now() - 60_000, Date.now() + 3_600_000);
    const other = s.track('NBA TV', 'v', `${ch.base}i.m3u8`);
    await Promise.all([game.ready(), other.ready()]);
    await sleep(30);
    (s as unknown as { cfg: RewindConfig }).cfg.maxBytes = 9000; // 12 pieces by now, room for 9
    ch.advance(1);
    const poll = (t: typeof game) => (t as unknown as { poll: () => Promise<void> }).poll();
    await poll(game);
    await poll(other);
    await sleep(30); // both new pieces downloaded: 12 kept
    await poll(other);
    await poll(game);
    expect(game.count).toBe(6);
    expect(other.count).toBe(3); // the watched-only copy shed down to its last three pieces
  });

  it('a channel without its own clock gets one (Start from beginning finds the programme by clock): counted back from now, then carried on', async () => {
    let now = Date.parse('2026-12-15T22:30:00Z');
    const ch = channel({ noPdt: true });
    const dir = mkdtempSync(join(tmpdir(), 'rw-'));
    const s = new RewindStore({ dir: join(dir, 's'), hours: 4, maxBytes: 1e9, idleMs: 600_000 }, { fetchText: async () => ({ text: ch.text(), url: `${ch.base}i.m3u8` }), fetchBytes: async (u) => Buffer.from(u), now: () => now });
    stores.push(s);
    const t = s.track('ESPN', 'v', `${ch.base}i.m3u8`);
    await t.ready();
    now += 7_000;
    ch.advance(1);
    await (t as unknown as { poll: () => Promise<void> }).poll();
    const clocks = t.playlist((n) => n).split('\n').filter((l) => l.startsWith('#EXT-X-PROGRAM-DATE-TIME:')).map((l) => Date.parse(l.slice(25)));
    expect(clocks).toHaveLength(6);
    // first window: 96..100 end at the moment they were seen; 101 carries on from 100 (6 s pieces), not from the later poll time
    expect(clocks[4]).toBe(Date.parse('2026-12-15T22:29:54Z'));
    expect(clocks[0]).toBe(Date.parse('2026-12-15T22:29:30Z'));
    expect(clocks[5]).toBe(clocks[4]! + 6000);
  });

  it('a piece a player asks for never waits behind the backlog (cold start is not slower than the plain relay)', async () => {
    const ch = channel({ win: 12 });
    const dir = mkdtempSync(join(tmpdir(), 'rw-'));
    const order: string[] = [];
    const s = new RewindStore(
      { dir: join(dir, 'store'), hours: 4, maxBytes: 1e9, idleMs: 60_000 },
      {
        fetchText: async () => ({ text: ch.text(), url: `${ch.base}index.m3u8` }),
        // every fetch takes 200 ms: the 12-piece backlog alone would take 800 ms through three slots
        fetchBytes: async (u) => { order.push(u); await sleep(200); return Buffer.from(`bytes of ${u}`); },
      },
    );
    stores.push(s);
    const t = s.track('NBA TV', 'v', `${ch.base}index.m3u8`);
    await t.ready();
    const t0 = Date.now();
    const f = await t.file(`${ch.head - 4}.ts`);
    const ms = Date.now() - t0;
    expect(f?.buf.toString()).toContain(`seg${ch.head - 4}.ts`);
    // three fetch rounds of the backlog would be 600+ ms before it; a loaded test machine stretches every sleep, so the order is the real check
    expect(ms).toBeLessThan(700);
    expect(order.findIndex((u) => u.includes(`seg${ch.head - 4}.ts`))).toBeLessThan(4);
  });

  it('Saved games quality: the capped pick is the best rung no taller than the cap, with the full-quality audio group', () => {
    const m = [
      '#EXTM3U',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="hi",NAME="English",URI="a/hi.m3u8"',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="lo",NAME="English",URI="a/lo.m3u8"',
      '#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=640x360,CODECS="avc1.4d401e,mp4a.40.2",AUDIO="lo"',
      'v360.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=2700000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2",AUDIO="lo"',
      'v720.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=4800000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2",AUDIO="hi"',
      'v1080.m3u8',
    ].join('\n');
    const base = 'https://x.example/ch/master.m3u8';
    expect(pickMaster(m, base, (r) => r)!.video).toBe('https://x.example/ch/v1080.m3u8');
    const c = pickMaster(m, base, (r) => r, false, 720)!;
    expect(c.video).toBe('https://x.example/ch/v720.m3u8');
    expect(c.audio).toEqual([{ name: 'English', uri: 'https://x.example/ch/a/hi.m3u8' }]);
    expect(pickMaster(m, base, (r) => r, false, 540)!.video).toBe('https://x.example/ch/v360.m3u8');
    expect(pickMaster(m, base, (r) => r, false, 240)!.video).toBe('https://x.example/ch/v360.m3u8'); // nothing that small: the smallest
    expect(saveCap('720')).toBe(720);
    expect(saveCap('best')).toBeUndefined();
    expect(saveCap(undefined)).toBeUndefined();
  });

  it('a watch of a game saved in a smaller quality lists the saved part first, then the full-quality watch, numbered on', async () => {
    const lo = channel({ win: 5, base: 'https://cdn.example/ch/720p/' });
    const hi = channel({ win: 5, base: 'https://cdn.example/ch/1080p/' });
    const sLo = store(lo);
    stores.push(sLo.s);
    const saved = sLo.s.track('NBA TV', 's', `${lo.base}index.m3u8`);
    await saved.ready();
    // separate audio, kept along with the saved copy from the start (as the keeper does)
    const au = channel({ win: 5, base: 'https://cdn.example/ch/audio/' });
    const sAu = store(au);
    stores.push(sAu.s);
    const a0 = sAu.s.track('NBA TV', 'a0', `${au.base}index.m3u8`);
    await a0.ready();
    const poll = (t: unknown) => (t as { poll(): Promise<void> }).poll();
    for (let i = 0; i < 6; i++) { lo.advance(); hi.advance(); au.advance(); await poll(saved); await poll(a0); }
    const sHi = store(hi);
    stores.push(sHi.s);
    const live = sHi.s.track('NBA TV', 'v', `${hi.base}index.m3u8`);
    await live.ready();
    const L = (n: string) => `/rw/L/${n}`;
    const S = (n: string) => `/rw/S/${n}`;
    const pl = stitchedPlaylist(saved, S, live, L);
    const parsed = parseMediaPlaylist(pl, 'https://bff/x.m3u8')!;
    // saved: 96..106 (5 + 6 polls), watched: 102..106 -> 96..101 saved, then 102..106 watched
    expect(parsed.segs[0]!.sn).toBe(96);
    expect(parsed.segs.map((x) => x.uri.includes('/rw/S/'))).toEqual([true, true, true, true, true, true, false, false, false, false, false]);
    expect(parsed.segs.at(-1)!.sn).toBe(hi.head);
    expect(pl.split('\n').filter((l) => l === '#EXT-X-DISCONTINUITY')).toHaveLength(1);
    // later, the saved part may run out; the numbering and discontinuity count carry on
    const k = live.stitchK!.k;
    expect(k).toBe(1);
    // separate audio (Rally TV): the same step at the same moment, or players find no audio after the join (measured 15 Dec: no picture)
    const apl = joinedPlaylist(a0, (n) => `/rw/A/${n}`, stitchPlan(saved, live));
    const lines = apl.split('\n');
    const at = lines.indexOf('#EXT-X-DISCONTINUITY');
    expect(lines.filter((l) => l === '#EXT-X-DISCONTINUITY')).toHaveLength(1);
    expect(lines.slice(at).find((l) => l.startsWith('/rw/A/'))).toBe(`/rw/A/${live.kept[0]!.sn}.ts`);
    expect(joinedPlaylist(a0, (n) => n, null)).not.toContain('#EXT-X-DISCONTINUITY\n');
    // numbers far apart (another packager): only the watched copy
    const other = channel({ win: 5, base: 'https://cdn.example/ch/other/' });
    other.advance(500);
    const sO = store(other);
    stores.push(sO.s);
    const odd = sO.s.track('NBA TV', 's', `${other.base}index.m3u8`);
    await odd.ready();
    expect(stitchedPlaylist(odd, S, live, L)).toBe(live.playlist(L));
  });
});
