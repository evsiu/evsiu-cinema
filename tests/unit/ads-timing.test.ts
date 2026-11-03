import { describe, expect, it } from 'vitest';
import { AdMemory, breakTick, dueBreak, planBreaks } from '../../shared/ad-breaks';
import { parseSpliceInfo } from '../../server/src/scte35';

/** a time_signal section carrying one segmentation_descriptor (type, optional duration in seconds, delivery_not_restricted flag, optional components) */
function timeSignal(type: number, durSec: number | undefined, notRestricted: boolean, components = 0): Uint8Array {
  const bits: number[] = [];
  const put = (v: number, n: number) => { for (let i = n - 1; i >= 0; i--) bits.push(Math.floor(v / 2 ** i) % 2); };
  // descriptor body (after tag + length)
  const d: number[] = [];
  const dput = (v: number, n: number) => { for (let i = n - 1; i >= 0; i--) d.push(Math.floor(v / 2 ** i) % 2); };
  dput(0x43554549, 32); dput(0x99, 32); dput(0, 1); dput(0x7f, 7);
  dput(components ? 0 : 1, 1); dput(durSec ? 1 : 0, 1); dput(notRestricted ? 1 : 0, 1); dput(notRestricted ? 0x1f : 0x1c, 5);
  if (components) { dput(components, 8); for (let i = 0; i < components; i++) { dput(i, 8); dput(0x7f, 7); dput(0, 33); } }
  if (durSec) dput(Math.round(durSec * 90000), 40);
  dput(0, 8); dput(0, 8); dput(type, 8); dput(1, 8); dput(1, 8);
  put(0xfc, 8); put(0, 1); put(0, 1); put(3, 2); put(0, 12);
  put(0, 8); put(0, 1); put(0, 6); put(0, 33); put(0, 8); put(0xfff, 12);
  put(1, 12); put(0x06, 8); put(0, 8); // time_signal: splice_time with time_specified_flag 0 (1 + 7 bits)
  put(2 + d.length / 8, 16); put(0x02, 8); put(d.length / 8, 8);
  bits.push(...d);
  put(0, 32);
  const bytes = new Uint8Array(bits.length / 8);
  for (let i = 0; i < bits.length; i++) bytes[i >> 3]! |= bits[i]! << (7 - (i & 7));
  const secLen = bytes.length - 3;
  bytes[1] = (bytes[1]! & 0xf0) | ((secLen >> 8) & 0xf);
  bytes[2] = secLen & 0xff;
  return bytes;
}

describe('SCTE-35 segmentation descriptors', () => {
  it('reads a provider ad start with its length whether or not delivery is restricted', () => {
    expect(parseSpliceInfo(timeSignal(0x34, 60, true))).toEqual([{ kind: 'out', durationSec: 60 }]);
    // delivery_not_restricted_flag = 0 carries five flag bits in the same place; an extra byte was skipped for it, so the type was misread
    expect(parseSpliceInfo(timeSignal(0x34, 60, false))).toEqual([{ kind: 'out', durationSec: 60 }]);
    expect(parseSpliceInfo(timeSignal(0x35, undefined, false))).toEqual([{ kind: 'in' }]);
  });
  it('steps over per-component offsets by their real size (48 bits each)', () => {
    expect(parseSpliceInfo(timeSignal(0x30, 30, true, 2))).toEqual([{ kind: 'out', durationSec: 30 }]);
  });
});

describe('planBreaks around back-to-back blocked stretches', () => {
  it('a point pushed out of a recap does not land in the intro right behind it', () => {
    const p = planBreaks({ durationSec: 3000, everyMin: 10, chapters: [], segments: [{ type: 'Recap', startSec: 590, endSec: 640 }, { type: 'Intro', startSec: 641, endSec: 700 }] });
    expect(p[0]).toBe(703);
    for (const t of p) expect(t >= 588 && t <= 702).toBe(false);
  });
});

describe('AdMemory', () => {
  it('shows the pre-roll once per item, however many sessions the play goes through', () => {
    const m = new AdMemory();
    expect(m.claimPreRoll('ep1')).toBe(true);
    expect(m.claimPreRoll('ep1')).toBe(false); // audio switch / recovery: a new player, same item
    expect(m.claimPreRoll('ep2')).toBe(true);
  });
  it('keeps taken break points across sessions so a resume just after one does not repeat it', () => {
    const m = new AdMemory();
    const plan = [600, 1200];
    m.takenFor('ep1').add(600);
    const { due } = dueBreak(plan, m.takenFor('ep1'), 603); // the new session starts at 603, inside the 8 s window
    expect(due).toBeUndefined();
    expect(m.takenFor('ep2').size).toBe(0);
  });
});

describe('breakTick (poll-to-poll detection)', () => {
  const plan = [600, 1200];
  it('fires when the picture plays through a point, even if the poll ran 12 s late', () => {
    expect(breakTick(plan, new Set(), 599.8, 600.3, 0.5).due).toBe(600);
    // a 12 s main-thread stall: the playhead moved 12 s in 12 s of wall time, so it was played through, not jumped (old 8 s window dropped it)
    expect(breakTick(plan, new Set(), 595, 607, 12).due).toBe(600);
  });
  it('treats a seek over or just behind a point as taken, not as a break', () => {
    const jump = breakTick(plan, new Set(), 100, 603, 0.25);
    expect(jump.due).toBeUndefined();
    expect(jump.passed).toEqual([600]);
    expect(breakTick(plan, new Set(), 1500, 300, 0.25).due).toBeUndefined(); // backwards: nothing due
  });
  it('a resume (playhead 0 -> 603 in the first poll) does not show the break at 600', () => {
    const r = breakTick(plan, new Set(), 0, 603, 0.25);
    expect(r.due).toBeUndefined();
    expect(r.passed).toEqual([600]);
  });
  it('does not repeat a taken point and honours the playback rate', () => {
    expect(breakTick(plan, new Set([600]), 599, 601, 0.5).due).toBeUndefined();
    expect(breakTick(plan, new Set(), 598, 603, 0.5, 2).due).toBeUndefined(); // 5 s of picture in 0.5 s of wall time at 2x is a seek
    expect(breakTick(plan, new Set(), 598, 603, 2.5, 2).due).toBe(600);
  });
});
