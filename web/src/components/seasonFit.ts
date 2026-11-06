// Fitting a season / holiday tile's name to its tile: as large as reads well, never more than a bounded share of the art.
// Pure maths (unit test: tests/unit/season-fit.test.ts). The result is a RATIO of the tile's width (font-size / tile width), so the
// CSS can multiply it by the tile's width token (--bt-w) with no JS at render time and no container-query units (old TV webviews).

/** model of the tile and its type; glyph is deliberately a little wide (Jost 500 + a system-UI fallback average 0.50-0.55 em per character) */
export const FIT = {
  /** average advance of a character, in em */
  glyph: 0.56,
  /** line height of the title, in em */
  lineH: 1.12,
  /** side padding of the label, each side, as a share of the tile's width */
  padX: 0.06,
  /** bottom padding of the label strip, as a share of the tile's width */
  padBottom: 0.034,
  /** the label strip never takes more than this share of the tile's height */
  maxShare: 0.35,
  /** width / height of a season tile */
  aspect: 15.2 / 8.55,
  /** the largest a name may get, as a share of the tile's width (a short name is big, not huge) */
  maxRatio: 0.115,
  /** a second line is worth it only when it makes the type at least this much bigger */
  twoLineGain: 1.12,
} as const;

/** the longest line when the name is broken at a word boundary into 1 or 2 balanced lines (in characters) */
export function longestLine(label: string, lines: 1 | 2): number {
  const text = label.trim().replace(/\s+/g, ' ');
  if (lines === 1) return text.length;
  const words = text.split(' ');
  if (words.length < 2) return text.length;
  let best = text.length;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(' ').length;
    const b = words.slice(i).join(' ').length;
    best = Math.min(best, Math.max(a, b));
  }
  return best;
}

export interface Fit {
  /** font-size / tile width */
  ratio: number;
  /** lines the name is set on (1 or 2) */
  lines: 1 | 2;
}

/** the title's size for a name: by its length (characters per line) and its word count (whether a balanced second line exists) */
export function fitLabel(label: string): Fit {
  const n = Math.max(1, label.trim().length);
  const wide = 1 - 2 * FIT.padX;
  const heightBudget = FIT.maxShare / FIT.aspect - FIT.padBottom; // in tile widths
  const size = (lines: 1 | 2): number => Math.min(FIT.maxRatio, wide / (Math.max(1, longestLine(label, lines)) * FIT.glyph), heightBudget / (lines * FIT.lineH));
  const one = size(1);
  const two = n >= 2 && /\s/.test(label.trim()) ? size(2) : 0;
  return two > one * FIT.twoLineGain ? { ratio: round(two), lines: 2 } : { ratio: round(one), lines: 1 };
}

const round = (x: number): number => Math.round(x * 10000) / 10000;

/** the same size in px for a tile of a given width, kept at or above a floor (the TV label floor) */
export function fitPx(label: string, tileWidthPx: number, floorPx = 0): number {
  return Math.max(floorPx, fitLabel(label).ratio * tileWidthPx);
}
