import { describe, expect, it } from 'vitest';
import {
  FIRST_FRAME_BUDGET_MS, pickPreviewLevel, planPreviews, PREVIEW_MAX_BW, RETRY_AFTER_MS, tileState, TV_DWELL_MS,
} from '../../web/src/components/livePreviewPlan';
import { PREVIEW_MAX_BW as SERVER_MAX_BW, pickStartVariant, resolveCandidate, type ResolveDeps } from '../../server/src/livestart';

const ids = ['a', 'b', 'c', 'd', 'e', 'f'];

describe('planPreviews: which tiles stream', () => {
  it('TV: exactly one decoder, the first tile before the D-pad touched the row', () => {
    expect(planPreviews({ ids, focusId: null, tv: true, max: 4 }).play).toEqual(['a']);
  });
  it('TV: only the focused tile streams, wherever it is in a long scrollable row', () => {
    expect(planPreviews({ ids, focusId: 'e', tv: true, max: 4 }).play).toEqual(['e']);
  });
  it('TV: the neighbours (right first) are warmed, never the playing tile', () => {
    const p = planPreviews({ ids, focusId: 'c', tv: true, max: 4 });
    expect(p.warm).toEqual(['d', 'b']);
    expect(p.warm).not.toContain('c');
  });
  it('TV: at the end of the row the only neighbour is the left one', () => {
    expect(planPreviews({ ids, focusId: 'f', tv: true, max: 4 }).warm).toEqual(['e', 'd']);
  });
  it('off a TV the budget is max, nearest to the focus first, focus included', () => {
    expect(planPreviews({ ids, focusId: 'a', tv: false, max: 4 }).play).toEqual(['a', 'b', 'c', 'd']);
    expect(planPreviews({ ids, focusId: 'f', tv: false, max: 2 }).play).toEqual(['f', 'e']);
  });
  it('a tile whose preview failed is skipped (it stays on its logo); on a TV the next-nearest takes the slot', () => {
    expect(planPreviews({ ids, focusId: 'a', tv: false, max: 2, failed: new Set(['a']) }).play).toEqual(['b', 'c']);
    expect(planPreviews({ ids, focusId: 'a', tv: true, max: 4, failed: new Set(['a']) }).play).toEqual(['b']);
  });
  it('nothing to play for an empty row; an unknown focus id behaves like the first tile', () => {
    expect(planPreviews({ ids: [], focusId: 'a', tv: true, max: 4 })).toEqual({ play: [], warm: [] });
    expect(planPreviews({ ids, focusId: 'zzz', tv: true, max: 4 }).play).toEqual(['a']);
  });
  it('moving the focus tears the old tile down: the new plan no longer contains it', () => {
    const before = planPreviews({ ids, focusId: 'b', tv: true, max: 4 }).play;
    const after = planPreviews({ ids, focusId: 'c', tv: true, max: 4 }).play;
    expect(before).toEqual(['b']);
    expect(after).toEqual(['c']);
    expect(after).not.toContain('b');
  });
});

describe('pickPreviewLevel: the rendition a tile starts on', () => {
  const ladder = [
    { bitrate: 800_000, height: 360, videoCodec: 'avc1.4d401e' },
    { bitrate: 2_500_000, height: 540, videoCodec: 'avc1.4d401f' },
    { bitrate: 4_500_000, height: 720, videoCodec: 'avc1.640028' },
    { bitrate: 8_000_000, height: 1080, videoCodec: 'avc1.640028' },
    { bitrate: 4_900_000, height: 1080, videoCodec: 'hvc1.2.4.L150' },
  ];
  it('best H.264 that fits a tile, a 480p-class (<= 540p) rung preferred: not the lowest, not the 720p or 1080p one', () => {
    expect(pickPreviewLevel(ladder)).toBe(1);
    expect(pickPreviewLevel(ladder.map(({ height: _h, ...l }) => l))).toBe(2); // no RESOLUTION in the playlist: the best that fits
  });
  it('falls back to HEVC when that is all that fits, and to the lowest when everything is bigger', () => {
    expect(pickPreviewLevel([{ bitrate: 3_000_000, videoCodec: 'hvc1.1.6.L93' }])).toBe(0);
    expect(pickPreviewLevel([{ bitrate: 12_000_000 }, { bitrate: 9_000_000 }])).toBe(1);
    expect(pickPreviewLevel([])).toBe(-1);
  });
  it('is the same rendition the server primes (one rule on both sides)', () => {
    const master = ['#EXTM3U', ...ladder.flatMap((l, i) => [`#EXT-X-STREAM-INF:BANDWIDTH=${l.bitrate},RESOLUTION=${Math.round((l.height! * 16) / 9)}x${l.height},CODECS="${l.videoCodec},mp4a.40.2"`, `v${i}.m3u8`])].join('\n');
    expect(SERVER_MAX_BW).toBe(PREVIEW_MAX_BW);
    expect(pickStartVariant(master, 'https://o/m.m3u8', SERVER_MAX_BW)?.url).toBe('https://o/v1.m3u8');
  });
});

describe('tileState: never a black tile, the logo on failure', () => {
  const base = { wanted: true, failed: false, frame: false, stalled: false, waitedMs: 0 };
  it('not wanted: logo', () => expect(tileState({ ...base, wanted: false, frame: true })).toBe('logo'));
  it('wanted but no frame painted yet: loading (the video element stays transparent, the logo shows)', () => {
    expect(tileState(base)).toBe('loading');
    expect(tileState({ ...base, waitedMs: FIRST_FRAME_BUDGET_MS - 1 })).toBe('loading');
  });
  it('a painted frame shows the video; a stall hides it again (back to the logo, not black)', () => {
    expect(tileState({ ...base, frame: true })).toBe('video');
    expect(tileState({ ...base, frame: true, stalled: true })).toBe('loading');
  });
  it('no first frame inside the budget: logo for good', () => {
    expect(tileState({ ...base, waitedMs: FIRST_FRAME_BUDGET_MS })).toBe('logo');
  });
  it('a failure is the logo even after a frame was shown', () => {
    expect(tileState({ ...base, frame: true, failed: true })).toBe('logo');
  });
  it('time-to-first-frame budget is sane: well under the retry window, and the dwell is a beat', () => {
    expect(FIRST_FRAME_BUDGET_MS).toBeLessThan(RETRY_AFTER_MS);
    expect(TV_DWELL_MS).toBeLessThanOrEqual(300);
  });
});

describe('server: a tile preview resolves a tile-sized start rendition', () => {
  const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2500000,CODECS="avc1.4d401f"\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=4500000,CODECS="avc1.640028"\nmid.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=15000000,CODECS="avc1.640028"\nhigh.m3u8\n';
  const media = '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXT-X-MEDIA-SEQUENCE:1\n' + Array.from({ length: 8 }, (_, i) => `#EXTINF:4.0,\ns${i}.ts`).join('\n');
  const deps = (asked: string[]): ResolveDeps => ({
    fetchText: async (u) => { asked.push(u); return { text: u.endsWith('m.m3u8') ? MASTER : media, url: u }; },
    fetchSegment: async () => true,
    now: () => Date.now(),
  });
  it('full screen start picks the top rendition, a preview start (maxBw) the 720p-class one', async () => {
    const full: string[] = [];
    const small: string[] = [];
    const a = await resolveCandidate('https://o/m.m3u8', deps(full), { deep: true, playlistMs: 1000, signal: new AbortController().signal });
    const b = await resolveCandidate('https://o/m.m3u8', deps(small), { deep: true, playlistMs: 1000, signal: new AbortController().signal, maxBw: SERVER_MAX_BW });
    expect(a?.variant?.url).toBe('https://o/high.m3u8');
    expect(b?.variant?.url).toBe('https://o/mid.m3u8');
    expect(b?.full).toBe(true);
  });
});
