// The title page "..." menu: pure logic (placement next to its button, language rows), kept apart from the React so vitest (no jsdom) can test it.
import { LANGUAGES, ORIGINAL_AUDIO } from '../../../shared/title-prefs';

export type Box = { left: number; top: number; right: number; bottom: number };
export type Placement = { left: number; top: number; width: number; maxHeight: number; side: 'below' | 'above' };

/**
 * Where the menu goes: under its button when it fits, over it when that fits, otherwise on the roomier side with a max-height (the
 * menu scrolls). Horizontally it starts at the button's left edge and is shifted left so it never crosses the right safe edge.
 * Everything stays inside `safe` (TV overscan margins) so nothing clips off screen.
 */
export function placeMenu(args: { anchor: Box; menuW: number; menuH: number; vw: number; vh: number; safeX: number; safeY: number; gap?: number }): Placement {
  const { anchor, vw, vh, safeX, safeY } = args;
  const gap = args.gap ?? 10;
  const width = Math.max(0, Math.min(args.menuW, vw - 2 * safeX));
  let left = anchor.left;
  if (left + width > vw - safeX) left = vw - safeX - width;
  if (left < safeX) left = safeX;
  const below = vh - safeY - anchor.bottom - gap;
  const above = anchor.top - safeY - gap;
  const h = args.menuH;
  if (h <= below) return { left, top: anchor.bottom + gap, width, maxHeight: below, side: 'below' };
  if (h <= above) return { left, top: anchor.top - gap - h, width, maxHeight: above, side: 'above' };
  // neither side holds it: use the larger one, but never a sliver (a button near the middle of a short screen): then take the whole safe height
  const roomy = Math.max(below, above);
  const full = vh - 2 * safeY;
  if (roomy < Math.min(full, 280)) return { left, top: safeY, width, maxHeight: full, side: 'below' };
  if (below >= above) return { left, top: anchor.bottom + gap, width, maxHeight: below, side: 'below' };
  return { left, top: safeY, width, maxHeight: above, side: 'above' };
}

export function langLabel(code: string): string {
  const known = LANGUAGES.find((l) => l.code === code)?.label;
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
/** Audio: every audio language of the title, then Original */
export function audioRows(audioCodes: string[] | undefined, cur: string): LangRow[] {
  return [...langOpts(audioCodes, cur), { v: ORIGINAL_AUDIO, label: 'Original' }].map((o) => ({ ...o, on: o.v === cur }));
}
/** Subtitles: Off, then every subtitle language of the title */
export function subtitleRows(subtitleCodes: string[] | undefined, cur: string): LangRow[] {
  return [{ v: 'off', label: 'Off' }, ...langOpts(subtitleCodes, cur)].map((o) => ({ ...o, on: o.v === cur }));
}
