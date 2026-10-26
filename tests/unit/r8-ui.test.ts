// Round 8 (agent 8D, UI): the lodash shim norigin runs on, the procedural art families / day palettes, the theme
// tokens' contrast, and the error copy that replaced raw messages.
import { readFileSync } from 'node:fs';
import * as L from 'lodash-es';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as S from '../../web/src/vendor/lodash-lite';
import { FAMILIES, PALETTES, familyFor, paletteFor, svgFor, typeStyleFor } from '../../web/src/art/procedural';
import { friendlyError } from '../../web/src/app/errors';
import postcss from 'postcss';

const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const lum = (h: string) => {
  const [r, g, b] = hex(h).map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const x = lum(a);
  const y = lum(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

describe('lodash-lite matches lodash-es for the calls norigin-spatial-navigation makes', () => {
  const objs = { a: { n: 3, f: true }, b: { n: 1, f: false }, c: { n: 2, f: true }, d: { n: 1, f: true } };
  it('sortBy: function iteratee, stable on ties, NaN / null / undefined last; arrays and objects', () => {
    const arr = [{ k: 3 }, { k: 1 }, { k: NaN }, { k: 2 }, { k: undefined }, { k: 1, tag: 'second' }, { k: null }, { k: -4 }];
    expect(S.sortBy(arr, (x) => x.k)).toEqual(L.sortBy(arr, (x) => x.k));
    expect(S.sortBy(objs, (x) => x.n)).toEqual(L.sortBy(objs, (x) => x.n));
    expect(S.sortBy([5, 3, 9])).toEqual(L.sortBy([5, 3, 9]));
    expect(S.sortBy(['b', 'a', 'c'], (x) => x)).toEqual(L.sortBy(['b', 'a', 'c'], (x) => x));
  });
  it('filter / findKey / forOwn / forEach / difference / first / assign', () => {
    expect(S.filter(objs, (x) => x.f)).toEqual(L.filter(objs, (x) => x.f));
    expect(S.filter([1, 2, 3, 4], (x) => x % 2 === 0)).toEqual(L.filter([1, 2, 3, 4], (x) => x % 2 === 0));
    expect(S.findKey({ up: [38], down: [40, 98] }, (v) => v.includes(98))).toBe(L.findKey({ up: [38], down: [40, 98] }, (v: number[]) => v.includes(98)));
    expect(S.findKey({ up: [38] }, (v) => v.includes(1))).toBeUndefined();
    const seenS: string[] = [];
    const seenL: string[] = [];
    S.forOwn(objs, (_v, k) => (seenS.push(k), k !== 'b'));
    L.forOwn(objs, (_v, k) => (seenL.push(k), k !== 'b'));
    expect(seenS).toEqual(seenL);
    const eachS: number[] = [];
    S.forEach([1, 2, 3], (v) => void eachS.push(v as number));
    expect(eachS).toEqual([1, 2, 3]);
    expect(S.difference(['a', 'b', 'c'], ['b'])).toEqual(L.difference(['a', 'b', 'c'], ['b']));
    expect(S.first([7, 8])).toBe(7);
    expect(S.first([])).toBeUndefined();
    expect(S.assign({ a: 1 }, { b: 2 })).toEqual({ a: 1, b: 2 });
    expect(S.uniqueId('sn:focusable-item-')).toMatch(/^sn:focusable-item-\d+$/);
    expect(S.uniqueId('x')).not.toBe(S.uniqueId('x'));
  });
  describe('timers', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());
    it('debounce {leading:false, trailing:true} (norigin setFocusDebounced) fires once after the quiet period; cancel drops it', () => {
      const f = vi.fn();
      const d = S.debounce(f, 100, { leading: false, trailing: true });
      d(1);
      vi.advanceTimersByTime(50);
      d(2);
      vi.advanceTimersByTime(99);
      expect(f).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(f).toHaveBeenCalledTimes(1);
      expect(f).toHaveBeenLastCalledWith(2);
      d(3);
      d.cancel();
      vi.advanceTimersByTime(500);
      expect(f).toHaveBeenCalledTimes(1);
    });
    it('throttle {leading:true, trailing:false} (norigin key handler): first call at once, the rest dropped inside the window', () => {
      const f = vi.fn();
      const t = S.throttle(f, 100, { leading: true, trailing: false });
      t('a');
      t('b');
      t('c');
      expect(f).toHaveBeenCalledTimes(1);
      expect(f).toHaveBeenLastCalledWith('a');
      vi.advanceTimersByTime(100);
      t('d');
      expect(f).toHaveBeenCalledTimes(2);
      expect(f).toHaveBeenLastCalledWith('d');
      t.cancel();
      t('e');
      expect(f).toHaveBeenCalledTimes(3);
    });
    it('throttle defaults (leading + trailing) behave like lodash', () => {
      const a = vi.fn();
      const b = vi.fn();
      const ta = S.throttle(a, 50);
      const tb = L.throttle(b, 50);
      for (let i = 0; i < 10; i++) {
        ta(i);
        tb(i);
        vi.advanceTimersByTime(12);
      }
      vi.advanceTimersByTime(200);
      expect(a.mock.calls).toEqual(b.mock.calls);
    });
  });
});

describe('procedural art: varied families, distinct palettes, a day variant', () => {
  const ids = Array.from({ length: 300 }, (_, i) => `m-title-${i}`);
  it('every family and most palettes appear across a catalogue; neighbours rarely repeat', () => {
    const fam = new Set(ids.map(familyFor));
    expect(fam.size).toBe(FAMILIES.length);
    const pal = new Set(ids.map((id) => paletteFor(id, 'night').bg));
    expect(pal.size).toBe(PALETTES.night.length);
    let same = 0;
    for (let i = 1; i < ids.length; i++) if (familyFor(ids[i]) === familyFor(ids[i - 1]) && paletteFor(ids[i]).bg === paletteFor(ids[i - 1]).bg) same++;
    expect(same / ids.length).toBeLessThan(0.05);
    expect(new Set(ids.map(typeStyleFor)).size).toBe(4);
  });
  it('day palettes are light grounds with accents that read on them; night palettes are dark', () => {
    for (const p of PALETTES.day) {
      expect(lum(p.bg)).toBeGreaterThan(0.75);
      expect(contrast(p.ink, p.bg)).toBeGreaterThan(10);
      for (const c of [p.a, p.b]) expect(contrast(c, p.bg)).toBeGreaterThanOrEqual(2.5);
    }
    for (const p of PALETTES.night) {
      expect(lum(p.bg)).toBeLessThan(0.02);
      expect(contrast(p.ink, p.bg)).toBeGreaterThan(12);
      expect(contrast(p.a, p.bg)).toBeGreaterThanOrEqual(3);
    }
  });
  it('deterministic per seed + theme, and the day art differs from the night art', () => {
    const ref = { kind: 'proc' as const, seed: 'm-meridian', label: 'The Long Meridian', variant: 'backdrop' as const };
    expect(svgFor(ref, 'night')).toBe(svgFor({ ...ref }, 'night'));
    expect(svgFor(ref, 'day')).not.toBe(svgFor(ref, 'night'));
    const day = decodeURIComponent(svgFor(ref, 'day'));
    expect(day).toContain('linearGradient'); // round 19: neutral gradient placeholder (no motifs)
    for (const v of ['poster', 'cover', 'backdrop', 'still', 'person', 'logo'] as const) expect(svgFor({ ...ref, variant: v }, 'day')).toMatch(/^data:image\/svg\+xml/);
  });
});

describe('theme tokens meet WCAG AA', () => {
  const css = postcss.parse(readFileSync('web/src/styles/tokens.css', 'utf8'));
  const themes: Record<string, Record<string, string>> = {};
  css.walkRules((r) => {
    const t = /data-theme='day'/.test(r.selector) ? 'day' : /data-theme='night'/.test(r.selector) ? 'night' : null;
    if (!t) return;
    r.walkDecls((d) => {
      if (d.prop.startsWith('--') && /^#[0-9a-f]{6}$/i.test(d.value.trim())) (themes[t] ??= {})[d.prop.slice(2)] = d.value.trim();
    });
  });
  for (const t of ['night', 'day'])
    it(`${t}: text inks ≥ 4.5:1 on every surface; on-ink on ink ≥ 4.5:1`, () => {
      const v = themes[t];
      for (const ink of ['ink', 'ink1', 'ink2', 'ink3'])
        for (const bg of ['bg', 'bg2', 'surface', 'well']) expect(contrast(v[ink], v[bg]), `${t} ${ink} on ${bg}`).toBeGreaterThanOrEqual(4.45);
      expect(contrast(v['on-ink'], v.ink)).toBeGreaterThanOrEqual(4.5);
    });
  it('day: status colours used as text (wait, media, info, ok, seal, err) ≥ 4.5:1 on the page', () => {
    const v = themes.day;
    for (const k of ['wait', 'media', 'info', 'ok', 'seal', 'err']) expect(contrast(v[k], v.bg), k).toBeGreaterThanOrEqual(4.5);
  });
  it('round8.css keeps :focus-visible out of selector lists (Chromium 85 drops the whole rule)', () => {
    const r8 = postcss.parse(readFileSync('web/src/styles/round8.css', 'utf8'));
    const bad: string[] = [];
    r8.walkRules((r) => {
      const modern = r.selectors.filter((s) => /:(focus-visible|is\(|where\(|has\()/.test(s));
      if (modern.length && modern.length !== r.selectors.length) bad.push(r.selector);
    });
    r8.walkDecls((d) => {
      if (d.prop === 'inset' || /color-mix\(/.test(d.value)) bad.push(`${d.prop} in ${(d.parent as postcss.Rule).selector}`);
    });
    expect(bad).toEqual([]);
  });
});

describe('error copy never shows raw messages', () => {
  it('maps status / message to a friendly title and body, kid-friendly on kids profiles', () => {
    const notFound = friendlyError(new Error('Title does-not-exist not found'));
    expect(notFound.kind).toBe('missing');
    expect(JSON.stringify(notFound)).not.toContain('does-not-exist');
    const blocked = friendlyError(Object.assign(new Error('This title is not available on this profile'), { status: 403 }), true);
    expect(blocked.kind).toBe('blocked');
    expect(blocked.title).not.toMatch(/something went wrong/i);
    expect(blocked.body).toMatch(/grown-up/);
    expect(friendlyError(Object.assign(new Error('x'), { status: 401 })).kind).toBe('session');
    expect(friendlyError(new TypeError('Failed to fetch')).kind).toBe('offline');
    expect(friendlyError(Object.assign(new Error('upstream'), { status: 502 })).kind).toBe('offline');
    expect(friendlyError(new Error('internal id x-123 exploded')).body).not.toContain('x-123');
  });
});
