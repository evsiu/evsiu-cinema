import { describe, expect, it } from 'vitest';
import { parseSpliceInfo, ptsDelta, scte35Events, scte35Pids, segmentStartPts } from '../../server/src/ads/scte35';
import { segWith, spliceInsert, tsWith, videoPes } from './helpers-scte';

describe('SCTE-35', () => {
  it('reads a splice_insert out with its length, and an in', () => {
    expect(parseSpliceInfo(spliceInsert(true, 30))).toEqual([{ kind: 'out', durationSec: 30 }]);
    expect(parseSpliceInfo(spliceInsert(false))).toEqual([{ kind: 'in' }]);
  });
  it('ignores damaged and unrelated sections', () => {
    expect(parseSpliceInfo(new Uint8Array([1, 2, 3]))).toEqual([]);
    expect(parseSpliceInfo(spliceInsert(true, 15).subarray(0, 12))).toEqual([]);
  });
  it('finds the 0x86 PID in a segment and the events on it', () => {
    const ts = tsWith(spliceInsert(true, 20), 0x1f0);
    expect(scte35Pids(ts)).toEqual([0x1f0]);
    expect(scte35Events(ts)).toEqual([{ kind: 'out', durationSec: 20 }]);
    expect(scte35Pids(new Uint8Array(188 * 3))).toEqual([]);
  });
  it('reads splice pts_time + pts_adjustment', () => {
    expect(parseSpliceInfo(spliceInsert(true, 30, { ptsSec: 100.5, adjSec: 20 }))).toEqual([{ kind: 'out', durationSec: 30, ptsSec: 120.5 }]);
  });
  it('reads the first video PTS of a segment, and wrap-safe deltas', () => {
    expect(segmentStartPts(videoPes(1234.5))).toBeCloseTo(1234.5, 3);
    expect(segmentStartPts(segWith(77.25, spliceInsert(true, 5)))).toBeCloseTo(77.25, 3);
    expect(segmentStartPts(new Uint8Array(188 * 2))).toBeUndefined();
    const wrap = 2 ** 33 / 90000;
    expect(ptsDelta(wrap - 1, 2)).toBeCloseTo(3, 3);
    expect(ptsDelta(2, wrap - 1)).toBeCloseTo(-3, 3);
  });
});
