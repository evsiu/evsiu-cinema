import { describe, expect, it } from 'vitest';
import { enableNativeAudio, hlsJsAudioOrdinal, nativeAudioOrdinal, nativeHlsAudioOrdinal } from '../../web/src/player/nativeAudio';

const session = [{ index: 1, language: 'eng' }, { index: 2, language: 'ita' }, { index: 4, language: 'jpn' }];
const native = (langs: string[], on = 0) => langs.map((language, i) => ({ language, enabled: i === on }));

describe('in-place audio switch on a direct-play element', () => {
  it('maps the session track to the same position in the element list', () => {
    expect(nativeAudioOrdinal(native(['eng', 'ita', 'jpn']), session, 2)).toBe(1);
    expect(nativeAudioOrdinal(native(['en', 'it', 'ja']), session, 4)).toBe(2); // 2-letter tags from the engine
  });
  it('is not used when the lists disagree: different length, wrong language, no list, a single track, unknown index', () => {
    expect(nativeAudioOrdinal(native(['eng', 'ita']), session, 2)).toBe(-1);
    expect(nativeAudioOrdinal(native(['eng', 'fra', 'jpn']), session, 2)).toBe(-1);
    expect(nativeAudioOrdinal(undefined, session, 2)).toBe(-1);
    expect(nativeAudioOrdinal(native(['eng']), [session[0]!], 1)).toBe(-1);
    expect(nativeAudioOrdinal(native(['eng', 'ita', 'jpn']), session, 9)).toBe(-1);
  });
  it('an unlabelled track does not block the mapping', () => {
    expect(nativeAudioOrdinal(native(['', '', '']), session, 2)).toBe(1);
    expect(nativeAudioOrdinal(native(['und', 'und', 'und']), session, 2)).toBe(1);
  });
  it('enables exactly one track', () => {
    const l = native(['eng', 'ita', 'jpn']);
    expect(enableNativeAudio(l, 2)).toBe(true);
    expect(l.map((t) => t.enabled)).toEqual([false, false, true]);
    expect(enableNativeAudio(l, 5)).toBe(false);
    expect(enableNativeAudio(l, -1)).toBe(false);
  });
  it('reports failure when the list ignores the change', () => {
    const stuck = [{ language: 'eng', enabled: true }, { language: 'ita', get enabled() { return false; }, set enabled(_v: boolean) { /* ignored */ } }];
    expect(enableNativeAudio(stuck, 1)).toBe(false);
  });
});

describe('HLS rendition matching (Safari native HLS and hls.js)', () => {
  const tracks = [
    { index: 1, language: 'eng', label: 'English 5.1' },
    { index: 2, language: 'jpn', label: 'Japanese 2.0' },
    { index: 3, language: 'eng', label: 'English Commentary' },
  ];
  it('matches by rendition name, whatever the order', () => {
    const r = [{ name: 'Japanese 2.0', lang: 'ja' }, { name: 'English Commentary', lang: 'en' }, { name: 'English 5.1', lang: 'en' }];
    expect(hlsJsAudioOrdinal(r, tracks, 1)).toBe(2);
    expect(hlsJsAudioOrdinal(r, tracks, 2)).toBe(0);
    expect(hlsJsAudioOrdinal(r, tracks, 3)).toBe(1);
  });
  it('two renditions with the same name are not guessed', () => {
    const r = [{ name: 'English 5.1', lang: 'en' }, { name: 'English 5.1', lang: 'en' }];
    expect(hlsJsAudioOrdinal(r, tracks.slice(0, 2), 1)).toBe(-1);
  });
  it('without names, a unique language decides; a language used twice is not guessed', () => {
    const r = [{ lang: 'jpn' }, { lang: 'eng' }];
    expect(hlsJsAudioOrdinal(r, [{ index: 1, language: 'eng' }, { index: 2, language: 'jpn' }], 1)).toBe(1);
    expect(hlsJsAudioOrdinal(r, [{ index: 1, language: 'eng' }, { index: 2, language: 'jpn' }], 2)).toBe(0);
    // two English renditions, nameless, in a different count than the session: cannot tell -> new session
    expect(hlsJsAudioOrdinal([{ lang: 'en' }, { lang: 'en' }], tracks, 3)).toBe(-1);
  });
  it('odd tags: undetermined / missing languages fall back to the position rule only when the lists line up', () => {
    const t = [{ index: 1, language: 'und' }, { index: 2 }];
    expect(nativeHlsAudioOrdinal([{ language: 'und' }, { language: '' }], t, 2)).toBe(1);
    expect(nativeHlsAudioOrdinal([{ language: 'und' }], t, 2)).toBe(-1);
  });
  it('a single-audio transcode (one rendition) never maps: the switch becomes a new session', () => {
    expect(hlsJsAudioOrdinal([{ name: 'English 5.1', lang: 'en' }], tracks, 2)).toBe(-1);
  });
  it('an unknown session index is never mapped', () => {
    expect(hlsJsAudioOrdinal([{ name: 'English 5.1' }, { name: 'Japanese 2.0' }], tracks, 9)).toBe(-1);
  });
});
