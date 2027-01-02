// A converted film in several qualities (30 Dec 2026: an iPhone away from home, a 7.6 Mbps film on a line that gave 2 to 9, one quality only,
// dry every few seconds): the server's list, whose conversion runs, and the player's choice.
import { describe, expect, it } from 'vitest';
import { LadderPlays, sessionOf, withLadder } from '../../server/src/playback/ladder';
import { LadderChooser, askLadder, climbLadder, type LadderHls } from '../../web/src/player/ladder';

const uri = (bps: number, session = 'ps1') => `main.m3u8?DeviceId=d&VideoCodec=h264&VideoBitrate=${bps}&AudioBitrate=192000&MaxWidth=4096&MaxHeight=2160&PlaySessionId=${session}&SegmentLength=3`;
const master = (bps = 7_808_000, more = '') => `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=${bps + 192_000},AVERAGE-BANDWIDTH=${bps + 192_000},CODECS="avc1.64002A,mp4a.40.2",RESOLUTION=1920x800,FRAME-RATE=23.976\n${uri(bps)}\n${more}`;
const variants = (m: string) => m.split('\n').flatMap((l, i, a) => (l.startsWith('#EXT-X-STREAM-INF') ? [{ inf: l, uri: a[i + 1]! }] : []));

describe('the list of qualities', () => {
  it('keeps the first one as it was and adds lower ones, each a conversion of its own at its own size', () => {
    const v = variants(withLadder(master()));
    expect(v[0]).toEqual(variants(master())[0]);
    expect(v.length).toBeGreaterThanOrEqual(4);
    expect(new Set(v.map((x) => sessionOf(x.uri))).size).toBe(v.length);
    const rate = v.map((x) => Number(/VideoBitrate=(\d+)/.exec(x.uri)![1]));
    const told = v.map((x) => Number(/:BANDWIDTH=(\d+)/.exec(x.inf)![1]));
    for (let i = 1; i < v.length; i++) {
      expect(rate[i]).toBeLessThan(rate[i - 1]!);
      expect(told[i]).toBe(rate[i]! + 192_000);
      const [w, h] = /RESOLUTION=(\d+)x(\d+)/.exec(v[i]!.inf)!.slice(1).map(Number) as [number, number];
      expect(w / h).toBeCloseTo(2.4, 1);
      expect(v[i]!.uri).toContain(`MaxWidth=${w}&MaxHeight=${h}`);
    }
  });
  it('counts from what is really sent when the address allows far more (no limit from the player: 199.6 Mbps for a 26 Mbps play, 2 Jan 2027)', () => {
    const v = variants(withLadder(master(199_616_000), 26));
    expect(v[0]!.uri).toBe(variants(master(199_616_000))[0]!.uri);
    expect(v[0]!.inf).toContain(':BANDWIDTH=26192000,AVERAGE-BANDWIDTH=26192000,');
    const rate = v.slice(1).map((x) => Number(/VideoBitrate=(\d+)/.exec(x.uri)![1]) / 1e6);
    expect(rate).toEqual([16.9, 10.4, 5.2, 2.6]);
    expect(withLadder(master(), 26)).toBe(withLadder(master()));
  });
  it('leaves a list alone that has several already, names no bitrate, or is too low to go lower', () => {
    for (const m of [master(7_808_000, `#EXT-X-STREAM-INF:BANDWIDTH=1\n${uri(1)}\n`), master().replace(/VideoBitrate=\d+&/, ''), master(900_000), '#EXTM3U\n']) expect(withLadder(m)).toBe(m);
  });
});

describe('one conversion at a time', () => {
  const make = () => {
    const stopped: string[] = [];
    const plays = new LadderPlays(async (_t, s) => void stopped.push(s));
    return { plays, stopped };
  };
  it('stops the quality that was left, and says which one to keep alive', async () => {
    const { plays, stopped } = make();
    await plays.piece('ps1', 'ps1', 't');
    expect(stopped).toEqual([]);
    await plays.piece('ps1', 'ps1-q2', 't');
    await plays.piece('ps1', 'ps1-q2', 't');
    expect(stopped).toEqual(['ps1']);
    expect(plays.current('ps1')).toBe('ps1-q2');
    await plays.piece('ps1', 'ps1', 't');
    expect(stopped).toEqual(['ps1', 'ps1-q2']);
    expect(plays.end('ps1')).toEqual(['ps1']);
  });
  it('at the end names the quality it was on; a session of somebody else is none of its business', async () => {
    const { plays, stopped } = make();
    await plays.piece('ps1', 'other-q1', 't');
    expect(stopped).toEqual([]);
    await plays.piece('ps1', 'ps1-q1', 't');
    expect(plays.end('ps1')).toEqual(['ps1', 'ps1-q1']);
    expect(plays.current('ps1')).toBe('ps1');
  });
  it('waits for a conversion that is still being stopped before it starts it again', async () => {
    let free = () => {};
    const plays = new LadderPlays((_t, s) => (s === 'ps1' ? new Promise<void>((r) => (free = r)) : Promise.resolve()));
    await plays.piece('ps1', 'ps1-q1', 't');
    let back = false;
    const p = plays.piece('ps1', 'ps1', 't').then(() => (back = true));
    await new Promise((r) => setTimeout(r, 20));
    expect(back).toBe(false);
    free();
    await p;
    expect(back).toBe(true);
  });
  it('lets the piece go first and the opening part after it, and never holds that part for long', async () => {
    const { plays } = make();
    const order: string[] = [];
    const head = plays.opening('ps1', 'ps1-q1', 2000).then(() => order.push('opening'));
    await plays.piece('ps1', 'ps1-q1', 't').then(() => order.push('piece'));
    await head;
    expect(order).toEqual(['piece', 'opening']);
    const t = Date.now();
    await plays.opening('ps1', 'ps1-q3', 50);
    expect(Date.now() - t).toBeLessThan(1000);
    await plays.opening('ps9', 'ps9', 5000); // the quality a play starts in never waits
    expect(Date.now() - t).toBeLessThan(1000);
  });
});

describe('the player’s choice', () => {
  const RATES = [900_000, 1_700_000, 3_300_000, 5_200_000, 8_000_000];
  const at = (c: LadderChooser, mbps: number, ahead: number, now: number) => c.loaded((mbps * 1e6 * 2) / 8, 2, ahead, now);
  it('starts at the best and stays there on a line that carries it', () => {
    const c = new LadderChooser(RATES);
    for (let t = 0; t < 60; t += 3) expect(at(c, 25, 5, t)).toBe(4);
  });
  it('goes down when the line gives less than the film takes and little is loaded, not while plenty is', () => {
    const c = new LadderChooser(RATES);
    expect(at(c, 4.5, 40, 0)).toBe(4);
    expect(at(c, 4.5, 10, 3)).toBe(2);
  });
  it('comes back up once there is room, and waits longer each time that was too much', () => {
    const c = new LadderChooser(RATES);
    at(c, 4, 5, 0);
    expect(c.level).toBe(2);
    let up = 0;
    for (let t = 3; t < 60 && !up; t += 3) if (at(c, 30, 40, t) === 4) up = t;
    expect(up).toBeGreaterThanOrEqual(8);
    for (const k of [1, 2, 3]) at(c, 1, 5, up + k);
    expect(c.level).toBeLessThan(4);
    const down = up + 3;
    const low = c.level;
    let again = 0;
    for (let t = down + 3; t < down + 200 && !again; t += 3) if (at(c, 30, 40, t) > low) again = t;
    expect(again - down).toBeGreaterThanOrEqual(16);
  });
  it('goes by what the film really takes, not by the limit of its quality: a quiet film is not made softer for nothing', () => {
    const c = new LadderChooser(RATES);
    // 3 Mbps pieces in the 8 Mbps quality, on a line of 5
    for (let t = 0; t < 30; t += 3) expect(c.loaded((3e6 * 3) / 8, (3 * 3) / 5, 6, t, 3)).toBe(4);
    // then a busy scene at the full 8
    expect(c.loaded((8e6 * 3) / 8, (3 * 8) / 5, 6, 30, 3)).toBeLessThan(4);
  });
  it('drops a piece only when a lower one would really be there sooner', () => {
    const slow = { sec: 3, forSec: 2, loaded: 200_000, total: 3_000_000 }; // 0.8 Mbps: 28 s to go
    expect(new LadderChooser(RATES).coming(slow, 1, 0)).toBe(0);
    expect(new LadderChooser(RATES).coming(slow, 40, 0)).toBeNull();
    expect(new LadderChooser(RATES).coming({ ...slow, loaded: 2_800_000 }, 0, 0)).toBeNull();
    expect(new LadderChooser(RATES).coming({ ...slow, forSec: 0.4 }, 0, 0)).toBeNull();
    expect(new LadderChooser(RATES, 0).coming(slow, 0, 0)).toBeNull();
  });
});

describe('in the player', () => {
  const EV = { MANIFEST_PARSED: 'mp', FRAG_LOADING: 'fl', FRAG_LOADED: 'fd', FRAG_BUFFERED: 'fb', FRAG_LOAD_EMERGENCY_ABORTED: 'ab' };
  const fake = (rates: number[]) => {
    const on = new Map<string, (e: string, d: object) => void>();
    const aborted: unknown[] = [];
    const h = { levels: rates.map((bitrate) => ({ bitrate })), startLevel: -1, loadLevel: -1, on: (e: string, f: never) => void on.set(e, f), off: (e: string) => void on.delete(e), trigger: (e: string, d: object) => aborted.push([e, d]) } as unknown as LadderHls;
    return { h, aborted, on, say: (e: string, d: object = {}) => on.get(e)?.(e, d) };
  };
  const video = (ahead: number) => ({ currentTime: 0, buffered: { length: 1, start: () => 0, end: () => ahead } }) as unknown as HTMLVideoElement;
  const frag = (sn: number, bytes: number, sec: number) => ({ type: 'main', sn, level: 1, duration: 3, stats: { loaded: bytes, total: bytes, loading: { start: 0, first: 1000, end: 1000 + sec * 1000 } } });
  it('asks our own server only, never a saved film', () => {
    expect(askLadder('/api/stream/tok/evsiu/master.m3u8')).toBe('/api/stream/tok/evsiu/master.m3u8?ladder=1');
    expect(askLadder('/api/stream/tok/videos/1/master.m3u8?a=b')).toBe('/api/stream/tok/videos/1/master.m3u8?a=b&ladder=1');
    for (const u of ['/offline/x/master.m3u8', 'blob:abc', '/api/stream/tok/movie.mp4']) expect(askLadder(u)).toBe(u);
  });
  it('changes once the piece is in the buffer and lets go of the one hls.js asked for meanwhile', () => {
    const f = fake([2e6, 8e6]);
    const off = climbLadder(f.h, EV, video(4));
    f.say('mp');
    expect(f.h.loadLevel).toBe(1);
    const a = frag(1, 1_500_000, 4); // 3 Mbps
    f.say('fd', { frag: a });
    expect(f.h.loadLevel).toBe(1);
    f.say('fl', { frag: frag(2, 0, 0) });
    f.say('fb', { frag: a });
    expect(f.h.loadLevel).toBe(0);
    expect(f.aborted).toHaveLength(1);
    off();
    expect(f.on.size).toBe(0);
  });
  it('leaves a film of one quality to hls.js', () => {
    const f = fake([8e6]);
    const off = climbLadder(f.h, EV, video(1));
    f.say('mp');
    f.say('fd', { frag: frag(1, 500_000, 4) });
    expect(f.h.loadLevel).toBe(-1);
    off();
  });
});
