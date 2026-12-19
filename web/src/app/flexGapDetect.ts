/** Tiny flex-gap check kept in the first-load bundle; the fallback itself (./flexGap) loads only where it is needed. */
export function hasFlexGap(): boolean {
  const d = document.createElement('div');
  d.style.cssText = 'display:flex;flex-direction:column;row-gap:1px;position:absolute;visibility:hidden;pointer-events:none';
  d.appendChild(document.createElement('div'));
  d.appendChild(document.createElement('div'));
  document.documentElement.appendChild(d);
  const ok = d.scrollHeight === 1;
  d.remove();
  return ok;
}

/** Chromium < 84 (Zidoo WebView 83) or ?flexgap=sim: load and start the margin fallback. */
export function maybeStartFlexGapFallback(): void {
  if (typeof document === 'undefined') return;
  if (!/[?&]flexgap=sim\b/.test(location.search) && hasFlexGap()) return;
  import('./flexGap').then((m) => m.startFlexGapFallback()).catch(() => undefined);
}
