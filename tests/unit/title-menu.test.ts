// The title page "..." menu: one centered glass sheet (safe box, no-scroll type scale), language rows, no quality UI, and My List is never greyed.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { audioRows, langOpts, menuLangs, nextScale, subtitleRows } from '../../web/src/components/titleMenuLogic';
import { ORIGINAL_AUDIO } from '../../shared/title-prefs';

describe('safeBox / nextScale (the sheet never scrolls and never leaves the safe area)', () => {
  it('keeps the scale when the content fits (1 px of slack)', () => {
    expect(nextScale(1, 600, 600, 0.55)).toBe(1);
    expect(nextScale(1, 601, 600, 0.55)).toBe(1);
  });
  it('steps down by 8 % until it fits, and never below the floor', () => {
    let k = 1;
    let h = 1100; // content height at scale 1; it shrinks with the scale
    for (let i = 0; i < 20; i++) k = nextScale(k, h * k, 700, 0.55);
    expect(k).toBeGreaterThanOrEqual(0.55);
    expect(k).toBeLessThan(1);
    expect(h * k).toBeLessThanOrEqual(700 + 1);
    h = 4000;
    k = 1;
    for (let i = 0; i < 30; i++) k = nextScale(k, h * k, 700, 0.55);
    expect(k).toBe(0.55);
  });
});

describe('language rows', () => {
  it('lists every audio language the file carries, English first, plus Original, with the current one on', () => {
    const rows = audioRows(['ja', 'en', 'es', 'fr'], 'ja');
    expect(rows[0]!.v).toBe('en');
    expect(rows[rows.length - 1]!.v).toBe('orig');
    expect(rows.find((r) => r.on)!.v).toBe('ja');
    expect(rows.filter((r) => r.on)).toHaveLength(1);
    expect(rows.map((r) => r.v).sort()).toEqual(['en', 'es', 'fr', 'ja', 'orig']);
  });
  it('subtitles: Off first, then every subtitle language; a chosen language the file lacks stays listed', () => {
    const rows = subtitleRows(['en', 'de'], 'off');
    expect(rows[0]).toMatchObject({ v: 'off', on: true });
    expect(rows.map((r) => r.v).sort()).toEqual(['de', 'en', 'off']);
    expect(subtitleRows(['en'], 'pt').some((r) => r.v === 'pt' && r.on)).toBe(true);
  });
  it('unknown tracks (not probed yet) offer every supported language', () => {
    expect(langOpts(undefined, 'en').length).toBeGreaterThan(5);
  });
});

describe('quality UI is gone from the title page; My List is never greyed', () => {
  const title = readFileSync('web/src/pages/Title.tsx', 'utf8');
  const hero = readFileSync('web/src/components/Hero.tsx', 'utf8');
  it('Title.tsx has no Versions / lanes / Best-quality explainer', () => {
    expect(title).not.toMatch(/aria-label="Versions"|testId="lanes"|BestQualityExplainer|lane-\$\{|t\.lanes/);
    expect(title).not.toMatch(/playPath\([^)]*\{ lane/);
  });
  it('the + buttons (title page, menu row, hero) carry no unavailable / gate props', () => {
    for (const [src, id] of [[title, 'title-mylist'], [title, 'menu-mylist'], [hero, 'hero-list']] as const) {
      const at = src.indexOf(`testId="${id}"`);
      expect(at, id).toBeGreaterThan(0);
      const open = src.lastIndexOf('<Focusable', at);
      const tag = src.slice(open, at + 40);
      expect(tag, id).not.toMatch(/unavailable|gate|onBlocked/);
    }
  });
});

describe('menuLangs: only languages we can actually get', () => {
  const mine = { audio: 'en', subtitle: 'off' };
  it('on the NAS: the file (or the episode Play starts) decides, nothing else is offered', () => {
    expect(menuLangs({ audioLangCodes: ['ja', 'en'], subtitleLangCodes: ['en'] }, 'ja', mine)).toEqual({ audio: ['ja', 'en'], subtitle: ['en'] });
    expect(menuLangs({ audioLangCodes: ['en'] }, undefined, mine)).toEqual({ audio: ['en'], subtitle: [] });
  });
  it('not on the NAS: the original language and yours (subtitles in yours)', () => {
    expect(menuLangs({ facts: { originalLang: 'ko' } }, undefined, mine)).toEqual({ audio: ['ko', 'en'], subtitle: ['en'] });
    expect(menuLangs({ facts: { originalLang: 'ko' } }, undefined, { audio: 'en', subtitle: 'es' })).toEqual({ audio: ['ko', 'en'], subtitle: ['es'] });
  });
  it('an original language you speak is offered once; a remembered original wins over TMDB facts', () => {
    expect(menuLangs({ facts: { originalLang: 'en' } }, undefined, mine)).toEqual({ audio: ['en'], subtitle: ['en'] });
    expect(menuLangs({ facts: { originalLang: 'xx' } }, 'fr', mine).audio).toEqual(['fr', 'en']);
  });
  it('the rows built from them: the short list, then Original; Off first for subtitles', () => {
    const l = menuLangs({ facts: { originalLang: 'ja' } }, undefined, mine);
    expect(audioRows(l.audio, ORIGINAL_AUDIO, 'ja').map((r) => r.v)).toEqual(['en', 'ja', ORIGINAL_AUDIO]);
    expect(subtitleRows(l.subtitle, 'off').map((r) => r.v)).toEqual(['off', 'en']);
  });
});
