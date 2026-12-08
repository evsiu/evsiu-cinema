// Seasonal decorations: one round-stroke icon per season (the app's own icon family), per-season accent colours, collection
// tiles (an icon on a tinted rounded square), and a very faint ambient backdrop (a dozen CSS-animated motes: transform/opacity
// only, off with reduced motion and glass-lite). Styles: web/src/styles/seasonal.css.
import { Icon } from './Icon';
import { useEffect, useMemo, useState } from 'react';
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

/**
 * The in-season collections that really have titles for this profile (asked of the server once per profile / day). undefined until it answers, or
 * when the source can't tell (the demo): callers then treat every in-season collection as filled.
 */
export function useSeasonalFilled(): ReadonlySet<string> | undefined {
  const { source, profile } = useApp();
  const { override } = useCollectionsDate();
  const [ids, setIds] = useState<ReadonlySet<string> | undefined>();
  useEffect(() => {
    let live = true;
    setIds(undefined);
    if (!source.getSeasonalFilled) return;
    source
      .getSeasonalFilled({ date: override })
      .then((r) => live && Array.isArray(r) && setIds(new Set(r)))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [source, profile?.id, override]);
  return ids;
}

/** the filled list plus whether it is still being waited for (4 s at most): a shelf or a lane list that places its seasonal items
 * before the answer shows some, then takes them away (the Home season tiles slid ~330 px a half second in) */
export function useSeasonalFilledWait(): { filled: ReadonlySet<string> | undefined; waiting: boolean } {
  const { source } = useApp();
  const filled = useSeasonalFilled();
  const [late, setLate] = useState(false);
  const waiting = !!source.getSeasonalFilled && filled === undefined && !late;
  useEffect(() => {
    if (!waiting) return;
    const t = setTimeout(() => setLate(true), 4000);
    return () => clearTimeout(t);
  }, [waiting]);
  return { filled, waiting };
}

/** Settings → Seasonal decorations (default On) */
export function useSeasonalOn(): boolean {
  const { settings } = useApp();
  return settings.seasonalDecor !== false;
}

const THEME_ICON: Record<SeasonTheme, string> = { halloween: 'moon', harvest: 'leaf', christmas: 'snowflake', newyear: 'sparkle', valentine: 'heart', heritage: 'flag', awards: 'trophy', spring: 'flower', pride: 'rainbow', summer: 'sun', school: 'cap', patriotic: 'flag', lunar: 'sparkle', lights: 'sparkle', diya: 'sparkle', seder: 'people', crescent: 'moon', sports: 'sports', winter: 'snowflake', family: 'people', earth: 'leaf', autumn: 'leaf', blossom: 'flower', ocean: 'sun', blackfriday: 'people' };

/** a season's mark: one round-stroke icon in the season's colour (the same family as every other icon in the app) */
export function SeasonOrnament({ theme, size = 30, className = '' }: { theme: SeasonTheme; size?: number; className?: string }) {
  return <Icon name={THEME_ICON[theme]} size={size} className={`season-ornament ${className}`} />;
}

const GROUP_HUE: Record<CollectionGroup, number> = { seasonal: 32, genres: 190, moods: 14, occasions: 60, acclaim: 45, eras: 25, franchises: 210, studios: 150 };
const GROUP_ICON: Record<CollectionGroup, string> = { seasonal: 'moon', genres: 'movies', moods: 'sparkle', occasions: 'bell', acclaim: 'trophy', eras: 'clock', franchises: 'grid', studios: 'shows' };

/** A collection's tile art: its group's round icon on a rounded square tinted from the collection id (a season uses its own mark). */
const KEYWORD_ICON: [RegExp, string][] = [
  [/anime|isekai|mind|sci|space|fantasy|magic/, 'sparkle'],
  [/comed|stand|rom-?com|laugh|funny|slash/, 'mic'],
  [/romanc|love|heart|date/, 'heart'],
  [/doc|true|crime|based|invest/, 'eye'],
  [/war|spy|spies|heist|caper|thrill|noir|mystery|espionage/, 'lock'],
  [/horror|haunt|scary|ghost|bump/, 'moon'],
  [/kid|family|famil|animated|toon/, 'people'],
  [/sport|football|racing|boxing/, 'sports'],
  [/music|musical|concert|sing/, 'audio'],
  [/western|desert|road/, 'sun'],
  [/action|martial|disaster|survival|adventure/, 'speed'],
  [/acclaim|award|oscar|prestige|classic|binge|best/, 'trophy'],
];
const iconFor = (def: CollectionDef): string => KEYWORD_ICON.find(([re]) => re.test(`${def.id} ${def.title}`.toLowerCase()))?.[1] ?? GROUP_ICON[def.group];

export function CollectionGlyph({ def }: { def: CollectionDef }) {
  const h = hash32(def.id);
  const hue = (GROUP_HUE[def.group] + (h % 50) - 25 + 360) % 360;
  return (
    <span className="collection-glyph" style={{ '--ch': hue } as React.CSSProperties} aria-hidden="true">
      {def.theme ? <SeasonOrnament theme={def.theme} size={28} className="glyph-season" /> : <Icon name={iconFor(def)} size={28} />}
    </span>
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
