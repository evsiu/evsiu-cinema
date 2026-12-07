import { describe, expect, it } from 'vitest';
import { AdTracker } from '../../server/src/ads/adtrack';
import { SCTE35_EMSG_SCHEME, emsgSpliceEvents, fmp4SegmentInfo, fragmentStartSec, parseEmsgBoxes, parseInit } from '../../server/src/ads/emsg';
import { spliceInsert } from './helpers-scte';

// ---- hand-built ISO-BMFF fixtures ----
const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u64 = (n: number) => [...u32(Math.floor(n / 2 ** 32)), ...u32(n >>> 0)];
const str = (s: string) => [...new TextEncoder().encode(s), 0];
const box = (type: string, ...body: number[][]): number[] => {
  const b = body.flat();
  return [...u32(8 + b.length), ...[...type].map((c) => c.charCodeAt(0)), ...b];
};
/** emsg v0: scheme, value, timescale, presentation_time_delta, event_duration, id, message_data */
const emsg0 = (data: Uint8Array, o: { scheme?: string; timescale: number; delta: number; dur?: number; id?: number }) =>
  box('emsg', [0, 0, 0, 0], str(o.scheme ?? SCTE35_EMSG_SCHEME), str(''), u32(o.timescale), u32(o.delta), u32(o.dur ?? 0xffffffff), u32(o.id ?? 7), [...data]);
/** emsg v1: timescale, presentation_time (64-bit), event_duration, id, scheme, value, message_data */
const emsg1 = (data: Uint8Array, o: { scheme?: string; timescale: number; time: number; dur?: number; id?: number }) =>
  box('emsg', [1, 0, 0, 0], u32(o.timescale), u64(o.time), u32(o.dur ?? 0xffffffff), u32(o.id ?? 7), str(o.scheme ?? SCTE35_EMSG_SCHEME), str(''), [...data]);
/** moof with one traf per [track_ID, tfdt ticks] */
const moof = (...t: [number, number][]) => box('moof', box('mfhd', [0, 0, 0, 0], u32(1)), ...t.map(([id, ticks]) => box('traf', box('tfhd', [0, 0, 0, 0], u32(id)), box('tfdt', [1, 0, 0, 0], u64(ticks)))));
const seg = (...parts: number[][]) => Uint8Array.from([...box('styp', str('msdh')), ...parts.flat(), ...box('mdat', [1, 2, 3])]);
const trak = (id: number, ts: number, handler: string) =>
  box('trak', box('tkhd', [0, 0, 0, 3], u32(0), u32(0), u32(id), u32(0), u32(0)), box('mdia', box('mdhd', [0, 0, 0, 0], u32(0), u32(0), u32(ts), u32(0), [0, 0, 0, 0]), box('hdlr', [0, 0, 0, 0], u32(0), [...handler].map((c) => c.charCodeAt(0)), u32(0), u32(0), u32(0), [0])));
const init = Uint8Array.from([...box('ftyp', str('iso6')), ...box('moov', trak(1, 48000, 'soun'), trak(2, 90000, 'vide'))]);
const cue = (out: boolean, dur?: number) => spliceInsert(out, dur);

describe('emsg parsing', () => {
  it('reads a v0 box: delta in ticks of its timescale, unknown duration absent', () => {
    const b = parseEmsgBoxes(seg(emsg0(cue(true, 30), { timescale: 1000, delta: 2500 })));
    expect(b).toHaveLength(1);
    expect(b[0]).toMatchObject({ version: 0, scheme: SCTE35_EMSG_SCHEME, value: '', timescale: 1000, deltaSec: 2.5, id: 7 });
    expect(b[0]!.presentationSec).toBeUndefined();
    expect(b[0]!.durationSec).toBeUndefined();
    expect(b[0]!.data[0]).toBe(0xfc);
  });
  it('reads a v1 box: 64-bit absolute presentation_time and a known duration', () => {
    const t = 3 * 2 ** 32 + 5; // beyond 32 bits
    const b = parseEmsgBoxes(seg(emsg1(cue(true), { timescale: 90000, time: t, dur: 2700000 })));
    expect(b[0]).toMatchObject({ version: 1, timescale: 90000, durationSec: 30 });
    expect(b[0]!.presentationSec).toBeCloseTo(t / 90000, 6);
    expect(b[0]!.deltaSec).toBeUndefined();
  });
  it('ignores damaged, truncated and unknown-version boxes without throwing', () => {
    const good = emsg1(cue(true), { timescale: 1000, time: 5000 });
    const bad = [...good]; bad[8] = 9; // version 9
    expect(parseEmsgBoxes(Uint8Array.from(bad))).toEqual([]);
    expect(parseEmsgBoxes(Uint8Array.from(good.slice(0, 20)))).toEqual([]);
    expect(parseEmsgBoxes(new Uint8Array([0, 0, 0]))).toEqual([]);
    expect(parseEmsgBoxes(Uint8Array.from(box('emsg', [0, 0, 0, 0], [...'urn:x'].map((c) => c.charCodeAt(0)))))).toEqual([]); // unterminated strings
  });
  it('finds several boxes among other boxes', () => {
    const s = seg(emsg0(cue(true), { timescale: 1000, delta: 0, id: 1 }), moof([2, 0]), emsg1(cue(false), { timescale: 1000, time: 9000, id: 2 }));
    expect(parseEmsgBoxes(s).map((m) => m.id)).toEqual([1, 2]);
  });
});

describe('fragment timing', () => {
  it('reads the init timescales and the video track', () => {
    const i = parseInit(init);
    expect(i.timescales.get(1)).toBe(48000);
    expect(i.timescales.get(2)).toBe(90000);
    expect(i.videoTrack).toBe(2);
  });
  it('the segment start is the video traf tfdt over the video mdhd timescale (not the audio one)', () => {
    const s = seg(moof([1, 48000 * 10], [2, 90000 * 12]));
    expect(fragmentStartSec(s, parseInit(init))).toBe(12);
  });
  it('without an init it uses the first traf and the fallback timescale; without a moof, nothing', () => {
    expect(fragmentStartSec(seg(moof([2, 5000])), undefined, 1000)).toBe(5);
    expect(fragmentStartSec(seg(moof([2, 5000])))).toBeUndefined();
    expect(fragmentStartSec(seg(emsg0(cue(true), { timescale: 1000, delta: 0 })), undefined, 1000)).toBeUndefined();
  });
});

describe('emsg SCTE-35 events', () => {
  it('v0: presentation_time_delta counts from the segment start (tfdt)', () => {
    const s = seg(moof([2, 90000 * 100]), emsg0(cue(true, 30), { timescale: 1000, delta: 4500 }));
    const ev = emsgSpliceEvents(s, parseInit(init));
    expect(ev).toEqual([{ kind: 'out', durationSec: 30, ptsSec: 104.5 }]);
  });
  it('v0 without an init: the emsg timescale stands in for the track timescale', () => {
    const s = seg(moof([2, 100000]), emsg0(cue(true), { timescale: 1000, delta: 4500 }));
    expect(emsgSpliceEvents(s)).toEqual([{ kind: 'out', ptsSec: 104.5 }]);
  });
  it('v0 with no moof cannot be dated: the event keeps its kind but has no time', () => {
    expect(emsgSpliceEvents(seg(emsg0(cue(true), { timescale: 1000, delta: 4500 })))).toEqual([{ kind: 'out' }]);
  });
  it('v1: presentation_time is absolute, whatever the segment start says; timescale is honoured', () => {
    const s = seg(moof([2, 90000 * 100]), emsg1(cue(false), { timescale: 25, time: 25 * 118 + 12 })); // 118.48 s
    const ev = emsgSpliceEvents(s, parseInit(init));
    expect(ev).toHaveLength(1);
    expect(ev[0]!.kind).toBe('in');
    expect(ev[0]!.ptsSec).toBeCloseTo(118.48, 6);
  });
  it('the box duration fills in a missing break length on an out, but never overrides the section', () => {
    const s = seg(emsg1(cue(true), { timescale: 1000, time: 1000, dur: 20000 }), emsg1(cue(true, 45), { timescale: 1000, time: 2000, dur: 20000 }));
    expect(emsgSpliceEvents(s).map((e) => e.durationSec)).toEqual([20, 45]);
  });
  it("the section's own pts_time is replaced by the box's timing", () => {
    const s = seg(emsg1(spliceInsert(true, 30, { ptsSec: 999999 }), { timescale: 1000, time: 7000 }));
    expect(emsgSpliceEvents(s)).toEqual([{ kind: 'out', durationSec: 30, ptsSec: 7 }]);
  });
  it('other schemes and non-SCTE payloads give nothing', () => {
    expect(emsgSpliceEvents(seg(emsg1(cue(true), { scheme: 'urn:mpeg:dash:event:2012', timescale: 1000, time: 1000 })))).toEqual([]);
    expect(emsgSpliceEvents(seg(emsg1(new Uint8Array([1, 2, 3]), { timescale: 1000, time: 1000 })))).toEqual([]);
  });
  it('fmp4SegmentInfo bundles the start and the events', () => {
    const r = fmp4SegmentInfo(seg(moof([2, 90000 * 6]), emsg0(cue(true), { timescale: 90000, delta: 90000 })), parseInit(init));
    expect(r).toEqual({ pts: 6, events: [{ kind: 'out', ptsSec: 7 }] });
  });
});

describe('AdTracker on fMP4 (EXT-X-MAP) playlists', () => {
  const BASE = 'https://c.test/live/index.m3u8';
  const pl = (n: number) => ['#EXTM3U', '#EXT-X-TARGETDURATION:6', '#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-MAP:URI="init.mp4"', ...Array.from({ length: n }, (_, i) => `#EXTINF:6,\ns${i}.m4s`), ''].join('\n');
  const tags = (t: string) => t.split('\n').flatMap((l, i, a) => (l.startsWith('#EXT-X-EVSIU-AD') ? [`${a[i + 2]}|${l}`] : []));
  // 6 s segments, video tfdt = 1000 + 6k s at 90 kHz; `extra` rides in the segment index `at`
  const get = (at: number, extra: number[]) => async (u: string) => {
    if (u.endsWith('init.mp4')) return init;
    const k = Number(/s(\d+)\.m4s/.exec(u)![1]);
    return seg(moof([2, (1000 + k * 6) * 90000]), ...(k === at ? [extra] : []));
  };

  it('v1: the break lands in the segment its presentation_time falls in, with the offset (cue rides one segment early)', async () => {
    const t = new AdTracker(get(1, emsg1(cue(true, 12), { timescale: 90000, time: Math.round(1014.5 * 90000) })));
    expect(tags(await t.mark('k', pl(6), BASE))).toEqual(['s2.m4s|#EXT-X-EVSIU-AD:OFFSET=2.500', 's3.m4s|#EXT-X-EVSIU-AD', 's4.m4s|#EXT-X-EVSIU-AD']);
  });
  it('v0: delta counts from the segment carrying the box', async () => {
    const t = new AdTracker(get(1, emsg0(cue(true, 12), { timescale: 1000, delta: 8500 }))); // 1006 + 8.5 = 1014.5
    expect(tags(await t.mark('k', pl(6), BASE))).toEqual(['s2.m4s|#EXT-X-EVSIU-AD:OFFSET=2.500', 's3.m4s|#EXT-X-EVSIU-AD', 's4.m4s|#EXT-X-EVSIU-AD']);
  });
  it('an in event ends the break inside its segment (END offset)', async () => {
    const get2 = async (u: string) => {
      if (u.endsWith('init.mp4')) return init;
      const k = Number(/s(\d+)\.m4s/.exec(u)![1]);
      return seg(moof([2, (1000 + k * 6) * 90000]), ...(k === 0 ? [emsg1(cue(true), { timescale: 1000, time: 1006000 })] : k === 3 ? [emsg1(cue(false), { timescale: 1000, time: 1019000 })] : []));
    };
    const out = await new AdTracker(get2).mark('k', pl(6), BASE);
    expect(tags(out)).toEqual(['s1.m4s|#EXT-X-EVSIU-AD', 's2.m4s|#EXT-X-EVSIU-AD', 's3.m4s|#EXT-X-EVSIU-AD:END=1.000']);
  });
  it('a splice beyond the visible window covers nothing yet', async () => {
    const t = new AdTracker(get(1, emsg1(cue(true, 12), { timescale: 1000, time: 1100000 })));
    expect(await t.mark('k', pl(6), BASE)).toBe(pl(6));
  });
  it('a stream without any emsg is left untouched; segments are read once each, the init once', async () => {
    const calls: string[] = [];
    const t = new AdTracker(async (u) => { calls.push(u); return u.endsWith('init.mp4') ? init : seg(moof([2, 0])); });
    expect(await t.mark('k', pl(5), BASE)).toBe(pl(5));
    await t.mark('k', pl(5), BASE);
    expect(calls.filter((u) => u.endsWith('init.mp4'))).toHaveLength(1);
    expect(calls.filter((u) => u.endsWith('s0.m4s'))).toHaveLength(1);
  });
  it('without a readable init, a v1 cue still marks the segment carrying it', async () => {
    const t = new AdTracker(async (u) => (u.endsWith('init.mp4') ? null : u.endsWith('s2.m4s') ? seg(moof([2, 0]), emsg1(cue(true, 12), { timescale: 1000, time: 5000 })) : seg(moof([2, 0]))));
    expect(tags(await t.mark('k', pl(6), BASE))).toEqual(['s2.m4s|#EXT-X-EVSIU-AD', 's3.m4s|#EXT-X-EVSIU-AD']);
  });
});
