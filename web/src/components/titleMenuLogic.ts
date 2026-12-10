// The title page "..." menu: pure logic (placement next to its button, language rows), kept apart from the React so vitest (no jsdom) can test it.
import { ORIGINAL_AUDIO } from '../../../shared/title-prefs';
import { LANGUAGES, SUB_LANGUAGES } from '../../../shared/lang-options';
import { variantLabel } from '../../../shared/langvariant';

/**
 * The menu is one big sheet in the middle of the screen. It is sized in CSS from the viewport (vw / vh clamps inside the TV safe area,
 * 6 % across and 5 % down); this is the same maths for the code that has to know it (and for the tests): the box the sheet may use.
 */
export type SafeBox = { left: number; top: number; width: number; height: number };

/**
 * No scrolling: when the content is taller than the room (very many languages, a small viewport) the sheet's type scale is stepped down
 * (x0.92 a time, never under `floor`) until it fits; at the floor it falls back to scrolling. Returns the next scale, or the same one when done.
 */
export function nextScale(scale: number, contentH: number, roomH: number, floor: number): number {
  if (contentH <= roomH + 1 || scale <= floor) return scale;
  return Math.max(floor, Math.round(scale * 0.92 * 1000) / 1000);
}

export function langLabel(code: string): string {
  const known = variantLabel(code) ?? [...LANGUAGES, ...SUB_LANGUAGES].find((l) => l.code === code)?.label;
  if (known) return known;
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) ?? code.toUpperCase();
  } catch {
    return code.toUpperCase();
  }
}

/** only the languages the file carries (plus the one currently chosen, so it never vanishes); every language when the title's tracks are unknown */
export function langOpts(codes: string[] | undefined, cur: string): { v: string; label: string }[] {
  if (!codes) return LANGUAGES.map((l) => ({ v: l.code, label: l.label }));
  const all = [...codes];
  if (cur !== 'off' && cur !== ORIGINAL_AUDIO && !all.includes(cur)) all.push(cur);
  return all.sort((a, b) => (a === 'en' ? -1 : b === 'en' ? 1 : langLabel(a).localeCompare(langLabel(b)))).map((c) => ({ v: c, label: langLabel(c) }));
}

export type LangRow = { v: string; label: string; on: boolean };
/** Audio: every audio language of the title, then Original (named when the title's original language is known) */
export function audioRows(audioCodes: string[] | undefined, cur: string, original?: string): LangRow[] {
  return [...langOpts(audioCodes, cur), { v: ORIGINAL_AUDIO, label: original ? `Original (${langLabel(original)})` : 'Original' }].map((o) => ({ ...o, on: o.v === cur }));
}
/** Subtitles: Off, then every subtitle language of the title */
export function subtitleRows(subtitleCodes: string[] | undefined, cur: string): LangRow[] {
  return [{ v: 'off', label: 'Off' }, ...langOpts(subtitleCodes, cur)].map((o) => ({ ...o, on: o.v === cur }));
}

/**
 * Which languages the menu may offer (Edison, 10 Dec: only what we can actually get). On the NAS the file's own tracks decide (the BFF sends
 * them; for a show, the episode Play would start). Not on the NAS yet: nobody knows which dubs a release will carry until one is found, so
 * only the languages the fetch aims for are offered: the original language and your language (subtitles: your language). The chosen one
 * is always kept (langOpts).
 */
export function menuLangs(t: { audioLangCodes?: string[]; subtitleLangCodes?: string[]; facts?: { originalLang?: string }; language?: string }, original: string | undefined, mine: { audio: string; subtitle: string }): { audio: string[]; subtitle: string[] } {
  if (t.audioLangCodes || t.subtitleLangCodes) return { audio: t.audioLangCodes ?? [], subtitle: t.subtitleLangCodes ?? [] };
  const uniq = (xs: (string | undefined)[]) => [...new Set(xs.filter((x): x is string => !!x && x !== 'off' && x !== ORIGINAL_AUDIO))];
  const orig = original ?? t.facts?.originalLang ?? (t.language && t.language !== 'xx' ? t.language : undefined);
  return { audio: uniq([orig, mine.audio]), subtitle: uniq([mine.subtitle === 'off' ? mine.audio : mine.subtitle]) };
}
