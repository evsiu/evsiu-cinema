// Layout mode: "tv" (10-foot: left glass sidebar only, no top bar), "web" (top bar + collapsible sidebar on wide
// screens), phones get the bottom glass tab bar from CSS. TVs are detected by UA; `?layout=tv|web` overrides (and is
// remembered) so the TV layout can be previewed in a desktop browser. `?glass=full|lite` overrides the glass mode for
// this visit (screenshots, benchmarks).
import { load, save } from '../data/store';

export type LayoutMode = 'tv' | 'web';

const TV_UA = /Tizen|Web0S|SMART-TV|SmartTV|AFT|BRAVIA/i;

/** the 10-foot layout is on (applyLayout set the class) */
export const isTvLayout = (): boolean => typeof document !== 'undefined' && document.documentElement.classList.contains('layout-tv');
/** phone-width viewport (the CSS phone breakpoint) */
export const isPhone = (): boolean => typeof matchMedia !== 'undefined' && matchMedia('(max-width: 760px)').matches;

function param(name: string): string | null {
  try {
    return new URLSearchParams(globalThis.location?.search ?? '').get(name);
  } catch {
    return null;
  }
}

function layoutMode(): LayoutMode {
  const q = param('layout');
  if (q === 'tv' || q === 'web') {
    save('layout', q);
    return q;
  }
  const saved = load<LayoutMode | null>('layout', null);
  if (saved === 'tv' || saved === 'web') return saved;
  return typeof navigator !== 'undefined' && TV_UA.test(navigator.userAgent) ? 'tv' : 'web';
}

export function glassOverride(): 'full' | 'lite' | null {
  const q = param('glass');
  return q === 'full' || q === 'lite' ? q : null;
}

export function applyLayout(): LayoutMode {
  const m = layoutMode();
  const html = document.documentElement;
  html.classList.toggle('layout-tv', m === 'tv');
  html.classList.toggle('layout-web', m === 'web');
  // the 10-foot layout is driven by a remote: show focus from the start
  if (m === 'tv') html.classList.add('kbd');
  return m;
}
