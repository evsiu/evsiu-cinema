import { describe, expect, it } from 'vitest';
import { arbitrateSlots, baseBudget, classifyDevice, pickTileRung, previewEngine, previewPolicy, type PreviewEnv } from '../../shared/live/previewDevice';
import { pickStartVariant, trimMasterToTile } from '../../server/src/live/livestart';

const UA = {
  fireTv: 'Mozilla/5.0 (Linux; Android 9; AFTMM Build/PS7233; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/85.0.4183.126 Mobile Safari/537.36',
  fireTvApp: 'Mozilla/5.0 (Linux; Android 9; AFTSS) evsiuCinemaTV/1.0 Chrome/85.0.4183.126',
  androidTv: 'Mozilla/5.0 (Linux; Android 11; BRAVIA 4K GB) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/100.0 Safari/537.36',
  tizen: 'Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) 85.0.4183.93/6.5 TV Safari/537.36',
  webos: 'Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/87.0.4280.88 Safari/537.36 WebAppManager',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1',
  ipad: 'Mozilla/5.0 (iPad; CPU OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1',
  ipadDesktopUa: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15',
  androidPhone: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36',
  androidTablet: 'Mozilla/5.0 (Linux; Android 13; SM-X700) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
  macSafari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15',
  chrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
};
const env = (o: Partial<PreviewEnv> = {}): PreviewEnv => ({ ua: UA.chrome, tvLayout: false, narrow: false, touch: false, mse: true, managedMse: false, nativeHls: false, ...o });

describe('classifyDevice', () => {
  it.each([
    [UA.fireTv, 'fire-tv'], [UA.fireTvApp, 'fire-tv'], [UA.androidTv, 'android-tv'], [UA.tizen, 'tizen'], [UA.webos, 'webos'],
    [UA.iphone, 'iphone'], [UA.ipad, 'ipad'], [UA.androidPhone, 'android-phone'], [UA.androidTablet, 'android-tablet'],
    [UA.macSafari, 'mac-safari'], [UA.chrome, 'desktop'],
  ])('%s -> %s', (ua, want) => expect(classifyDevice({ ua, tvLayout: false, narrow: false, touch: false })).toBe(want));
  it('an iPad that sends a Macintosh UA (touch screen) is an iPad; a layout-tv browser of unknown make is a tv', () => {
    expect(classifyDevice({ ua: UA.ipadDesktopUa, tvLayout: false, narrow: false, touch: true })).toBe('ipad');
    expect(classifyDevice({ ua: UA.chrome, tvLayout: true, narrow: false, touch: false })).toBe('tv');
  });
});

describe('previewEngine mirrors the player rule (hls.ts preferHlsJs)', () => {
  it('Chromium-class engines (desktop, Android, Fire TV, webOS): hls.js on MSE', () => {
    for (const ua of [UA.chrome, UA.androidPhone, UA.fireTv, UA.webos]) expect(previewEngine({ ua, mse: true, managedMse: false, nativeHls: true })).toBe('hlsjs');
  });
  it('Tizen\'s UA names Safari but not Chrome, so the player takes its native HLS (as on Safari): the server-trimmed master matters there', () => {
    expect(previewEngine({ ua: UA.tizen, mse: true, managedMse: false, nativeHls: true })).toBe('native');
  });
  it('Safari (Mac, iPad): its own HLS player', () => {
    expect(previewEngine({ ua: UA.macSafari, mse: true, managedMse: true, nativeHls: true })).toBe('native');
    expect(previewEngine({ ua: UA.ipad, mse: false, managedMse: false, nativeHls: true })).toBe('native');
  });
  it('iPhone: hls.js on the Managed Media Source (iOS 17.1+), native HLS before that (no MSE at all)', () => {
    expect(previewEngine({ ua: UA.iphone, mse: false, managedMse: true, nativeHls: true })).toBe('hlsjs');
    expect(previewEngine({ ua: UA.iphone, mse: false, managedMse: false, nativeHls: true })).toBe('native');
  });
  it('nothing that can play HLS: none', () => {
    expect(previewEngine({ ua: UA.chrome, mse: false, managedMse: false, nativeHls: false })).toBe('none');
    expect(previewEngine({ ua: UA.iphone, mse: false, managedMse: false, nativeHls: false })).toBe('none');
  });
  it('a Chromium without MSE but with native HLS (a stripped WebView) plays natively', () => {
    expect(previewEngine({ ua: UA.androidPhone, mse: false, managedMse: false, nativeHls: true })).toBe('native');
  });
});

describe('previewPolicy: budgets per device class', () => {
  it('TVs get ONE decoder and a focus trigger', () => {
    for (const ua of [UA.fireTv, UA.tizen, UA.webos, UA.androidTv]) {
      const p = previewPolicy(env({ ua, tvLayout: true }));
      expect([p.mode, p.max, p.trigger]).toEqual(['stream', 1, 'focus']);
    }
  });
  it('phones 2 (1 on a weak one), tablets 3, desktop 4; viewport trigger', () => {
    expect(previewPolicy(env({ ua: UA.androidPhone, narrow: true, touch: true })).max).toBe(2);
    expect(previewPolicy(env({ ua: UA.androidPhone, narrow: true, touch: true, deviceMemory: 2 })).max).toBe(1);
    expect(previewPolicy(env({ ua: UA.iphone, managedMse: true, mse: false, narrow: true, touch: true })).max).toBe(2);
    expect(previewPolicy(env({ ua: UA.ipad, mse: false, nativeHls: true, touch: true })).max).toBe(3);
    expect(previewPolicy(env({ narrow: true })).max).toBe(2); // a desktop browser in a narrow window
    const d = previewPolicy(env());
    expect([d.max, d.trigger, d.engine]).toEqual([4, 'viewport', 'hlsjs']);
    expect(baseBudget('desktop', { cores: 2 })).toBe(2);
  });
  it('every reason to keep the still gives max 0', () => {
    expect(previewPolicy(env({ reducedMotion: true }))).toMatchObject({ mode: 'still', reason: 'reduced-motion', max: 0 });
    expect(previewPolicy(env({ autoplayOff: true }))).toMatchObject({ mode: 'still', reason: 'autoplay-off' });
    expect(previewPolicy(env({ saveData: true }))).toMatchObject({ mode: 'still', reason: 'save-data' });
    expect(previewPolicy(env({ mse: false }))).toMatchObject({ mode: 'still', reason: 'no-playback-engine', engine: 'none' });
    expect(previewPolicy(env({ autoplayBlocked: true }))).toMatchObject({ mode: 'still', reason: 'autoplay-blocked' });
  });
  it('never starves the main player: mini player = still on TV and phones, 2 at most elsewhere; full screen = still', () => {
    expect(previewPolicy(env({ ua: UA.androidPhone, narrow: true, touch: true, mainPlayer: 'mini' }))).toMatchObject({ mode: 'still', reason: 'main-player' });
    expect(previewPolicy(env({ ua: UA.fireTv, tvLayout: true, mainPlayer: 'mini' })).mode).toBe('still');
    expect(previewPolicy(env({ mainPlayer: 'mini' })).max).toBe(2);
    expect(previewPolicy(env({ ua: UA.ipad, mse: false, nativeHls: true, touch: true, mainPlayer: 'mini' })).max).toBe(2);
    expect(previewPolicy(env({ mainPlayer: 'full' })).mode).toBe('still');
  });
});

describe('pickTileRung', () => {
  const ladder = [
    { bw: 800_000, height: 360 }, { bw: 1_800_000, height: 480 }, { bw: 4_000_000, height: 720 }, { bw: 8_000_000, height: 1080 },
  ];
  it('prefers a 480p-class rung over the 720p one inside the cap', () => expect(pickTileRung(ladder)).toBe(1));
  it('without RESOLUTION it is the best H.264 that fits (the old rule)', () => expect(pickTileRung(ladder.map((l) => ({ bw: l.bw })))).toBe(2));
  it('skips HEVC while an H.264 rung fits, uses it when it is all there is', () => {
    expect(pickTileRung([{ bw: 1_800_000, height: 480, hevc: true }, { bw: 3_000_000, height: 720 }])).toBe(1);
    expect(pickTileRung([{ bw: 1_800_000, height: 480, hevc: true }])).toBe(0);
  });
  it('everything above the cap: the lowest; nothing: -1', () => {
    expect(pickTileRung([{ bw: 9_000_000 }, { bw: 7_000_000 }])).toBe(1);
    expect(pickTileRung([])).toBe(-1);
  });
});

describe('arbitrateSlots: one budget for every surface', () => {
  const r = (owner: string, ids: string[], touch = 0, order = 0) => ({ owner, ids, touch, order });
  it('TV (1): the surface touched last has it; the others keep stills', () => {
    expect(arbitrateSlots([r('tl', ['a'], 5, 1), r('stage', ['b'], 9, 2)], 1)).toEqual({ tl: [], stage: ['b'] });
    expect(arbitrateSlots([r('tl', ['a'], 10, 1), r('stage', ['b'], 9, 2)], 1)).toEqual({ tl: ['a'], stage: [] });
  });
  it('desktop (4): a busy rail never blanks the stage; the rest goes to the rail', () => {
    expect(arbitrateSlots([r('stage', ['s'], 0, 1), r('tl', ['a', 'b', 'c', 'd', 'e'], 7, 2)], 4)).toEqual({ stage: ['s'], tl: ['a', 'b', 'c'] });
  });
  it('ties go to the surface that mounted first; budget 0 grants nothing', () => {
    expect(arbitrateSlots([r('b', ['x'], 0, 2), r('a', ['y'], 0, 1)], 1)).toEqual({ b: [], a: ['y'] });
    expect(arbitrateSlots([r('a', ['y'])], 0)).toEqual({ a: [] });
  });
});

describe('server: a tile preview master is trimmed to the one tile rendition', () => {
  const master = [
    '#EXTM3U', '#EXT-X-VERSION:3',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="en",DEFAULT=YES,URI="audio.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.42c01e,mp4a.40.2",AUDIO="aud"', 'v360.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=1800000,RESOLUTION=854x480,CODECS="avc1.4d401f,mp4a.40.2",AUDIO="aud"', 'v480.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1280x720,CODECS="avc1.640028,mp4a.40.2",AUDIO="aud"', 'v720.m3u8',
    '#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=200000,URI="iframe.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=9000000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2",AUDIO="aud"', 'v1080.m3u8', '',
  ].join('\n');
  it('keeps the 480p rung, the audio group and the header; drops the others and the I-frame list', () => {
    const t = trimMasterToTile(master, 'https://o/m.m3u8');
    expect(t).toContain('v480.m3u8');
    for (const gone of ['v360', 'v720', 'v1080', 'iframe']) expect(t).not.toContain(gone);
    expect(t).toContain('#EXT-X-MEDIA:TYPE=AUDIO');
    expect(t.match(/#EXT-X-STREAM-INF/g)).toHaveLength(1);
  });
  it('picks the same rung the server primes (pickStartVariant with the tile cap)', () => {
    expect(pickStartVariant(master, 'https://o/m.m3u8', 5_000_000)?.url).toBe('https://o/v480.m3u8');
  });
  it('a media playlist, or a one-rung master, comes back untouched', () => {
    const media = '#EXTM3U\n#EXTINF:4,\ns.ts\n';
    expect(trimMasterToTile(media, 'https://o/m.m3u8')).toBe(media);
    const one = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nonly.m3u8\n';
    expect(trimMasterToTile(one, 'https://o/m.m3u8')).toBe(one);
  });
});
