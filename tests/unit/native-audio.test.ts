import { describe, expect, it } from 'vitest';
import { enableNativeAudio, nativeAudioOrdinal } from '../../web/src/player/nativeAudio';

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
