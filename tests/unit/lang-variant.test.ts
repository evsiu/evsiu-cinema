// Dialects and regional variants (shared/langvariant.ts): read only from evidence, used by labels, the audio / subtitle pick and Settings.
import { describe, expect, it } from 'vitest';
import { variantFit } from '../../shared/langvariant';
import { trackVariant } from '../../shared/langdetect';
import { distinctAudioTracks, pickAudioTrack, type AudioTrackInfo } from '../../shared/quality/audio';
import { shieldCaps } from '../../shared/quality/caps';
import { langCode, sameSpoken } from '../../shared/title-prefs';
import { pickSubtitleTrack, subtitleLangFor } from '../../shared/subtitle-pick';
import { langLabel } from '../../web/src/components/titleMenuLogic';

describe('trackVariant: from tags and titles, never guessed', () => {
  it('tags', () => {
    expect(trackVariant('yue', '', 'audio')).toBe('zh-yue');
    expect(trackVariant('cmn', undefined, 'audio')).toBe('zh-cmn');
    expect(trackVariant('pob', '', 'sub')).toBe('pt-br');
    expect(trackVariant('es-419', '', 'audio')).toBe('es-419');
    expect(trackVariant('zh-TW', '', 'sub')).toBe('zh-hant');
    expect(trackVariant('zh-TW', '', 'audio')).toBeUndefined(); // a script tag says nothing about speech
  });
  it('titles', () => {
    expect(trackVariant('chi', 'Chinese - Cantonese - AAC - Stereo', 'audio')).toBe('zh-yue');
    expect(trackVariant('chi', 'Mandarin', 'audio')).toBe('zh-cmn');
    expect(trackVariant('chi', '繁體中文', 'sub')).toBe('zh-hant');
    expect(trackVariant('chi', 'CHS', 'sub')).toBe('zh-hans');
    expect(trackVariant('spa', 'Spanish (Latin America)', 'audio')).toBe('es-419');
    expect(trackVariant('spa', 'Castellano', 'sub')).toBe('es-es');
    expect(trackVariant('spa', 'European', 'audio')).toBe('es-es');
    expect(trackVariant('por', 'Brazilian', 'audio')).toBe('pt-br');
    expect(trackVariant('fre', 'VFQ', 'audio')).toBe('fr-ca');
    expect(trackVariant('fre', 'TrueFrench', 'audio')).toBe('fr-fr');
    expect(trackVariant('por', 'Portuguese (BR)', 'sub')).toBe('pt-br');
  });
  it('no evidence, or the wrong language: nothing', () => {
    expect(trackVariant('chi', 'Chinese - AAC - Stereo', 'audio')).toBeUndefined();
    expect(trackVariant('spa', 'Spanish - Dolby Digital - 5.1', 'audio')).toBeUndefined();
    expect(trackVariant('eng', 'English (Latin America commentary)', 'audio')).toBeUndefined();
    expect(trackVariant('chi', 'Simplified', 'audio')).toBeUndefined(); // a script, not speech
    expect(trackVariant(undefined, 'TC', 'sub')).toBeUndefined(); // a short token needs the tag to say Chinese
    expect(trackVariant('chi', 'TC', 'sub')).toBe('zh-hant');
    expect(trackVariant('spa', 'Latino / Castellano', 'audio')).toBeUndefined(); // two answers: none
  });
  it('fit: Cantonese never fits Mandarin; Spanish variants fit each other', () => {
    expect(variantFit('zh-yue', 'zh-cmn')).toBe(0);
    expect(variantFit('es-419', 'es-es')).toBe(1);
    expect(variantFit('es-419', undefined)).toBe(1);
    expect(variantFit(undefined, 'es-es')).toBe(2);
  });
});

const t = (index: number, language: string, title: string, codec = 'aac', channels = 2, isDefault = false): AudioTrackInfo => {
  const variant = trackVariant(language, title, 'audio');
  return { index, language, title, codec, channels, isDefault, ...(variant ? { variant } : {}) };
};
describe('audio pick and list with dialects', () => {
  const caps = shieldCaps();
  const hk = [t(1, 'chi', 'Cantonese', 'ac3', 6, true), t(2, 'chi', 'Mandarin', 'eac3', 6), t(3, 'eng', 'English', 'ac3', 6)];
  it('a Cantonese wish plays Cantonese even when Mandarin sounds better; Mandarin plays Mandarin', () => {
    expect(pickAudioTrack(hk, caps, { languages: ['zh-yue'] })?.index).toBe(1);
    expect(pickAudioTrack(hk, caps, { languages: ['zh-cmn'] })?.index).toBe(2);
  });
  it('a dialect the file lacks: a Chinese track that does not say, never the other dialect', () => {
    expect(pickAudioTrack([t(1, 'chi', 'Mandarin'), t(3, 'eng', 'English')], caps, { languages: ['zh-yue'] })?.index).toBe(3);
    expect(pickAudioTrack([t(1, 'chi', 'Chinese'), t(3, 'eng', 'English')], caps, { languages: ['zh-yue'] })?.index).toBe(1);
  });
  it('no wish: the default track and its own dialect', () => {
    expect(pickAudioTrack(hk.map((x) => ({ ...x, language: x.language })), caps, { languages: ['ko'] })?.index).toBe(3);
    expect(pickAudioTrack([t(1, 'chi', 'Cantonese', 'aac', 2, true), t(2, 'chi', 'Mandarin', 'eac3', 6)], caps, { languages: ['de'] })?.index).toBe(1);
  });
  it('Mandarin and Cantonese are two entries in the audio list, not one', () => {
    expect([...distinctAudioTracks(hk, caps)].sort()).toEqual([1, 2, 3]);
  });
});

describe('preferences with dialects', () => {
  it("TMDB 'cn' is Cantonese; variant codes stay; labels", () => {
    expect(langCode('cn')).toBe('zh-yue');
    expect(langCode('zh')).toBe('zh');
    expect(langCode('pt-BR')).toBe('pt-br');
    expect(langLabel('zh-yue')).toBe('Cantonese');
    expect(langLabel('es-419')).toBe('Spanish (Latin America)');
    expect(langLabel('zh-hant')).toBe('Chinese (Traditional)');
  });
  it('a Cantonese speaker gets subtitles on Mandarin audio, none on Cantonese; a Spain viewer none on Latin American', () => {
    expect(sameSpoken('zh-yue', 'zh-cmn')).toBe(false);
    expect(sameSpoken('zh-yue', 'chi')).toBe(true);
    expect(sameSpoken('es-es', 'es-419')).toBe(true);
    const s = { defaultAudioLang: 'zh-yue', originalLanguage: true } as const;
    expect(subtitleLangFor({ audioLang: 'orig', subtitleLang: 'zh-yue', quality: 'auto', autoSubs: true }, s, 'zh-cmn')).toBe('zh-yue');
    expect(subtitleLangFor({ audioLang: 'orig', subtitleLang: 'zh-yue', quality: 'auto', autoSubs: true }, s, 'zh-yue')).toBe('off');
  });
  it('subtitles: the wished script / region first, then any of the language', () => {
    const subs = [{ index: 4, language: 'chi', variant: 'zh-hans' }, { index: 5, language: 'chi', variant: 'zh-hant' }, { index: 6, language: 'por' }, { index: 7, language: 'por', variant: 'pt-br' }];
    expect(pickSubtitleTrack(subs, 'zh-hant')).toBe(5);
    expect(pickSubtitleTrack(subs, 'zh-yue')).toBe(5); // a Cantonese reader: Traditional
    expect(pickSubtitleTrack(subs, 'zh-cmn')).toBe(4); // Mandarin says nothing about the script: file order
    expect(pickSubtitleTrack(subs, 'pt-br')).toBe(7);
    expect(pickSubtitleTrack(subs, 'pt-pt')).toBe(6);
  });
});
