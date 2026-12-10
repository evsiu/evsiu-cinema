// 10 Dec 2026 jump-cost probe: the BFF heard of a jump 1.2-6.5 s late (the player reports after the data arrived), so the
// warmer kept pulling the old stretch; and its ffprobe read past a gap after a jump (up to 407 MB of uncached data).
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Warmer } from '../../server/src/playback/warm';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MB = 1_000_000;
const input = { path: '/media/a.mkv', sizeBytes: 1000 * MB, durationSec: 1000, startSec: 100, avgMbps: 8 };

const mk = (probe?: (p: string, from: number, span: number) => Promise<{ t: number; size: number }[]>) => {
  const root = mkdtempSync(join(tmpdir(), 'hint-'));
  writeFileSync(join(root, 'a.mkv'), 'x');
  const reads: [number, number][] = [];
  const w = new Warmer(
    { roots: [root], pathMap: [['/media', root]], maxJobs: 1, chunkBytes: MB, cacheMaxBytes: 400 * MB, ffprobe: null, binSec: 2 },
    { read: async (_p, off, len) => (reads.push([off, len]), await sleep(2), len), ...(probe ? { probe: probe as never } : {}) },
  );
  return { w, reads };
};

describe('a far media request counts as the jump', () => {
  it('moves the read-ahead to the requested spot before any progress report', async () => {
    const { w, reads } = mk();
    await w.start('p', input);
    await sleep(60);
    const before = reads.length;
    w.requestAt('p', 700);
    await sleep(120);
    expect(reads.slice(before).some(([off]) => off >= 690 * MB && off <= 720 * MB)).toBe(true);
    w.stop('p');
  });
  it('requests just ahead of the playhead (normal buffering) change nothing', async () => {
    const { w, reads } = mk();
    await w.start('p', input);
    w.position('p', 100);
    await sleep(60);
    const before = reads.length;
    w.requestAt('p', 160); // a minute ahead: the player filling its buffer
    await sleep(100);
    expect(reads.slice(before).every(([off]) => off < 400 * MB)).toBe(true);
    w.stop('p');
  });
});

describe('the start-plan probe stays on bytes that are held', () => {
  it('never probes past a jump', async () => {
    const asked: [number, number][] = [];
    const { w } = mk(async (_p, from, span) => (asked.push([from, span]), await sleep(1), []));
    await w.start('p', input);
    w.requestAt('p', 800);
    await sleep(300);
    // every probe stays inside the stretch read from the start position (100 s .. before the jump), none spans the gap to 800 s
    expect(asked.every(([from, span]) => from + span <= 800 && from >= 100)).toBe(true);
    expect(asked.some(([from, span]) => from + span > 400)).toBe(false);
    w.stop('p');
  });
});
