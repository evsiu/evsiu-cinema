// The live dock (Round 3 "Live dock, final form"): a capsule in the top bar on every sports page showing what is live, recorded and coming up,
// from the same guide + DVR data the Timeline row reads (same cache keys: no extra requests). It is a shortcut: select a count and a small
// panel lists the next few items of that kind; it never replaces the Timeline row. Phone: collapses to the live count only.
// Scores never appear here (titles and channels only), so hide-scores needs no special case.
import { useEffect, useMemo, useState } from 'react';
import { useApp, useData } from '../app/context';
import { buildTimeline, liveSportCount, type TlItem } from '../../../shared/sports-timeline';
import type { LiveChannel, RecordingsData } from '../../../shared/types';
import { Icon } from './Icon';
import '../styles/sports-b3.css';

type Seg = 'live' | 'rec' | 'soon';
const LABEL: Record<Seg, string> = { live: 'Live', rec: 'Recorded', soon: 'Coming up' };

/** Mount once at the top of each sports page: the capsule is portalled into the top bar's right-hand group (left of Settings). */
export default function LiveDock() {
  // The capsule no longer sits in the top bar (it crowded it): the Watch / Live / Recorded / Coming up rows are the first thing on each sports page instead.
  return null;
}

/** the dock's three lists, from the same guide + DVR reads as the Timeline row (shared cache keys: no extra requests) */
export function useDockItems(): { items: Record<Seg, TlItem[]>; loaded: boolean } {
  const { source, version } = useApp();
  const guide = useData(() => source.getLiveGuide({ hours: 36, sports: true }).catch(() => [] as LiveChannel[]), [version], 'live:guide:sports');
  const rec = useData(() => source.getRecordings().catch(() => ({ recordings: [], scheduled: [], series: [] }) as RecordingsData), [version], 'live:recordings');
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  const tl = useMemo(() => buildTimeline(guide.data?.filter((c) => !c.dead), rec.data, undefined, { now }), [guide.data, rec.data, now]);
  return { items: { live: tl.live, rec: tl.past, soon: tl.future }, loaded: guide.data !== undefined || rec.data !== undefined };
}

/** Home's Live band: the dock's three counts as a line under the heading (same numbers as the capsule in the top bar) */
export function DockCounts() {
  const { items, loaded } = useDockItems();
  // live = channels airing sport now (shared isAiringSport), the same number as the Watch tab badge and the rail
  const n = (s: Seg) => (loaded ? String(s === 'live' ? liveSportCount(items) : items[s].length) : '-');
  return (
    <p className="b3-counts" data-testid="band-counts" aria-label={`${n('live')} live, ${n('rec')} recorded, ${n('soon')} coming up`}>
      {(['live', 'rec', 'soon'] as const).map((s) => (
        <span key={s} className={`b3-ct b3-ct-${s}`} data-testid={`band-count-${s}`}>
          {s === 'live' ? <i className="b3-dk-dot live" /> : s === 'rec' ? <i className="b3-dk-dot rec" /> : <Icon name="clock" size={16} />}
          <b>{n(s)}</b> {LABEL[s].toLowerCase()}
        </span>
      ))}
    </p>
  );
}
