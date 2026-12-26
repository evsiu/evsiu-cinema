// A skip into a part nobody loaded waits 2.5-11 s for its first bytes (24 Dec 2026): the server starts on them while the bar still rests there.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Warmer } from '../../server/src/playback/warm';
import { aimNeeded, aimUrl } from '../../shared/seek-aim';

const MB = 1_000_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const input = { path: '/media/a.mkv', sizeBytes: 4000 * MB, durationSec: 4000, startSec: 0, avgMbps: 8 };
const mk = async (readMs = 1, remote = true) => {
  const root = mkdtempSync(join(tmpdir(), 'aim-'));
  writeFileSync(join(root, 'a.mkv'), 'x');
  const reads: [number, number][] = [];
  const w = new Warmer(
    { roots: remote ? [root] : ['/elsewhere'], pathMap: [['/media', root]], maxJobs: 1, chunkBytes: MB, cacheMaxBytes: 20 * MB, ffprobe: null, binSec: 2 },
    { read: async (_p, off, len, signal) => (reads.push([off, len]), await sleep(readMs), signal.aborted ? 0 : len) },
  );
  await w.start('p', input);
  await sleep(40);
  const near = (sec: number) => reads.filter(([o]) => Math.abs(o - sec * MB) < 80 * MB);
  return { w, near, reads };
};

describe('the server reads ahead at the spot the bar rests on', () => {
  it('a few seconds of film, from just before the spot', async () => {
    const { w, near } = await mk();
    const got = await w.aim('p', 2000);
    const r = near(2000);
    expect(got).toBeGreaterThanOrEqual(8 * MB);
    expect(got).toBeLessThanOrEqual(64 * MB);
    expect(r[0][0]).toBeLessThanOrEqual(1997 * MB);
    expect(r[0][0] + got).toBeGreaterThan(2000 * MB);
    w.stop('p');
  });
  it('what is there already is not read twice, and the jump that follows carries on behind it', async () => {
    const { w, near } = await mk();
    const got = await w.aim('p', 2000);
    const n = near(2000).length;
    expect(await w.aim('p', 2000)).toBe(0);
    expect(near(2000)).toHaveLength(n);
    w.requestAt('p', 2000);
    await sleep(60);
    const after = near(2000).slice(n);
    expect(after.length).toBeGreaterThan(0);
    expect(Math.min(...after.map(([o]) => o))).toBeGreaterThanOrEqual(near(2000)[0][0] + got);
    w.stop('p');
  });
  it('the bar moves on: the read at the old spot stops', async () => {
    const { w, near } = await mk(30);
    const first = w.aim('p', 1000);
    await sleep(40);
    const second = w.aim('p', 3000);
    expect(await first).toBeLessThan(8 * MB);
    expect(await second).toBeGreaterThanOrEqual(8 * MB);
    expect(near(3000).length).toBeGreaterThan(3);
    w.stop('p');
  });
  it('the play itself stays where it is', async () => {
    const { w } = await mk();
    const at = w.status('p')!.startByte;
    await w.aim('p', 2000);
    expect(w.status('p')!.startByte).toBe(at);
    w.stop('p');
  });
  it('nothing for a film on the server’s own disk, a play that ended, or a spot past the end', async () => {
    const { w, reads } = await mk(1, false);
    expect(await w.aim('p', 2000)).toBe(0);
    expect(reads).toHaveLength(0);
    expect(await w.aim('gone', 10)).toBe(0);
    const far = await mk();
    expect(await far.w.aim('p', 5000)).toBe(0);
    expect(await far.w.aim('p', Number.NaN)).toBe(0);
    far.w.stop('p');
  });
});

describe('when a player says so', () => {
  it('only for the server’s own streams', () => {
    expect(aimUrl('/api/stream/tok/evsiu/master.m3u8', 61.9)).toBe('/api/stream/tok/evsiu/aim?sec=61');
    expect(aimUrl('http://h:8473/api/stream/tok/Videos/x/stream?static=true', 5)).toBe('http://h:8473/api/stream/tok/evsiu/aim?sec=5');
    expect(aimUrl('blob:http://h/1', 5)).toBeNull();
    expect(aimUrl('/api/stream/tok/evsiu/master.m3u8', -1)).toBeNull();
  });
  it('only for a spot the device does not hold', () => {
    expect(aimNeeded(50, [{ a: 0, b: 60 }])).toBe(false);
    expect(aimNeeded(59.5, [{ a: 0, b: 60 }])).toBe(true);
    expect(aimNeeded(500, [{ a: 0, b: 60 }])).toBe(true);
  });
});
