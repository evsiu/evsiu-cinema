import { describe, expect, it } from 'vitest';
import { classifyClient, classifyUserAgent, resolveClientClass } from '../../shared/quality/caps';
import { multiAudioGate } from '../../server/src/playback/play-latency';

const UA = {
  fireTvChrome: 'Mozilla/5.0 (Linux; Android 9; AFTMM Build/PS7233; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/85.0.4183.127 Mobile Safari/537.36',
  fireTvStick4k: 'Mozilla/5.0 (Linux; Android 9; AFTKRT) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/85.0.4183.127 Safari/537.36',
  fireTvSilk: 'Mozilla/5.0 (Linux; Android 9; AFTT) AppleWebKit/537.36 (KHTML, like Gecko) Silk/112.4.1 like Chrome/112.0.0.0 Safari/537.36',
  fireTvNoChromeToken: 'Mozilla/5.0 (Linux; Android 7.1.2; AFTSS Build/NS6265) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Mobile Safari/537.36',
  androidTv: 'Mozilla/5.0 (Linux; Android 11; Android TV Build/RTT2) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Safari/537.36',
  desktop: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36',
  phone: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
  tizen: 'Mozilla/5.0 (SMART-TV; LINUX; Tizen 7.0) AppleWebKit/537.36 (KHTML, like Gecko) 94.0.4606.31/7.0 TV Safari/537.36',
  webos: 'Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/87.0.4280.88 Safari/537.36 WebAppManager',
  webosNoChrome: 'Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Safari/537.36',
  safari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
  appleTv: 'Mozilla/5.0 (AppleTV; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
  firefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0',
};

describe('client classification', () => {
  it('Fire TV (every AFT* model, Silk, WebView with or without a Chrome token) is chromium', () => {
    for (const k of ['fireTvChrome', 'fireTvStick4k', 'fireTvSilk', 'fireTvNoChromeToken', 'androidTv'] as const) expect(classifyClient(UA[k]), k).toBe('chromium');
  });
  it('already-classified clients keep their class', () => {
    expect(classifyClient(UA.desktop)).toBe('chromium');
    expect(classifyClient(UA.phone)).toBe('chromium');
    expect(classifyClient(UA.tizen)).toBe('tizen');
    expect(classifyClient(UA.safari)).toBe('apple');
    expect(classifyClient(UA.appleTv)).toBe('apple');
    expect(classifyClient(UA.firefox)).toBe('generic');
    expect(classifyClient(UA.webos)).toBe('chromium');
    expect(classifyClient(UA.webosNoChrome)).toBe('chromium');
  });
  it('a plain Linux / Android UA with no TV token stays generic', () => {
    expect(classifyClient('Mozilla/5.0 (Linux; Android 9) AppleWebKit/537.36 Safari/537.36')).toBe('generic');
    expect(classifyClient('curl/8.0')).toBe('generic');
  });
  it('classifyUserAgent answers only when the UA positively says what it is', () => {
    expect(classifyUserAgent(UA.fireTvChrome)).toBe('chromium');
    expect(classifyUserAgent(UA.tizen)).toBe('tizen');
    expect(classifyUserAgent('lightMyRequest')).toBeUndefined();
    expect(classifyUserAgent(UA.firefox)).toBeUndefined();
    expect(classifyUserAgent(undefined)).toBeUndefined();
  });
  it('resolveClientClass: what the client declared wins over its User-Agent', () => {
    expect(resolveClientClass({ caps: { cls: 'generic' } }, UA.fireTvChrome)).toBe('generic'); // the native shell says generic
    expect(resolveClientClass({ caps: { cls: 'tizen' } }, UA.desktop)).toBe('tizen');
    expect(resolveClientClass({ clientClass: 'apple' }, UA.desktop)).toBe('apple');
    expect(resolveClientClass({ caps: {} }, UA.fireTvChrome)).toBe('chromium'); // flat probes from an older client → UA
    expect(resolveClientClass({}, 'lightMyRequest')).toBeUndefined();
  });
  it('the multi-audio gate now sees Tizen through caps.cls', () => {
    const base = { protocol: 'hls' as const, isLive: false, preview: false, transcodingUrl: '/a?SegmentContainer=mp4', path: '/x', audioTracks: 2 };
    expect(multiAudioGate({ ...base, clientClass: resolveClientClass({ caps: { cls: 'tizen' } }, undefined) })).toBe('tizen');
    expect(multiAudioGate({ ...base, clientClass: resolveClientClass({ caps: { cls: 'chromium' } }, UA.fireTvChrome) })).toBeNull();
  });
  it("one language: Jellyfin's audio when it copies the track, the BFF's when Jellyfin converts it (0.3-1 s late after a seek)", () => {
    const one = { protocol: 'hls' as const, isLive: false, preview: false, path: '/x', audioTracks: 1 };
    const url = (codecs: string, ch: number) => `/a?SegmentContainer=mp4&AudioCodec=${codecs}&TranscodingMaxAudioChannels=${ch}`;
    expect(multiAudioGate({ ...one, transcodingUrl: url('aac', 2), audioCodec: 'truehd' })).toBeNull();
    expect(multiAudioGate({ ...one, transcodingUrl: url('aac', 2), audioCodec: 'DCA' })).toBeNull();
    expect(multiAudioGate({ ...one, transcodingUrl: url('aac,ac3', 2), audioCodec: 'ac3' })).toBe('single-audio'); // a stream copy: exact
    expect(multiAudioGate({ ...one, transcodingUrl: url('aac', 2), audioCodec: 'aac' })).toBe('single-audio');
    expect(multiAudioGate({ ...one, transcodingUrl: url('aac,opus', 6), audioCodec: 'ac3' })).toBeNull(); // a 5.1 conversion: the BFF's track, also 5.1
    expect(multiAudioGate({ ...one, transcodingUrl: '/a?SegmentContainer=mp4', audioCodec: 'dts' })).toBe('single-audio');
  });
});
