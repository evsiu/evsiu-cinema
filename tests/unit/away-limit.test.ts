// The away-from-home limit and the measured line that lifts its default (shared/quality/away.ts, web/src/data/link.ts).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { awayLimit } from '../../shared/quality/away';
import { linkSampler } from '../../web/src/data/link';

describe('awayLimit', () => {
  it('keeps the default without a measurement, with nonsense, or on a line a home upload could give', () => {
    for (const line of [undefined, null, 'fast', NaN, Infinity, -5, 0, 8, 18, 39]) expect(awayLimit(8, line)).toBe(8);
    expect(awayLimit(20, 55)).toBe(20);
  });
  it('gives a fast line its share, and a very fast one any file', () => {
    expect(awayLimit(8, 60)).toBe(42);
    expect(awayLimit(8, 100)).toBeUndefined();
    expect(awayLimit(8, 640)).toBeUndefined();
  });
  it('no default means no limit', () => expect(awayLimit(0, undefined)).toBeUndefined());
});

describe('the measured line', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
  const answer = (bytes: number, ok = true) => vi.stubGlobal('fetch', async () => {
    await new Promise((r) => setTimeout(r, 20));
    return { ok, body: { getReader: () => { let left = 1; return { read: async () => (left-- > 0 ? { done: false, value: new Uint8Array(bytes) } : { done: true }) }; } } };
  });
  it('artwork never counts as one, a refused or tiny answer neither; a real transfer does, for a while', async () => {
    linkSampler.ingest([{ name: '/img/a', startTime: 0, responseEnd: 100, transferSize: 5_000_000, encodedBodySize: 5_000_000 }]);
    expect(linkSampler.mbps).not.toBeNull();
    expect(linkSampler.lineMbps).toBeNull();
    answer(4 * 1024 * 1024, false);
    expect(await linkSampler.probe('/api/probe', {})).toBeNull();
    answer(1000);
    await linkSampler.probe('/api/probe', {});
    expect(linkSampler.lineMbps).toBeNull();
    answer(4 * 1024 * 1024);
    await linkSampler.probe('/api/probe', {});
    expect(linkSampler.lineMbps).toBeGreaterThan(100);
    vi.useFakeTimers({ now: Date.now() + 31 * 60_000 });
    expect(linkSampler.lineMbps).toBeNull();
  });
});
