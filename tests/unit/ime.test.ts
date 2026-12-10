import { describe, expect, it } from 'vitest';
import { composeHangul, kanaCandidates, loadPinyin, pinyinCandidates, romajiToKana, toKatakana } from '../../web/src/components/ime/ime';

describe('TV keyboard input methods', () => {
  it('Korean: jamo build syllables, finals move to the next syllable, compound vowels and finals combine', () => {
    expect(composeHangul('ㅎㅏㄴㄱㅜㄱ')).toBe('한국');
    expect(composeHangul('ㄱㅣㅅㅐㅇㅊㅜㅇ')).toBe('기생충');
    expect(composeHangul('ㅎㅏㄴㅏ')).toBe('하나');
    expect(composeHangul('ㄷㅏㄹㄱ')).toBe('닭');
    expect(composeHangul('ㄷㅏㄹㄱㅏ')).toBe('달가');
    expect(composeHangul('ㄱㅗㅏ')).toBe('과');
    expect(composeHangul('ㅇㅗㅈㅣㅇㅇㅓ')).toBe('오징어');
    expect(composeHangul('ㅎ')).toBe('ㅎ');
  });
  it('Japanese: romaji to kana, small tsu, n, yoon, katakana', () => {
    expect(romajiToKana('sakura')).toBe('さくら');
    expect(romajiToKana('kitto')).toBe('きっと');
    expect(romajiToKana('shinkansen')).toBe('しんかんせn'); // the last n may still become na / ni ...
    expect(kanaCandidates('shinkansen')[0]!.text).toBe('しんかんせん');
    expect(romajiToKana('tokyo')).toBe('ときょ');
    expect(romajiToKana('toukyou')).toBe('とうきょう');
    expect(romajiToKana('kimetsu')).toBe('きめつ');
    expect(romajiToKana('sak')).toBe('さk');
    expect(toKatakana('となりのととろ')).toBe('トナリノトトロ');
    expect(kanaCandidates('naruto').map((c) => c.text)).toEqual(['なると', 'ナルト']);
    expect(kanaCandidates('pokemon').map((c) => c.text)).toEqual(['ぽけもん', 'ポケモン']);
    expect(kanaCandidates('sak')).toEqual([]);
  });
  it('Chinese: whole words first, then characters of the first syllable; Traditional on request', async () => {
    await loadPinyin();
    expect(pinyinCandidates('hongloumeng', false)[0]).toEqual({ text: '红楼梦', used: 11 });
    expect(pinyinCandidates('hongloumeng', true)[0]!.text).toBe('紅樓夢');
    const hong = pinyinCandidates('hong', false);
    expect(hong.map((c) => c.text)).toContain('红');
    expect(pinyinCandidates('zhongguo', true)[0]!.text).toBe('中國');
    expect(pinyinCandidates('ai', false)[0]!.text).toBe('爱');
    expect(pinyinCandidates('zh', false).length).toBeGreaterThan(5);
  });
});
