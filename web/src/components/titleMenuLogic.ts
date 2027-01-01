// The title page "..." menu: pure logic (placement next to its button, language rows), kept apart from the React so vitest (no jsdom) can test it.
import { ORIGINAL_AUDIO } from '../../../shared/title-prefs';
import { LANGUAGES, SUB_LANGUAGES } from '../../../shared/lang-options';
import { variantLabel } from '../../../shared/langvariant';
import { ALL_CODES, LANG_REGIONS } from '../../../shared/lang-catalog';
import { langName, langSearchText } from '../../../shared/lang-names';
import { lang2 } from '../../../shared/lang-codes';

/**
 * The menu is one big sheet, sized in CSS from the viewport (vw / vh clamps inside the TV safe area, 6 % across and 5 % down). It opens next
 * to the "..." button that opened it (Edison, 12 Dec: on a wide monitor a sheet in the middle of the screen sat far from the button):
 * centred across on the button and clamped inside the safe area, just above the button when it fits there (the buttons sit low on the
 * page), else just below. When neither side has room for the whole sheet, the side with more room is used and the sheet is given that
 * height (`maxH`; the type scale then steps down to fit), as long as that side is at least half the screen; otherwise (phones, very short
 * windows) it falls back to the centred sheet.
 */
export type SafeBox = { left: number; top: number; width: number; height: number };
export type Rect = { left: number; top: number; right: number; bottom: number };
/** above: the sheet's bottom edge sits at `edge` (so it stays glued to the button whatever height the fit ends at); below: its top edge */
export type Placement = { side: 'above' | 'below'; left: number; edge: number; maxH?: number; originX: number } | { side: 'center' };

export function safeBox(vw: number, vh: number): SafeBox {
  return { left: vw * 0.06, top: vh * 0.05, width: vw * 0.88, height: vh * 0.9 };
}

export function placeMenu(vw: number, vh: number, btn: Rect, w: number, h: number): Placement {
  if (vw <= 700 || btn.bottom <= 0 || btn.top >= vh) return { side: 'center' }; // phones: a full-width sheet; button off screen: centre
  const safe = safeBox(vw, vh);
  const gap = Math.max(10, Math.round(vh * 0.012));
  const cx = (btn.left + btn.right) / 2;
  const left = Math.max(Math.ceil(safe.left), Math.min(Math.round(cx - w / 2), Math.floor(safe.left + safe.width - w)));
  const originX = Math.round(cx - left);
  const above = btn.top - gap - safe.top;
  const below = safe.top + safe.height - btn.bottom - gap;
  const up = Math.round(btn.top - gap);
  const down = Math.round(btn.bottom + gap);
  if (h <= above) return { side: 'above', left, edge: up, originX };
  if (h <= below) return { side: 'below', left, edge: down, originX };
  const room = Math.max(above, below);
  if (room < vh * 0.5 || (room < h * 0.75 && h <= safe.height)) return { side: 'center' }; // whole in the middle of the screen beats cut off beside the button (a Fire TV)
  const maxH = Math.floor(room);
  return above >= below ? { side: 'above', left, edge: up, maxH, originX } : { side: 'below', left, edge: down, maxH, originX };
}

/**
 * How far to scroll the page before placing (positive = down): the page was scrolled so the "..." button sits mid-screen, where the sheet
 * fits neither above nor below it. Scrolling up brings the button low enough for the whole sheet to fit above it (never past the safe
 * bottom); a button under the safe bottom is scrolled into view. 0 when it already fits, and on phones (the centred sheet).
 */
export function scrollToFit(vw: number, vh: number, btn: Rect, h: number): number {
  if (vw <= 700) return 0;
  const safe = safeBox(vw, vh);
  const gap = Math.max(10, Math.round(vh * 0.012));
  const floor = safe.top + safe.height; // the button's bottom may go down to here
  if (btn.bottom > floor) return Math.ceil(btn.bottom - floor);
  const need = safe.top + h + gap - btn.top; // how far the button has to come down for the sheet to fit above it
  if (need <= 0) return 0;
  if (safe.top + safe.height - btn.bottom - gap >= h) return 0; // fits below already
  return -Math.ceil(Math.min(need, floor - btn.bottom));
}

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
  return langName(code);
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

/** How many languages a column shows before the rest move behind "More". */
export const MENU_LANGS = 8;
/**
 * A film with 20 subtitle languages used to fill the sheet, and the type shrank until it all fitted: the longer the list, the smaller every word
 * (26 Dec 2026, on the Zidoo). The columns now stop at `max`: Off / Original, the one in use, yours and English always stay, then the list's own
 * order; the rest are first under "More".
 */
export function shortRows(rows: LangRow[], yours?: string, max = MENU_LANGS): { shown: LangRow[]; rest: LangRow[] } {
  if (rows.length <= max + 1) return { shown: rows, rest: [] };
  const must = (o: LangRow) => o.on || o.v === 'off' || o.v === ORIGINAL_AUDIO || o.v === 'en' || o.v === yours;
  let room = max - rows.filter(must).length;
  const keep = new Set(rows.filter((o) => must(o) || room-- > 0));
  return { shown: rows.filter((o) => keep.has(o)), rest: rows.filter((o) => !keep.has(o)) };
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

/** the line under the Audio column while a language is being added */
export function audioRequestNote(lang: string, st: { status: string; why?: string; down?: boolean } | undefined): string | undefined {
  if (!st) return undefined;
  const name = langLabel(lang);
  if (st.status === 'queued' || st.status === 'working') return `Adding ${name} audio from another copy. It lines up with this one, picture unchanged.`;
  if (st.status === 'ready') return `${name} audio is ready. Play uses it.`;
  if (st.status === 'failed' && st.down) return `${name} audio couldn’t be looked for just now. Try again in a moment.`;
  if (st.status === 'failed') return /line|probes|points|cut/.test(st.why ?? '') ? `No copy with ${name} audio lined up perfectly with this one, so none was added.` : `No copy with ${name} audio at full quality was found.`;
  return undefined;
}

/**
 * "More languages" picker (Edison's card, 14 Dec: found first, then regions; any language in the world, audio and subtitles). `top` = the
 * languages copies / subtitle sites of THIS title really carry (live check, most copies first), then the original and your language;
 * `list` = one region's languages A-Z, or, while typing, every language whose name (or code) matches. Languages the file already has are
 * left out (they are chips of the menu itself).
 */
export function pickerLists(o: { have?: string[]; found?: string[]; original?: string; yours?: string; region: string; query: string }): { top: { v: string; label: string }[]; list: { v: string; label: string }[] } {
  const base = (c: string) => lang2(c.toLowerCase()).split('-')[0]!;
  const have = new Set((o.have ?? []).map(base));
  const opt = (c: string) => ({ v: c, label: langName(c) });
  const ok = (c: string) => /^[a-z]{2}$/.test(c) && !have.has(c);
  const top = [...new Set([...(o.found ?? []), o.original, o.yours].filter((c): c is string => !!c && c !== 'off' && c !== ORIGINAL_AUDIO).map(base))].filter(ok).slice(0, 12).map(opt);
  const q = o.query.trim().toLowerCase();
  const byName = (a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label);
  if (q) {
    const all = ALL_CODES.filter(ok).map(opt);
    const fq = q.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const words = (x: { v: string }) => langSearchText(x.v).split(/[\s()-]+/);
    const starts = all.filter((x) => x.v === q || words(x).some((w) => w.startsWith(fq))).sort(byName);
    const inside = all.filter((x) => !starts.includes(x) && langSearchText(x.v).includes(fq)).sort(byName);
    return { top, list: [...starts, ...inside].slice(0, 30) };
  }
  const reg = LANG_REGIONS.find((r) => r.id === o.region) ?? LANG_REGIONS[0]!;
  return { top, list: reg.codes.filter(ok).map(opt).sort(byName) };
}

/** the line under the picker while a subtitle language is being looked for */
export function subtitleRequestNote(lang: string, st: { status: string; why?: string; has?: boolean; down?: boolean } | undefined, /** the copy has other subtitles, so a translation shows meanwhile */ translates = true): string | undefined {
  if (!st) return undefined;
  const name = langLabel(lang);
  if (!translates) {
    if (st.status === 'working' || st.status === 'queued') return `Looking for ${name} subtitles on subtitle sites. Play shows them as soon as they are found.`;
    if (st.status === 'failed') return st.down ? 'The subtitle sites aren’t answering right now. Try again in a moment.' : `No subtitle site has ${name} for this title yet, and this copy has none to translate.`;
  }
  if (st.status === 'working' || st.status === 'queued') return `Looking for ${name} subtitles on subtitle sites. Until one is found, Play shows a translated track.`;
  if (st.status === 'ready') return `${name} subtitles are ready. Play uses them.`;
  if (st.status === 'failed' && st.down) return `The subtitle sites aren’t answering right now. Play shows a translated track; try again in a moment.`;
  if (st.status === 'failed') return `No subtitle site has ${name} for this title yet. Play shows a translated track.`;
  return undefined;
}
