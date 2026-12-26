// The title page "..." menu: one glass sheet that opens next to its button (safe box, no-scroll type scale), language rows, no quality UI, and My List is never greyed.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { audioRows, langOpts, menuLangs, nextScale, placeMenu, scrollToFit, shortRows, subtitleRows } from '../../web/src/components/titleMenuLogic';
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

describe('placeMenu (the sheet opens next to the "..." button and never leaves the safe area)', () => {
  const btn = (l: number, t: number, s = 80) => ({ left: l, top: t, right: l + s, bottom: t + s });
  it('3440x1440 (Edison\'s ultrawide): just above the button, centred on it, inside the safe area', () => {
    const p = placeMenu(3440, 1440, btn(1061, 1035), 1806, 772);
    expect(p.side).toBe('above');
    if (p.side === 'center') return;
    expect(p.edge).toBeLessThan(1035);
    expect(1035 - p.edge).toBeLessThan(30);
    expect(p.left).toBeGreaterThanOrEqual(3440 * 0.06);
    expect(p.left + 1806).toBeLessThanOrEqual(3440 * 0.94 + 1);
    expect(p.originX).toBe(1101 - p.left); // the animation grows from the button's centre
    expect(p.maxH).toBeUndefined();
  });
  it('5120x2160: above, and the sheet is not pushed into the middle of the screen', () => {
    const p = placeMenu(5120, 2160, btn(1061, 1698), 1806, 772);
    expect(p.side).toBe('above');
    if (p.side === 'center') return;
    expect(p.left).toBeLessThan(1101); // starts left of the button: the button sits under the sheet, not 1000 px away
    expect(p.left + 1806).toBeGreaterThan(1101);
  });
  it('below when the button is high and there is no room above', () => {
    const p = placeMenu(1920, 1080, btn(800, 100), 1600, 600);
    expect(p).toMatchObject({ side: 'below' });
    if (p.side !== 'center') expect(p.edge).toBeGreaterThan(180);
  });
  it('TV 1080p: not quite room above -> above with a height cap (the type scale shrinks a little)', () => {
    const p = placeMenu(1920, 1080, btn(852, 733, 58), 1684, 708);
    expect(p.side).toBe('above');
    if (p.side !== 'center') expect(p.maxH).toBeLessThan(708);
  });
  it('phones, and a side under half the screen, fall back to the centred sheet', () => {
    expect(placeMenu(390, 664, btn(204, 544, 44), 366, 604).side).toBe('center');
    expect(placeMenu(1280, 600, btn(600, 280, 50), 1100, 560).side).toBe('center');
  });
});

describe('scrollToFit (a scrolled page brings the button down so the sheet fits above it)', () => {
  const b = (t: number) => ({ left: 800, top: t, right: 857, bottom: t + 58 });
  it('button mid-screen on 1080p: scrolls up until the sheet fits above, then placeMenu puts it there', () => {
    const dy = scrollToFit(1920, 1080, b(476), 708);
    expect(dy).toBeLessThan(0);
    const after = b(476 - dy);
    expect(after.bottom).toBeLessThanOrEqual(1080 * 0.95 + 1);
    expect(placeMenu(1920, 1080, after, 1684, 708).side).toBe('above');
  });
  it('nothing to do when it already fits, or on phones', () => {
    expect(scrollToFit(1920, 1080, b(776), 708)).toBe(0);
    expect(scrollToFit(390, 664, b(300), 600)).toBe(0);
  });
  it('a button under the safe bottom is scrolled into view', () => {
    expect(scrollToFit(1920, 1080, b(1100), 708)).toBeGreaterThan(0);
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

describe('a long language list stops before the menu has to shrink (26 Dec 2026)', () => {
  const many = ['en', 'ar', 'zh', 'da', 'nl', 'fi', 'fr', 'de', 'it', 'ja', 'ko', 'no', 'pl', 'pt', 'ru', 'es', 'sv', 'tr'];
  it('a short list is left whole', () => {
    const rows = subtitleRows(['en', 'es', 'fr'], 'off');
    expect(shortRows(rows)).toEqual({ shown: rows, rest: [] });
  });
  it('Off, English, yours and the one in use always stay, in the list order; the rest go under More', () => {
    const { shown, rest } = shortRows(subtitleRows(many, 'tr'), 'sv');
    expect(shown).toHaveLength(8);
    expect(shown.map((r) => r.v)).toEqual(expect.arrayContaining(['off', 'en', 'sv', 'tr']));
    expect(shown.filter((r) => r.on).map((r) => r.v)).toEqual(['tr']);
    expect([...shown, ...rest].map((r) => r.v).sort()).toEqual(['off', ...many].sort());
  });
  it('audio keeps Original', () => {
    const { shown } = shortRows(audioRows(many, 'en', 'ko'));
    expect(shown.at(-1)?.label).toBe('Original (Korean)');
  });
});
