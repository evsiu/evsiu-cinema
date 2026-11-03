// The audit trail of the break detector (server/src/breaklog.ts): the pure parts (rotation, eviction, FP rate, auto-disable), the file log
// with a fake JPEG encoder, and the detector feeding it through a fake decoder.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BreakDetector, BreakMachine, FRAME_BYTES, type Feat, type Profile } from '../../server/src/breakdetect';
import { BreakLog, evictOldest, fpRate, logConfigFromEnv, rotationPlan, shouldDisable, summarize, type LogConfig, type SpanRecord } from '../../server/src/breaklog';

const SCRATCH = process.env.TMPDIR || '/tmp';
const tmp = () => { mkdirSync(SCRATCH, { recursive: true }); return mkdtempSync(join(SCRATCH, 'bdlog-')); };
const H = 3_600_000;
const span = (o: Partial<SpanRecord>): SpanRecord => ({ id: 'usn-a-0', feed: 'usn', key: 'k', declaredAt: 0, startedAt: 0, start: 0, declaredT: 9, confirmedAfter: 9, scores: { declare: {} }, shots: [], ...o });

describe('pure parts', () => {
  it('rotationPlan: rotates when the next line would pass the file size, keeps current + rotated within the total', () => {
    expect(rotationPlan(0, 100, 1000, 10_000)).toEqual({ rotate: false, keepRotated: 9 });
    expect(rotationPlan(900, 99, 1000, 10_000).rotate).toBe(false);
    expect(rotationPlan(900, 101, 1000, 10_000).rotate).toBe(true);
    expect(rotationPlan(5000, 10, 1000, 10_000).rotate).toBe(true);
    expect(rotationPlan(0, 5000, 1000, 10_000).rotate).toBe(false); // a lone huge line is still written
    expect(rotationPlan(1, 1, 1000, 1500)).toEqual({ rotate: false, keepRotated: 1 }); // never fewer than current + 1
  });

  it('evictOldest: drops oldest first until count and bytes hold, never the newest', () => {
    const items = [1, 2, 3, 4, 5].map((n) => ({ id: `s${n}`, bytes: 10 }));
    expect(evictOldest(items, 10, 100)).toEqual([]);
    expect(evictOldest(items, 3, 100)).toEqual(['s1', 's2']);
    expect(evictOldest(items, 10, 25)).toEqual(['s1', 's2', 's3']);
    expect(evictOldest(items, 1, 1)).toEqual(['s1', 's2', 's3', 's4']);
    expect(evictOldest([], 1, 1)).toEqual([]);
  });

  it('fpRate: false / (good + false), null until something is labelled', () => {
    expect(fpRate([])).toBeNull();
    expect(fpRate([{}, {}])).toBeNull();
    expect(fpRate([{ label: 'good' }, { label: 'good' }, { label: 'fp' }, {}])).toBeCloseTo(1 / 3);
    expect(fpRate([{ label: 'fp' }])).toBe(1);
  });

  it('shouldDisable: N false positives of one feed inside the window, no other feed, no older ones', () => {
    const now = 100 * H;
    const fp = (feed: string, ago: number) => span({ feed, label: 'fp', declaredAt: now - ago });
    expect(shouldDisable([fp('usn', H)], 'usn', now, 2, 24 * H)).toBe(false);
    expect(shouldDisable([fp('usn', H), fp('usn', 5 * H)], 'usn', now, 2, 24 * H)).toBe(true);
    expect(shouldDisable([fp('usn', H), fp('fast', 5 * H)], 'usn', now, 2, 24 * H)).toBe(false);
    expect(shouldDisable([fp('usn', H), fp('usn', 25 * H)], 'usn', now, 2, 24 * H)).toBe(false);
    expect(shouldDisable([span({ label: 'good', declaredAt: now }), fp('usn', H)], 'usn', now, 2, 24 * H)).toBe(false);
    expect(shouldDisable([fp('usn', H)], 'usn', now, 1, 24 * H)).toBe(true);
  });

  it('summarize: per feed and total counts, covered seconds (open spans excluded), labelled FP rate, disabled feeds, known feeds with no span', () => {
    const spans = [
      span({ id: 'a', feed: 'usn', endedAt: 1, dur: 100, label: 'good' }),
      span({ id: 'b', feed: 'usn', endedAt: 1, dur: 50.25, label: 'fp' }),
      span({ id: 'c', feed: 'usn' }),
      span({ id: 'd', feed: 'fast', endedAt: 1, dur: 30 }),
    ];
    const s = summarize(spans, { fast: { at: 1, by: 'auto', why: 'x' } }, ['usn', 'fast', 'other']);
    expect(s.feeds.map((f) => f.feed)).toEqual(['fast', 'other', 'usn']);
    const usn = s.feeds.find((f) => f.feed === 'usn')!;
    expect(usn).toMatchObject({ declared: 3, open: 1, coveredSec: 150.3, good: 1, falsePositive: 1, unlabelled: 1, fpRate: 0.5, disabled: null });
    expect(s.feeds.find((f) => f.feed === 'fast')).toMatchObject({ declared: 1, unlabelled: 1, fpRate: null, disabled: { by: 'auto' } });
    expect(s.feeds.find((f) => f.feed === 'other')).toMatchObject({ declared: 0 });
    expect(s.total).toMatchObject({ declared: 4, coveredSec: 180.3, good: 1, falsePositive: 1 });
  });

  it('logConfigFromEnv: defaults, overrides, junk ignored', () => {
    expect(logConfigFromEnv('/d', {} as NodeJS.ProcessEnv)).toMatchObject({ dir: '/d/breakdetect', maxTotalBytes: 20 * 1024 * 1024, fpDisableN: 2, fpWindowMs: 24 * H });
    expect(logConfigFromEnv('/d', { BREAK_LOG_DIR: '/x', BREAK_LOG_MAX_MB: '5', BREAK_FP_DISABLE_N: '3', BREAK_FP_WINDOW_H: '12' } as unknown as NodeJS.ProcessEnv)).toMatchObject({ dir: '/x', maxTotalBytes: 5 * 1024 * 1024, fpDisableN: 3, fpWindowMs: 12 * H });
    expect(logConfigFromEnv('/d', { BREAK_FP_DISABLE_N: 'zero' } as unknown as NodeJS.ProcessEnv).fpDisableN).toBe(2);
  });
});

describe('BreakLog on disk', () => {
  const cfg = (dir: string, o: Partial<LogConfig> = {}): LogConfig => ({ dir, maxFileBytes: 64 * 1024, maxTotalBytes: 3 * 64 * 1024, maxSpans: 500, maxShots: 900, maxShotBytes: 25 << 20, fpDisableN: 2, fpWindowMs: 24 * H, ...o });
  const jpg = async () => Buffer.from([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]);
  const pic = new Uint8Array(FRAME_BYTES);
  let clock = 1_000_000;
  const mk = (dir: string, o: Partial<LogConfig> = {}) => new BreakLog(cfg(dir, o), jpg, () => (clock += 1000));
  const decl = (l: BreakLog, feed = 'usn', shots = true) => l.declared({ feed, key: 'k', start: 10, declaredT: 19, startSeg: 's3.ts', declaredSeg: 's6.ts', pictures: 18, scores: { live: 0.01 }, start_shot: shots ? pic : undefined, mid_shot: shots ? pic : undefined });
  const lines = (dir: string, f = 'events.jsonl') => readFileSync(join(dir, f), 'utf8').trim().split('\n').map((x) => JSON.parse(x) as Record<string, unknown>);

  it('writes declared / ended lines with segments, offsets, durations, scores and reason; keeps three pictures', async () => {
    const dir = tmp();
    const l = mk(dir);
    const id = decl(l);
    l.ended(id, { end: 130.5, endT: 131, endSeg: 's43.ts', reason: 'programme', scores: { live: 0.4 }, end_shot: pic });
    await l.flush();
    const ev = lines(dir);
    expect(ev[0]).toMatchObject({ ev: 'declared', id, feed: 'usn', startT: 10, declaredT: 19, startSeg: 's3.ts', declaredSeg: 's6.ts', confirmedAfter: 9, scores: { live: 0.01 } });
    expect(ev[1]).toMatchObject({ ev: 'ended', id, endT: 130.5, endSeg: 's43.ts', dur: 120.5, reason: 'programme', scores: { live: 0.4 } });
    expect(typeof ev[0]!.ts).toBe('string');
    expect(readdirSync(join(dir, 'shots')).sort()).toEqual([`${id}-end.jpg`, `${id}-mid.jpg`, `${id}-start.jpg`]);
    expect(l.shotPath(id, 'start')).toBeTruthy();
    expect(l.shotPath(id, '../x')).toBeNull();
    expect(l.shotPath('../../etc/passwd', 'start')).toBeNull();
    expect(l.get(id)).toMatchObject({ dur: 120.5, reason: 'programme', shots: expect.arrayContaining(['start', 'mid', 'end']) });
  });

  it('the events log rotates by size and never exceeds the total cap; the index survives a restart', async () => {
    const dir = tmp();
    const l = mk(dir, { maxFileBytes: 4096, maxTotalBytes: 3 * 4096 });
    for (let i = 0; i < 120; i++) l.ended(decl(l, 'usn', false), { end: 50, endT: 51, reason: 'cut', scores: {} });
    const files = readdirSync(dir).filter((f) => /^events(\.\d+)?\.jsonl$/.test(f)).sort();
    expect(files).toEqual(['events.1.jsonl', 'events.2.jsonl', 'events.jsonl']);
    const total = files.reduce((a, f) => a + statSync(join(dir, f)).size, 0);
    expect(total).toBeLessThanOrEqual(3 * 4096);
    expect(l.list({ limit: 200 })).toHaveLength(120);
    const again = mk(dir);
    expect(again.list({ limit: 200 })).toHaveLength(120);
  });

  it('pictures are evicted FIFO by count (oldest span first), their span records stay', async () => {
    const dir = tmp();
    const l = mk(dir, { maxShots: 4 });
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) { ids.push(decl(l)); await l.flush(); }
    const left = readdirSync(join(dir, 'shots'));
    expect(left.length).toBeLessThanOrEqual(4);
    expect(left.some((f) => f.startsWith(ids[3]!))).toBe(true);
    expect(left.some((f) => f.startsWith(ids[0]!))).toBe(false);
    expect(l.get(ids[0]!)).toBeTruthy();
    expect(l.get(ids[0]!)!.shots).toEqual([]);
    expect(l.shotPath(ids[0]!, 'start')).toBeNull();
  });

  it('pictures are evicted by bytes, and the span index is capped (its pictures go with it)', async () => {
    const dir = tmp();
    const l = mk(dir, { maxShotBytes: 14, maxSpans: 10 });
    for (let i = 0; i < 12; i++) { decl(l); await l.flush(); }
    expect(readdirSync(join(dir, 'shots')).length).toBeLessThanOrEqual(4);
    expect(l.list({ limit: 200 })).toHaveLength(10);
  });

  it('labels persist; two false positives of one feed switch it off (persisted), the other feed stays on, re-enable works', async () => {
    const dir = tmp();
    const l = mk(dir);
    const [a, b, c] = [decl(l, 'usn', false), decl(l, 'usn', false), decl(l, 'fast', false)];
    expect(l.label(a, 'fp')).toMatchObject({ disabledNow: false });
    expect(l.feedEnabled('usn')).toBe(true);
    expect(l.label(c, 'fp')!.disabledNow).toBe(false); // other feed
    expect(l.label(b, 'good')!.disabledNow).toBe(false);
    expect(l.label(b, 'fp')!.disabledNow).toBe(true);
    expect(l.feedEnabled('usn')).toBe(false);
    expect(l.feedEnabled('fast')).toBe(true);
    expect(l.summary(['usn', 'fast']).feeds.find((f) => f.feed === 'usn')).toMatchObject({ falsePositive: 2, disabled: { by: 'auto' } });
    expect(mk(dir).feedEnabled('usn')).toBe(false); // restart
    expect(mk(dir).get(a)!.label).toBe('fp');
    l.setEnabled('usn', true);
    expect(l.feedEnabled('usn')).toBe(true);
    expect(mk(dir).feedEnabled('usn')).toBe(true);
    l.setEnabled('fast', false);
    expect(l.disabledFeeds().fast).toMatchObject({ by: 'admin' });
    expect(l.label(a, null)!.span.label).toBeUndefined();
    expect(lines(dir).map((e) => e.ev)).toContain('feed_disabled');
    expect(l.label('nope', 'good')).toBeNull();
  });

  it('list filters by feed, label and unlabelled, newest first', () => {
    const dir = tmp();
    const l = mk(dir);
    const a = decl(l, 'usn', false);
    const b = decl(l, 'fast', false);
    const c = decl(l, 'usn', false);
    l.label(a, 'good');
    expect(l.list().map((s) => s.id)).toEqual([c, b, a]);
    expect(l.list({ feed: 'usn' }).map((s) => s.id)).toEqual([c, a]);
    expect(l.list({ label: 'unlabelled' }).map((s) => s.id)).toEqual([c, b]);
    expect(l.list({ label: 'good' }).map((s) => s.id)).toEqual([a]);
    expect(l.list({ limit: 1 })).toHaveLength(1);
  });

  it('a span left open by a restart is closed as abandoned on load', () => {
    const dir = tmp();
    const l = mk(dir);
    const id = decl(l, 'usn', false);
    expect(mk(dir).get(id)).toMatchObject({ reason: 'abandoned' });
  });
});

describe('detector -> log', () => {
  // black picture = break look, white picture = programme look (the profile reads the dark share of the ticker band)
  const prof: Profile = { id: 'usn', match: /example\.com/, confirmSec: 4, look: (f: Feat) => (f.tick > 0.9 ? 'E' : f.tick < 0.1 ? 'P' : 'U'), layout: () => true };
  const pic = (kind: string) => new Uint8Array(FRAME_BYTES).fill(kind === 'b' ? 0 : 255);
  const BASE = 'https://example.com/live/cnn.m3u8';

  async function rig(plan: Record<string, string>) {
    const dir = tmp();
    const log = new BreakLog({ dir, maxFileBytes: 1 << 20, maxTotalBytes: 20 << 20, maxSpans: 100, maxShots: 100, maxShotBytes: 1 << 20, fpDisableN: 2, fpWindowMs: 24 * H }, async (rgb) => Buffer.from([rgb[0]!]), Date.now);
    const det = new BreakDetector(async (u) => new TextEncoder().encode(plan[u.split('/').pop()!] ?? ''), async (b) => { const s = new TextDecoder().decode(b); return s === 'FAIL' ? null : Array.from({ length: 6 }, () => pic(s)); }, [prof], Date.now, log);
    const poll = async (upTo: number) => {
      const all = Array.from({ length: upTo + 1 }, (_, i) => `s${i}.ts`).slice(-6);
      const text = `#EXTM3U\n#EXT-X-TARGETDURATION:3\n#EXT-X-MEDIA-SEQUENCE:${upTo + 1 - all.length}\n${all.map((n) => `#EXTINF:3.000,\n${n}`).join('\n')}\n`;
      det.mark(BASE, text, BASE);
      await det.settle(BASE);
      await log.flush();
    };
    return { dir, log, det, poll };
  }

  it('logs declared and ended with segment names; start picture = first break picture, end picture = first programme picture', async () => {
    const plan: Record<string, string> = {};
    for (let i = 0; i < 30; i++) plan[`s${i}.ts`] = i >= 10 && i < 20 ? 'b' : 'p';
    const r = await rig(plan);
    for (let i = 5; i < 30; i++) await r.poll(i);
    const [s] = r.log.list();
    expect(s).toMatchObject({ feed: 'usn', start: 30, end: 60, dur: 30, reason: 'programme', startSeg: 's10.ts', endSeg: 's19.ts' });
    expect(s!.declaredT).toBeGreaterThanOrEqual(34);
    expect(s!.shots.slice().sort()).toEqual(['end', 'mid', 'start']);
    const byte = (k: string) => readFileSync(r.log.shotPath(s!.id, k)!)[0];
    expect(byte('start')).toBe(0); // black: a break picture
    expect(byte('end')).toBe(255); // white: the first programme picture
    expect(byte('mid')).toBe(0);
  });

  it('a break that runs past 420 s is logged as cut', async () => {
    const plan: Record<string, string> = {};
    for (let i = 0; i < 200; i++) plan[`s${i}.ts`] = i >= 3 ? 'b' : 'p';
    const r = await rig(plan);
    for (let i = 5; i < 160; i++) await r.poll(i);
    expect(r.log.list()[0]).toMatchObject({ reason: 'cut' });
    expect(r.log.list()[0]!.dur).toBeGreaterThanOrEqual(420);
  });

  it('an undecodable segment inside a break is logged as dropped', async () => {
    const plan: Record<string, string> = {};
    for (let i = 0; i < 30; i++) plan[`s${i}.ts`] = i === 20 ? 'FAIL' : i >= 5 ? 'b' : 'p';
    const r = await rig(plan);
    for (let i = 5; i < 24; i++) await r.poll(i);
    expect(r.log.list().map((x) => x.reason)).toContain('dropped');
  });

  it('a switched-off feed is not read, tagged or logged any more', async () => {
    const plan: Record<string, string> = {};
    for (let i = 0; i < 30; i++) plan[`s${i}.ts`] = i >= 10 ? 'b' : 'p';
    const r = await rig(plan);
    for (let i = 5; i < 18; i++) await r.poll(i);
    const open = r.log.list()[0]!;
    expect(open.endedAt).toBeUndefined();
    r.log.setEnabled('usn', false);
    await r.poll(18);
    expect(r.log.get(open.id)).toMatchObject({ reason: 'disabled' });
    const n = r.log.list({ limit: 200 }).length;
    for (let i = 19; i < 30; i++) await r.poll(i);
    expect(r.log.list({ limit: 200 })).toHaveLength(n);
  });

  it('machine events carry the median scores and the reason', () => {
    const m = new BreakMachine(prof);
    const ev: string[] = [];
    m.onEvent = (e) => ev.push(e.kind === 'declared' ? `declared ${e.start}` : `ended ${e.reason}`);
    const f = (tick: number): Feat => ({ live: 0, plate: 0, plateRed: 0, ltWhite: 0, tick, left: 0, centre: 0 });
    for (let t = 0; t < 10; t += 0.5) m.push(t, f(1));
    for (let t = 10; t < 12; t += 0.5) m.push(t, f(0));
    expect(ev).toEqual(['declared 0', 'ended programme']);
    expect(existsSync('/nonexistent-x')).toBe(false);
  });
});
