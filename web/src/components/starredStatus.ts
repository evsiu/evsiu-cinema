// The starred channels' "off air" marks on an open Live page. The guide itself is refreshed every 10 minutes (megabytes); this asks the server
// once a minute for just the starred channels, so a tile never says LIVE (or off air) from an old guide (21 Dec 2026, Edison: "sometimes its not accurate").
import { useEffect, useMemo, useRef, useState } from 'react';
import type { LiveChannel } from '../../../shared/types';
import { useApp } from '../app/context';
import { starsDiffer, withStarStatus, type StarStatus } from './starredStrip';

const STATUS_EVERY_MS = 60_000;

export function useStarredStatus(channels: LiveChannel[] | undefined, reload: () => void): LiveChannel[] | undefined {
  const { source } = useApp();
  const [status, setStatus] = useState<{ of: LiveChannel[]; s: StarStatus }>();
  const now = useRef(channels);
  now.current = channels;
  const asked = useRef('');
  const ready = !!channels;
  useEffect(() => {
    if (!ready || !source.getLiveStatus) return;
    let on = true;
    let last = 0;
    const tick = () => {
      if (document.hidden || Date.now() - last < STATUS_EVERY_MS - 1_000) return;
      last = Date.now();
      source.getLiveStatus!().then((s) => {
        const g = now.current;
        if (!on || !g || !Array.isArray(s)) return;
        setStatus({ of: g, s });
        // once per difference: a guide that still differs after the reload is not asked for in a loop
        const key = s.map((x) => x.id).sort().join();
        if (starsDiffer(g, s) && asked.current !== key) { asked.current = key; reload(); }
      }).catch(() => undefined);
    };
    tick();
    const t = setInterval(tick, STATUS_EVERY_MS);
    document.addEventListener('visibilitychange', tick);
    return () => { on = false; clearInterval(t); document.removeEventListener('visibilitychange', tick); };
  }, [ready, source, reload]);
  // (a guide that arrived after the marks is newer than they are)
  return useMemo(() => (channels && status?.of === channels ? withStarStatus(channels, status.s) : channels), [channels, status]);
}
