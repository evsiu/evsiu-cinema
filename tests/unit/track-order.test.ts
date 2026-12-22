import { describe, expect, it } from 'vitest';
import { inYourOrder } from '../../shared/track-order';

const t = (index: number, language: string, label = language) => ({ index, language, label });
const names = (x: { label?: string }[]) => x.map((y) => y.label);

describe('inYourOrder', () => {
  it('English is on top of both lists, however the file orders them and whatever the codes', () => {
    expect(names(inYourOrder([t(1, 'jpn', 'Japanese'), t(2, 'und', 'Audio'), t(3, 'en', 'English')], 'en'))).toEqual(['English', 'Japanese', 'Audio']);
    expect(names(inYourOrder([t(5, 'ara', 'Arabic'), t(6, 'spa', 'Spanish'), t(7, 'eng', 'English (SDH)'), t(8, 'eng', 'English'), t(9, 'chi', 'Chinese')], undefined, true))).toEqual(['English', 'English (SDH)', 'Arabic', 'Chinese', 'Spanish']);
  });
  it('a friend whose language is Spanish has Spanish, then English', () => {
    expect(names(inYourOrder([t(1, 'jpn', 'Japanese'), t(2, 'eng', 'English'), t(3, 'es', 'Spanish')], 'es'))).toEqual(['Spanish', 'English', 'Japanese']);
  });
  it('never reorders the list it was given', () => {
    const list = [t(1, 'jpn'), t(2, 'eng')];
    inYourOrder(list, 'en');
    expect(list[0]!.index).toBe(1);
  });
});
