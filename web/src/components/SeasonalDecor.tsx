// Seasonal decorations in the Taliesin language: small geometric ornaments (straight lines, circles and squares in the
// manner of Wright's art-glass — never characters, brands or clip-art), per-season accent colours, and a very faint
// ambient backdrop (a dozen CSS-animated motes: transform/opacity only, off with reduced motion and glass-lite).
// All art here is original SVG. Styles: web/src/styles/seasonal.css.
import { useMemo } from 'react';
import { useLocation } from 'react-router-dom';
import { hash32, parseDateOverride, type CollectionDef, type CollectionGroup, type SeasonTheme } from '../../../shared/catalog/collections';
import { useApp } from '../app/context';
import '../styles/seasonal.css';

const DATE_KEY = 'evsiu.collections.date';

/** `?date=YYYY-MM-DD` (testing seasons): remembered for the tab, so moving between pages keeps the same "today" */
export function useCollectionsDate(): { at: Date; override?: string } {
  const loc = useLocation();
  return useMemo(() => {
    const read = (s: string) => new URLSearchParams(s).get('date') ?? undefined;
    let v = read(loc.search) ?? (typeof window !== 'undefined' ? read(window.location.search) : undefined);
    try {
      if (v && /^\d{4}-\d{2}-\d{2}$/.test(v)) sessionStorage.setItem(DATE_KEY, v);
      else v = sessionStorage.getItem(DATE_KEY) ?? undefined;
    } catch {
      /* storage blocked: the URL alone decides */
    }
    const at = parseDateOverride(v, new Date());
    return { at, override: v };
  }, [loc.search]);
}

/** Settings → Seasonal decorations (default On) */
export function useSeasonalOn(): boolean {
  const { settings } = useApp();
  return settings.seasonalDecor !== false;
}

const P = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'square' as const, strokeLinejoin: 'miter' as const };

/** 32×32 ornaments, one per season. Colour comes from CSS (`color` = the season accent, `--season-b` = the second). */
function ornamentPaths(theme: SeasonTheme) {
  switch (theme) {
    case 'halloween':
      // a crescent moon built from two circles, with a bat of straight facets crossing a horizon bar
      return (
        <>
          <path d="M21 3.5 A7.5 7.5 0 1 0 28.5 13 A6 6 0 0 1 21 3.5 Z" fill="var(--season-a)" opacity="0.92" />
          <path d="M4 22 L9 19 L12 21 L16 17 L20 21 L23 19 L28 22 L22 22 L16 25 L10 22 Z" fill="var(--season-b)" stroke="none" />
          <path {...P} d="M3 28 H29" opacity="0.6" />
          <path {...P} d="M6 28 V31 M16 28 V31 M26 28 V31" opacity="0.4" />
        </>
      );
    case 'christmas':
      // a snow crystal: three lines at 60°, square nodes, and a gold centre
      return (
        <>
          <path {...P} d="M16 3 V29 M4.7 9.5 L27.3 22.5 M4.7 22.5 L27.3 9.5" />
          <path {...P} d="M13 6 L16 9 L19 6 M13 26 L16 23 L19 26" opacity="0.8" />
          <rect x="13.5" y="13.5" width="5" height="5" fill="var(--season-b)" stroke="none" transform="rotate(45 16 16)" />
          <rect x="3" y="8" width="3" height="3" fill="var(--season-a)" stroke="none" />
          <rect x="26" y="21" width="3" height="3" fill="var(--season-a)" stroke="none" />
        </>
      );
    case 'valentine':
      // a geometric rose: nested squares turned against each other around a circle
      return (
        <>
          <rect x="7" y="7" width="18" height="18" {...P} transform="rotate(45 16 16)" />
          <rect x="9.5" y="9.5" width="13" height="13" {...P} transform="rotate(22.5 16 16)" opacity="0.75" />
          <circle cx="16" cy="16" r="4" fill="var(--season-a)" />
          <path {...P} d="M16 27 V31 M12 29 H20" opacity="0.6" />
        </>
      );
    case 'newyear':
      return (
        <>
          <circle cx="16" cy="16" r="5" fill="var(--season-a)" />
          <circle cx="16" cy="16" r="10" {...P} opacity="0.7" />
          <path {...P} d="M16 1 V5 M16 27 V31 M1 16 H5 M27 16 H31 M5.5 5.5 L8 8 M24 24 L26.5 26.5 M26.5 5.5 L24 8 M8 24 L5.5 26.5" stroke="var(--season-b)" />
        </>
      );
    case 'harvest':
      // wheat: a stem of chevrons
      return (
        <>
          <path {...P} d="M16 30 V6" />
          <path {...P} d="M10 10 L16 6 L22 10 M10 15 L16 11 L22 15 M10 20 L16 16 L22 20" stroke="var(--season-a)" />
          <rect x="5" y="25" width="22" height="3" fill="var(--season-b)" stroke="none" />
        </>
      );
    case 'heritage':
      return (
        <>
          <rect x="4" y="4" width="14" height="14" {...P} />
          <rect x="14" y="14" width="14" height="14" fill="var(--season-a)" stroke="none" opacity="0.85" />
          <rect x="14" y="14" width="4" height="4" fill="var(--season-b)" stroke="none" />
        </>
      );
    case 'awards':
      return (
        <>
          <path d="M16 3 L19 12 L28 12 L21 18 L24 27 L16 21 L8 27 L11 18 L4 12 L13 12 Z" fill="var(--season-a)" stroke="none" />
          <path {...P} d="M6 30 H26" stroke="var(--season-b)" />
        </>
      );
    case 'spring':
      return (
        <>
          <circle cx="16" cy="10" r="5" fill="var(--season-b)" />
          <circle cx="10" cy="16" r="5" fill="var(--season-b)" opacity="0.8" />
          <circle cx="22" cy="16" r="5" fill="var(--season-b)" opacity="0.8" />
          <circle cx="16" cy="16" r="3" fill="var(--season-a)" />
          <path {...P} d="M16 21 V31 M16 26 L21 23" stroke="var(--season-a)" />
        </>
      );
    case 'pride':
      return (
        <>
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <rect key={i} x={4 + i * 4} y={22 - i * 3} width="3.2" height={6 + i * 3} fill={`hsl(${i * 55 + 330}, 55%, 62%)`} stroke="none" />
          ))}
          <path {...P} d="M3 29 H29" />
        </>
      );
    case 'summer':
      return (
        <>
          <circle cx="16" cy="14" r="7" fill="var(--season-a)" />
          <path {...P} d="M3 22 H29 M7 26 H25 M11 30 H21" stroke="var(--season-b)" />
        </>
      );
    case 'school':
      return (
        <>
          <rect x="5" y="20" width="22" height="4" fill="var(--season-a)" stroke="none" />
          <rect x="7" y="15" width="18" height="4" fill="var(--season-b)" stroke="none" />
          <rect x="9" y="10" width="14" height="4" {...P} />
          <path {...P} d="M16 3 V8" />
          <rect x="14" y="2" width="4" height="3" fill="var(--season-a)" stroke="none" />
        </>
      );
  }
}

export function SeasonOrnament({ theme, size = 30, className = '' }: { theme: SeasonTheme; size?: number; className?: string }) {
  return (
    <svg className={`season-ornament ${className}`} width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      {ornamentPaths(theme)}
    </svg>
  );
}

const GROUP_HUE: Record<CollectionGroup, number> = { seasonal: 32, genres: 190, moods: 14, occasions: 60, acclaim: 45, eras: 25, franchises: 210, studios: 150 };

/**
 * A collection's tile art: a deterministic Wright-style composition (a grid of squares, a circle, a bar) from the
 * collection id, in its group's hue — or the season ornament for seasonal ones.
 */
export function CollectionGlyph({ def }: { def: CollectionDef }) {
  if (def.theme) return <SeasonOrnament theme={def.theme} size={56} className="glyph-season" />;
  const h = hash32(def.id);
  const hue = (GROUP_HUE[def.group] + (h % 40) - 20 + 360) % 360;
  const cells = [0, 1, 2, 3, 4, 5, 6, 7, 8].filter((i) => (h >> i) & 1);
  const cx = 8 + ((h >> 10) % 3) * 16;
  const cy = 8 + ((h >> 12) % 3) * 16;
  return (
    <svg className="collection-glyph" width="56" height="56" viewBox="0 0 56 56" aria-hidden="true" focusable="false">
      <rect x="1" y="1" width="54" height="54" fill="none" stroke={`hsla(${hue}, 30%, 55%, 0.5)`} strokeWidth="1.5" />
      {cells.map((i) => (
        <rect key={i} x={4 + (i % 3) * 16} y={4 + Math.floor(i / 3) * 16} width="15" height="15" fill={`hsla(${hue}, ${30 + (i % 3) * 10}%, ${32 + (i % 4) * 8}%, 0.8)`} />
      ))}
      <circle cx={cx + 4} cy={cy + 4} r="7" fill={`hsl(${(hue + 160) % 360}, 45%, 62%)`} />
      <rect x="4" y={50 - ((h >> 14) % 3) * 4} width="48" height="2" fill={`hsl(${hue}, 40%, 70%)`} />
    </svg>
  );
}

/**
 * A faint ambient layer for the season (embers rise for Halloween, crystals fall at Christmas, petals for Valentine's
 * …): 12 motes, CSS keyframes on transform/opacity only (compositor-only), positions from a fixed seed so nothing
 * re-lays out. Off with prefers-reduced-motion, glass-lite (TVs) and the Settings toggle.
 */
export function SeasonalBackdrop({ theme }: { theme: SeasonTheme }) {
  const motes = useMemo(
    () =>
      Array.from({ length: 12 }, (_, i) => {
        const h = hash32(`${theme}:${i}`);
        return { left: `${(h % 1000) / 10}%`, delay: `${-((h >> 10) % 30)}s`, dur: `${22 + ((h >> 16) % 18)}s`, size: 3 + ((h >> 20) % 4) };
      }),
    [theme],
  );
  return (
    <div className={`seasonal-backdrop season-${theme}`} aria-hidden="true" data-testid="seasonal-backdrop">
      {motes.map((m, i) => (
        <span key={i} className="mote" style={{ left: m.left, animationDelay: m.delay, animationDuration: m.dur, width: m.size, height: m.size }} />
      ))}
    </div>
  );
}
