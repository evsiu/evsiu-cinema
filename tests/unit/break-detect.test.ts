import { describe, expect, it } from 'vitest';
import fx from '../fixtures/break-detect/cnn-features.json';
import { BreakDetector, BreakMachine, enabledProfiles, frameFeatures, FRAME_BYTES, FRAME_H, FRAME_W, MAX_BREAK_SEC, PROFILES, type Feat, type Profile } from '../../server/src/ads/breakdetect';

interface Rec { profile: string; truth: [number, number][]; live: number[]; plate: number[]; plateRed: number[]; ltWhite: number[]; tick: number[]; left: number[]; centre: number[] }
const recs = fx.recordings as unknown as Record<string, Rec>;
const featAt = (r: Rec, i: number): Feat => ({ live: r.live[i]! / 1000, plate: r.plate[i]! / 1000, plateRed: r.plateRed[i]! / 1000, ltWhite: r.ltWhite[i]! / 1000, tick: r.tick[i]! / 1000, left: r.left[i]! / 10, centre: r.centre[i]! / 10 });
const run = (r: Rec) => {
  const m = new BreakMachine(PROFILES[r.profile]!);
  for (let i = 0; i < r.live.length; i++) m.push(i * 0.5, featAt(r, i));
  return m.spans.map((s) => ({ start: s.start, end: s.end ?? r.live.length * 0.5 }));
};
/** seconds inside / outside the hand-labelled breaks that the detector covers */
const score = (r: Rec) => {
  const n = r.live.length;
  const spans = run(r);
  const covered = new Uint8Array(n);
  for (const s of spans) for (let i = Math.floor(s.start * 2); i < Math.min(n, Math.floor(s.end * 2)); i++) covered[i] = 1;
  const truth = new Uint8Array(n);
  for (const [a, b] of r.truth) for (let i = Math.floor(a * 2); i < Math.min(n, Math.floor(b * 2)); i++) truth[i] = 1;
  let tp = 0, fp = 0, fn = 0, prog = 0;
  for (let i = 0; i < n; i++) {
    if (covered[i] && truth[i]) tp++;
    else if (covered[i]) fp++;
    else if (truth[i]) fn++;
    if (!truth[i]) prog++;
  }
  return { spans, tp: tp / 2, fp: fp / 2, fn: fn / 2, prog: prog / 2 };
};

describe('break detection on recordings of the real CNN feeds (2026-11-03)', () => {
  it('USN feed: every break found, never a second of programme covered (holdout recording included)', () => {
    for (const k of ['Uold', 'Unew']) {
      const s = score(recs[k]!);
      expect(s.fp, k).toBe(0);
      expect(s.tp / (s.tp + s.fn), k).toBeGreaterThan(0.94);
    }
    const o = run(recs.Unew!);
    expect(o).toHaveLength(2);
    // starts within 6 s of the hand label, ends within 5 s
    expect(Math.abs(o[0]!.start - 485)).toBeLessThan(6);
    expect(Math.abs(o[1]!.start - 1932)).toBeLessThan(7);
    expect(Math.abs(o[0]!.end - 720)).toBeLessThan(5);
    expect(Math.abs(o[1]!.end - 2170)).toBeLessThan(5);
  });

  it('FAST feed: breaks found; the only programme seconds covered are the break\'s own closing bumper (<= 6 s per break)', () => {
    for (const k of ['Fold', 'Fnew']) {
      const s = score(recs[k]!);
      expect(s.fp, k).toBeLessThanOrEqual(6 * recs[k]!.truth.length);
    }
    const old = run(recs.Fold!);
    expect(old).toHaveLength(1);
    expect(Math.abs(old[0]!.start - 365.5)).toBeLessThan(2);
    expect(Math.abs(old[0]!.end - 540.5)).toBeLessThan(3);
    const nw = run(recs.Fnew!);
    expect(nw).toHaveLength(3);
    expect(nw[0]!.start).toBeGreaterThanOrEqual(171); // the frozen "Headlines" layout just before the break is not covered
    expect(nw[0]!.start).toBeLessThan(173);
    // documented limits: the second break starts 14 s late (a white-background ad), the third only at its black-band filler (65 s late)
    expect(nw[1]!.start - 550).toBeGreaterThan(10);
    expect(nw[2]!.start - 1272).toBeGreaterThan(60);
  });

  it('programme-only stretches never trigger (everything outside the labelled breaks +-10 s)', () => {
    for (const [k, r] of Object.entries(recs)) {
      const m = new BreakMachine(PROFILES[r.profile]!);
      for (let i = 0; i < r.live.length; i++) {
        const t = i * 0.5;
        if (r.truth.some(([a, b]) => t > a - 10 && t < b + 10)) { m.reset(); continue; }
        m.push(t, featAt(r, i));
      }
      expect(m.spans, k).toEqual([]);
    }
  });
});

const rgbFrame = (paint: (set: (x0: number, y0: number, x1: number, y1: number, c: [number, number, number]) => void) => void, base: [number, number, number] = [90, 90, 90]): Uint8Array => {
  const f = new Uint8Array(FRAME_BYTES);
  const set = (x0: number, y0: number, x1: number, y1: number, c: [number, number, number]) => {
    for (let y = Math.trunc(y0); y < Math.trunc(y1); y++) for (let x = Math.trunc(x0); x < Math.trunc(x1); x++) f.set(c, (y * FRAME_W + x) * 3);
  };
  set(0, 0, FRAME_W, FRAME_H, base);
  paint(set);
  return f;
};
const W = FRAME_W;
const H = FRAME_H;
const programmeUsn = (lvl = 90) => rgbFrame((s) => { s(0.83 * W, 0.7 * H, 0.97 * W, 0.8 * H, [200, 20, 30]); s(0.03 * W, 0.8 * H, 0.97 * W, 0.9 * H, [250, 250, 250]); s(100, 10, 300, 120, [lvl, lvl, lvl]); });
const breakUsn = (lvl = 90) => rgbFrame((s) => { s(0.03 * W, 0.8 * H, 0.97 * W, 0.9 * H, [250, 250, 250]); s(100, 10, 300, 120, [lvl, lvl, lvl]); });

describe('frameFeatures', () => {
  it('reads the LIVE tag, the lower-third bar and the motion of centre and sidebar', () => {
    const a = frameFeatures(programmeUsn(60));
    expect(a.feat.live).toBeGreaterThan(0.9);
    expect(a.feat.ltWhite).toBeGreaterThan(0.9);
    expect(a.feat.plate).toBeGreaterThan(0.9);
    const b = frameFeatures(breakUsn(200), a.thumb);
    expect(b.feat.live).toBe(0);
    expect(b.feat.centre).toBeGreaterThan(50); // the centre changed, the left column (untouched) did not
    expect(b.feat.left).toBe(0);
    expect(PROFILES.usn!.look(a.feat)).toBe('P');
    expect(PROFILES.usn!.look(b.feat)).toBe('E');
  });
  it('a bare picture without prior thumbnail has no motion', () => {
    expect(frameFeatures(breakUsn()).feat.centre).toBe(0);
  });
});

describe('BreakMachine', () => {
  const P = (live = 0.4): Feat => ({ live, plate: 0.4, plateRed: 0.2, ltWhite: 0.5, tick: 0.5, left: 5, centre: 8 });
  const E = (): Feat => ({ live: 0, plate: 0.4, plateRed: 0.2, ltWhite: 0.2, tick: 0.5, left: 0.1, centre: 20 });
  const feed = (m: BreakMachine, from: number, secs: number, f: Feat) => { for (let t = from; t < from + secs; t += 0.5) m.push(t, f); return from + secs; };
  const usn = PROFILES.usn!;

  it('declares a break only after the confirmation time, then backdates its start', () => {
    const m = new BreakMachine(usn);
    let t = feed(m, 0, 20, P());
    t = feed(m, t, 8, E()); // too short
    t = feed(m, t, 10, P());
    expect(m.spans).toEqual([]);
    t = feed(m, t, 30, E());
    expect(m.spans).toEqual([{ start: 38 }]);
    expect(m.isOpen).toBe(true);
    feed(m, t, 10, P());
    expect(m.spans).toEqual([{ start: 38, end: 68 }]); // ends at the first programme picture
  });
  it('needs the independent layout test too: a break look over a still, moving sidebar is not a break', () => {
    const m = new BreakMachine(usn);
    feed(m, 0, 20, { ...E(), left: 12 }); // sidebar moves like a programme squeeze-back
    expect(m.spans).toEqual([]);
    const f = new BreakMachine(usn);
    feed(f, 0, 20, { ...E(), centre: 0.5 }); // nothing moves in the centre: a frozen still, not an ad
    expect(f.spans).toEqual([]);
  });
  it('one programme picture (or a red ad) inside a break does not end it; 1.5 s of programme does', () => {
    const m = new BreakMachine(usn);
    let t = feed(m, 0, 15, E());
    m.push(t, P()); t += 0.5;
    t = feed(m, t, 10, E());
    expect(m.isOpen).toBe(true);
    m.push(t, P()); m.push(t + 0.5, P()); m.push(t + 1, P());
    expect(m.isOpen).toBe(false);
    expect(m.spans[0]!.end).toBe(t);
  });
  it('unknown pictures are neither break nor programme: tolerated briefly inside a run, never the start of one', () => {
    const m = new BreakMachine(usn);
    const U = P(0.2);
    feed(m, 0, 30, U);
    expect(m.spans).toEqual([]);
    feed(m, 30, 3, E());
    feed(m, 33, 3, U);
    feed(m, 36, 12, E());
    expect(m.spans[0]!.start).toBe(30);
    const g = new BreakMachine(usn);
    feed(g, 0, 3, E());
    feed(g, 3, 6, U); // a gap longer than 4 s drops the candidate
    feed(g, 9, 8, E());
    expect(g.spans).toEqual([]);
  });
  it('a break that never ends is cut at the cap and nothing new starts until the programme look returns', () => {
    const m = new BreakMachine(usn);
    const t = feed(m, 0, MAX_BREAK_SEC + 30, E());
    expect(m.spans).toHaveLength(1);
    expect(m.spans[0]!.end).toBeLessThanOrEqual(MAX_BREAK_SEC + 1);
    expect(m.isOpen).toBe(false);
    const t2 = feed(m, t, 60, E());
    expect(m.spans).toHaveLength(1);
    const t3 = feed(m, t2, 2, P());
    feed(m, t3, 20, E());
    expect(m.spans).toHaveLength(2);
  });
  it('reset ends a running break where it was last seen', () => {
    const m = new BreakMachine(usn);
    const t = feed(m, 0, 20, E());
    m.reset();
    expect(m.spans).toEqual([{ start: 0, end: t }]);
  });
  it('FAST profile: lower-third gone or the black-band filler is the break look, the bar with logo plate is the programme look', () => {
    const f = PROFILES.fast!;
    expect(f.look({ live: 0, plate: 0, plateRed: 0, ltWhite: 0.02, tick: 0.5, left: 0, centre: 30 })).toBe('E');
    expect(f.look({ live: 0, plate: 0.4, plateRed: 0.2, ltWhite: 0.15, tick: 1, left: 0, centre: 10 })).toBe('E');
    expect(f.look({ live: 0, plate: 0.42, plateRed: 0.22, ltWhite: 0.5, tick: 0.5, left: 0, centre: 10 })).toBe('P');
    // a frozen "Headlines" layout (no bar, nothing moving) and a white card with the logo plate stay unknown
    expect(f.look({ live: 0, plate: 0, plateRed: 0, ltWhite: 0.02, tick: 0.5, left: 0, centre: 0.5 })).toBe('U');
    expect(f.look({ live: 0, plate: 0.4, plateRed: 0.22, ltWhite: 0.27, tick: 1, left: 0, centre: 10 })).toBe('E');
  });
});

describe('BreakDetector on a playlist', () => {
  /** a segment is the list of picture kinds it holds: 'p' programme, 'b' break, 'u' undecodable marker is a null decode */
  const frames = (kind: string, n: number): Uint8Array[] => Array.from({ length: n }, (_, i) => (kind[Math.min(i, kind.length - 1)] === 'b' ? breakUsn(i % 2 ? 40 : 220) : programmeUsn(i % 2 ? 40 : 220)));
  const BASE = 'https://p13.usnlive.com/stream/cnn.m3u8';
  const names = (n: number) => Array.from({ length: n }, (_, i) => `s${i}.ts`);

  function rig(plan: Record<string, string>, profiles: Profile[] = [PROFILES.usn!]) {
    const reads: string[] = [];
    let decodes = 0;
    const det = new BreakDetector(
      async (u) => { const n = u.split('/').pop()!; reads.push(n); return plan[n] === undefined ? null : new TextEncoder().encode(plan[n]); },
      async (b) => { decodes++; const s = new TextDecoder().decode(b); return s === 'FAIL' ? null : frames(s, 6); },
      profiles,
    );
    const poll = async (upTo: number, win = 6, base = BASE, extra = '') => {
      const all = names(upTo + 1).slice(-win);
      const text = `#EXTM3U\n#EXT-X-TARGETDURATION:3\n#EXT-X-MEDIA-SEQUENCE:${upTo + 1 - all.length}\n${extra}${all.map((n) => `#EXTINF:3.000,\n${n}`).join('\n')}\n`;
      const out = det.mark(base, text, base);
      await det.settle(base);
      return out;
    };
    return { det, poll, reads, decodes: () => decodes };
  }
  const tagsOf = (pl: string): Record<string, string | null> => {
    const o: Record<string, string | null> = {};
    let pending: string | null = null;
    for (const l of pl.split('\n')) {
      if (l.startsWith('#EXT-X-EVSIU-AD')) pending = l.slice('#EXT-X-EVSIU-AD'.length).replace(/^:/, '') || '';
      else if (l.endsWith('.ts')) { o[l] = pending; pending = null; }
    }
    return o;
  };

  it('tags the break at its real start and stop inside segments (OFFSET / END)', async () => {
    // 10 programme segments, then a break from 1.5 s into s10 to 1.5 s into s20, then programme
    const plan: Record<string, string> = {};
    for (let i = 0; i < 30; i++) plan[`s${i}.ts`] = i < 10 ? 'pppppp' : i === 10 ? 'ppPbbb'.toLowerCase() : i < 20 ? 'bbbbbb' : i === 20 ? 'bbpppp' : 'pppppp';
    const r = rig(plan);
    let last = '';
    for (let i = 5; i < 30; i++) last = await r.poll(i);
    const t = tagsOf(await r.poll(29, 30));
    expect(t['s9.ts']).toBeNull();
    expect(t['s10.ts']).toBe('OFFSET=1.500');
    for (let i = 11; i < 20; i++) expect(t[`s${i}.ts`], `s${i}`).toBe('');
    expect(t['s20.ts']).toBe('END=1.000');
    expect(t['s21.ts']).toBeNull();
    expect(last).not.toBe('');
  });

  it('shows the break to the player as soon as it is confirmed, while it is still running', async () => {
    const plan: Record<string, string> = {};
    for (let i = 0; i < 40; i++) plan[`s${i}.ts`] = i < 8 ? 'pppppp' : 'bbbbbb';
    const r = rig(plan);
    for (let i = 5; i <= 13; i++) await r.poll(i);
    const t = tagsOf(await r.poll(13));
    expect(t['s8.ts']).toBe('');
    expect(t['s13.ts']).toBe(''); // open break: tagged up to the newest segment read
    expect(Object.keys(t)).toEqual(['s8.ts', 's9.ts', 's10.ts', 's11.ts', 's12.ts', 's13.ts']);
  });

  it('leaves playlists with real markers, other channels, and BREAK_DETECT=off untouched and reads nothing', async () => {
    const r = rig({ 's0.ts': 'bbbbbb' });
    const withCue = await r.poll(8, 6, BASE, '#EXT-X-CUE-OUT:30\n');
    expect(withCue).not.toContain('EVSIU-AD');
    const other = await r.poll(8, 6, 'https://example.com/live/other.m3u8');
    expect(other).not.toContain('EVSIU-AD');
    const off = rig({}, enabledProfiles({ BREAK_DETECT: 'off' } as NodeJS.ProcessEnv));
    expect(await off.poll(8)).not.toContain('EVSIU-AD');
    expect(r.reads).toEqual([]);
    expect(off.reads).toEqual([]);
  });

  it('decodes each segment once, nothing happens until a poll arrives, and an undecodable segment releases a running break', async () => {
    const plan: Record<string, string> = {};
    for (let i = 0; i < 40; i++) plan[`s${i}.ts`] = i < 4 ? 'pppppp' : 'bbbbbb';
    plan['s16.ts'] = 'FAIL';
    const r = rig(plan);
    expect(r.decodes()).toBe(0);
    for (let i = 5; i <= 12; i++) { await r.poll(i); await r.poll(i); }
    expect(r.decodes()).toBe(13); // s0..s12, once each, however often the same playlist is polled
    for (let i = 13; i <= 16; i++) await r.poll(i);
    expect(tagsOf(await r.poll(16))['s16.ts']).toBeNull();
    for (let i = 17; i <= 20; i++) await r.poll(i);
    const t = tagsOf(await r.poll(20));
    expect(t['s15.ts']).toBe('');
    expect(t['s16.ts']).toBeNull(); // not decodable: no cover claimed for it
    expect(t['s17.ts']).toBe(''); // the break restarts after the gap and is confirmed again (backdated to its first picture)
  });

  it('a playlist that jumped past everything read starts afresh', async () => {
    const plan: Record<string, string> = {};
    for (let i = 0; i < 80; i++) plan[`s${i}.ts`] = 'bbbbbb';
    const r = rig(plan);
    for (let i = 5; i <= 14; i++) await r.poll(i);
    expect(Object.values(tagsOf(await r.poll(14))).some((v) => v !== null)).toBe(true);
    const after = tagsOf(await r.poll(60));
    expect(Object.values(after).every((v) => v === null)).toBe(true); // 40+ segments missed: nothing is assumed about them
  });
});

describe('profiles and config', () => {
  it('picks the profile of the feed by URL and defaults to the CNN feeds', () => {
    const det = new BreakDetector(async () => null, async () => null, enabledProfiles({} as NodeJS.ProcessEnv));
    expect(det.profileFor('https://p13.usnlive.com/stream/cnn.m3u8')?.id).toBe('usn');
    expect(det.profileFor('https://d2sybdl23b9psq.cloudfront.net/v1/manifest/3722c60a815c199d9c0ef36c5b73da68a62b09d1/cc-bocx3i7bjz0dg/fd770741/3.m3u8')?.id).toBe('fast');
    expect(det.profileFor('https://x/y.m3u8', 'https://x/CNNFAST_GB1080p_5433405.ts')?.id).toBe('fast');
    expect(det.profileFor('https://p13.usnlive.com/stream/foxnews.m3u8')).toBeUndefined();
    expect(det.profileFor('https://cheddar.example/live.m3u8')).toBeUndefined();
  });
  it('BREAK_DETECT selects profiles, off disables', () => {
    expect(enabledProfiles({ BREAK_DETECT: 'fast' } as NodeJS.ProcessEnv).map((p) => p.id)).toEqual(['fast']);
    expect(enabledProfiles({ BREAK_DETECT: 'off' } as NodeJS.ProcessEnv)).toEqual([]);
    expect(enabledProfiles({ BREAK_DETECT: 'usn, nope' } as NodeJS.ProcessEnv).map((p) => p.id)).toEqual(['usn']);
    expect(enabledProfiles({} as NodeJS.ProcessEnv).map((p) => p.id)).toEqual(['usn', 'fast']);
  });
});
