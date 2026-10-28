import { describe, expect, it } from 'vitest';
import { parseSpliceInfo, scte35Events, scte35Pids } from '../../server/src/scte35';
import { spliceInsert, tsWith } from './helpers-scte';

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
});
