import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { audioWarmUrls, WARM_SEG_SEC } from '../../shared/audio-warm';
import { SEG_SEC } from '../../server/src/playback/audiohls';

describe('audio menu warm-up URLs (shared/audio-warm.ts, Fire TV core/AudioWarm.kt)', () => {
  it('every other language at the playhead segment, never the one playing', () => {
    const m = 'https://media.example/api/stream/tok/evsiu/master.m3u8';
    expect(audioWarmUrls(m, [3, 5], 5, 6000)).toEqual(['https://media.example/api/stream/tok/evsiu/a/3/1562.m4s?warm=1']);
    expect(audioWarmUrls(`${m}?x=1`, [3, 4, 5, 3, 6, 7], 3, 0)).toEqual(['4', '5', '6'].map((i) => `https://media.example/api/stream/tok/evsiu/a/${i}/0.m4s?warm=1`));
  });
  it('nothing for a plain transcode, a direct file or an unknown playing track', () => {
    expect(audioWarmUrls('https://x/api/stream/t/videos/a/master.m3u8', [1, 2], 1, 10)).toEqual([]);
    expect(audioWarmUrls('https://x/api/stream/t/evsiu/master.m3u8', [1, 2], undefined, 10)).toEqual([]);
  });
  it('uses the server segment length (web and Fire TV)', () => {
    expect(WARM_SEG_SEC).toBe(SEG_SEC);
    expect(readFileSync('clients/android-tv/core/src/main/kotlin/com/evsiu/cinema/core/AudioWarm.kt', 'utf8')).toContain(`const val SEG_SEC = ${SEG_SEC}`);
  });
});
