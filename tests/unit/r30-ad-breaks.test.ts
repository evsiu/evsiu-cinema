import { describe, expect, it } from 'vitest';
import { dueBreak, planBreaks } from '../../shared/ad-breaks';

const ch = (...m: number[]) => m.map((x) => ({ startSec: x * 60 }));
describe('planBreaks', () => {
  it('lands on chapter starts near each interval, keeps off the start and the end', () => {
    const p = planBreaks({ durationSec: 7200, everyMin: 20, chapters: ch(0, 18, 41, 63, 80, 99, 112), segments: [] });
    expect(p).toEqual([18 * 60, 41 * 60, 63 * 60, 80 * 60, 99 * 60]);
    expect(Math.max(...p)).toBeLessThanOrEqual(7200 - 300);
  });
  it('without chapters it falls back to the plain interval', () => {
    expect(planBreaks({ durationSec: 3000, everyMin: 10, chapters: [], segments: [] })).toEqual([600, 1200, 1800, 2400]);
  });
  it('never inside an intro, and not once the credits start', () => {
    const p = planBreaks({ durationSec: 2700, everyMin: 10, chapters: [], segments: [{ type: 'Intro', startSec: 560, endSec: 640 }, { type: 'Outro', startSec: 2400, endSec: 2700 }] });
    expect(p).toEqual([643, 1200, 1800]);
  });
  it('a commercial marker is a seam; too short or off gives none', () => {
    expect(planBreaks({ durationSec: 3600, everyMin: 15, chapters: [], segments: [{ type: 'Commercial', startSec: 860, endSec: 900 }] })[0]).toBe(860);
    expect(planBreaks({ durationSec: 500, everyMin: 10, chapters: [], segments: [] })).toEqual([]);
    expect(planBreaks({ durationSec: 7200, everyMin: 0, chapters: [], segments: [] })).toEqual([]);
  });
});
describe('dueBreak', () => {
  it('fires when the playhead reaches a point, and counts skipped-over ones as passed', () => {
    const plan = [600, 1200, 1800];
    expect(dueBreak(plan, new Set(), 601).due).toBe(600);
    expect(dueBreak(plan, new Set([600]), 601).due).toBeUndefined();
    const r = dueBreak(plan, new Set(), 1500);
    expect(r.due).toBeUndefined();
    expect(r.passed).toEqual([600, 1200]);
  });
});

import { markAdSegments, rewritePlaylist } from '../../server/src/livehls';
import { cueFromTags } from '../../web/src/player/ads';
describe('tagging stitched ads in a playlist', () => {
  const pl = (segs: string[]) => ['#EXTM3U', '#EXT-X-TARGETDURATION:5', '#EXT-X-MEDIA-SEQUENCE:7', ...segs.flatMap((u) => ['#EXT-X-KEY:METHOD=NONE', '#EXTINF:5,', u]), ''].join('\n');
  const prog = 'https://siloh.plutotv.net/c9_Comedy/clip/abc_Daria/720p/hls_2400-00008.ts';
  const ad = 'https://s.pluto.tv/v1/mp4/x(_ad%2F720p%2F20261001_070001_5%2Fvideo_2400.mp4)/id3(p=clik).ts';
  it('marks exactly the ad segments, keeps everything else, and survives the rewrite', () => {
    const out = markAdSegments(pl([prog, prog, ad, ad, prog]), 'https://s.pluto.tv/a/b.m3u8');
    expect(out.match(/#EXT-X-EVSIU-AD/g)).toHaveLength(2);
    const lines = out.split('\n');
    const i = lines.indexOf('#EXT-X-EVSIU-AD');
    expect(lines[i + 1]).toBe('#EXTINF:5,');
    expect(lines[i + 2]).toBe(ad);
    const rw = rewritePlaylist(out, 'https://s.pluto.tv/a/b.m3u8', (u) => `/r/${u.length}`);
    expect(rw.match(/#EXT-X-EVSIU-AD/g)).toHaveLength(2);
  });
  it('leaves playlists with real CUE/SCTE markers, and ad-free ones, untouched', () => {
    const cue = pl([prog, ad]).replace('#EXT-X-MEDIA-SEQUENCE:7', '#EXT-X-MEDIA-SEQUENCE:7\n#EXT-X-CUE-OUT:30');
    expect(markAdSegments(cue, 'https://x/y.m3u8')).toBe(cue);
    const clean = pl([prog, prog]);
    expect(markAdSegments(clean, 'https://x/y.m3u8')).toBe(clean);
  });
  it('the client reads the tag', () => {
    expect(cueFromTags([['EXT-X-EVSIU-AD']]).ad).toBe(true);
  });
});
