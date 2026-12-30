// Which translated subtitle tracks a play offers, and which real track each is made from (server/src/playback/subtranslate.ts makes them).
// Pure; tests in tests/unit/translated-subs.test.ts.
import { langName } from '../lang-names';
import { BASE_LANGS, variantLabel } from '../langvariant';
import { lang3 } from '../lang-codes';
import type { Track } from '../types';

/** translated tracks are numbered from here (Jellyfin's own stream indexes are small) */
export const TRANSLATED_BASE = 900_000;

const partial = (t: Track) => /\b(forced|signs?|songs?|commentary)\b/i.test(t.label);

/** the app's subtitle languages: each plain language, Chinese as its two scripts; a variant you set replaces its plain language */
export function translationTargets(yours?: string): string[] {
  const list = BASE_LANGS.map(([c]) => c).flatMap((c) => (c === 'zh' ? ['zh-hans', 'zh-hant'] : [c]));
  const y = yours?.toLowerCase();
  if (!y || y === 'orig' || y === 'off') return list;
  const base = y.split('-')[0]!;
  if (base === 'zh') return y === 'zh-yue' ? [...list, 'zh-yue'] : list;
  // any other language in the world (Edison, 14 Dec): the one you picked joins the list
  if (!list.includes(base)) return /^[a-z]{2}$/.test(base) ? [...list, base] : list;
  return list.map((c) => (c === base ? y : c));
}

/** does the title already have a real, full track for `code`? (plain Chinese counts as Simplified; a variant needs that variant or a plain track) */
function hasReal(real: Track[], code: string): boolean {
  const same = real.filter((t) => lang3(t.language) === lang3(code));
  if (!code.includes('-')) return same.length > 0;
  if (code === 'zh-hans') return same.some((t) => !t.variant || t.variant === 'zh-hans' || t.variant === 'zh-cmn');
  return same.some((t) => t.variant === code);
}

/** the real track to translate from: a full text track the server can read, English first (translates best), then the original language */
export function translationSource(subs: Track[], original?: string): Track | undefined {
  const ok = subs.filter((t) => !t.dup && !t.translated && !t.sound && t.format === 'vtt' && (t.cues || t.url) && !partial(t) && !/\b(sdh|cc)\b/i.test(t.label));
  const okAny = ok.length ? ok : subs.filter((t) => !t.dup && !t.translated && !t.sound && t.format === 'vtt' && (t.cues || t.url) && !partial(t));
  // nothing to read at all, or only pictures: what is heard
  if (!okAny.length) return subs.find((t) => t.sound);
  return okAny.find((t) => lang3(t.language) === 'eng') ?? (original ? okAny.find((t) => lang3(t.language) === lang3(original)) : undefined) ?? okAny[0];
}

/** the translated tracks to add: one per app language the title has no real full track in */
export function plannedTranslations(subs: Track[], o: { yours?: string; original?: string } = {}): { source: Track; tracks: Track[] } | null {
  const source = translationSource(subs, o.original);
  if (!source) return null;
  const real = subs.filter((t) => !t.dup && !t.translated && !t.online && t.format !== 'burn-in' && !partial(t));
  const tracks: Track[] = [];
  translationTargets(o.yours).forEach((code, i) => {
    if (hasReal(real, code) || lang3(code) === lang3(source.language)) return;
    const name = (code === 'zh-yue' ? variantLabel(code, 'sub') : variantLabel(code)) ?? BASE_LANGS.find(([c]) => c === code)?.[1] ?? langName(code);
    tracks.push({ index: TRANSLATED_BASE + i, label: `${name} · Translated`, language: code, format: 'vtt', translated: { from: source.index }, ...(code.includes('-') ? { variant: code } : {}) });
  });
  return tracks.length ? { source, tracks } : null;
}
