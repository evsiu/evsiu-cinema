// R5 live freshness (sports audit, Dec 2026): while something on the page is live, ask again every LIVE_REFRESH_MS, but only while the page is
// on screen (a hidden tab or a TV app in the background costs ESPN nothing). Coming back to the page refreshes at once.
import { useEffect } from 'react';
import { LIVE_REFRESH_MS } from '../../../shared/sports';

export function useLiveRefresh(active: boolean, reload: () => unknown, ms = LIVE_REFRESH_MS): void {
  useEffect(() => {
    if (!active) return undefined;
    const tick = () => { if (!document.hidden) void reload(); };
    const t = setInterval(tick, ms);
    const vis = () => { if (!document.hidden) void reload(); };
    document.addEventListener('visibilitychange', vis);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', vis); };
  }, [active, reload, ms]);
}
