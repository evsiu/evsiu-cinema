// The live dock (Round 3 "Live dock, final form"): a capsule in the top bar on every sports page showing what is live, recorded and coming up,
// from the same guide + DVR data the Timeline row reads (same cache keys: no extra requests). It is a shortcut: select a count and a small
// panel lists the next few items of that kind; it never replaces the Timeline row. Phone: collapses to the live count only.
// Scores never appear here (titles and channels only), so hide-scores needs no special case.
import { useEffect, useMemo, useState } from 'react';
import { useApp, useData } from '../app/context';
import { buildTimelineCached, liveSportCount, timelineNow, type TlItem } from '../../../shared/sports-timeline';
import type { LiveChannel, RecordingsData } from '../../../shared/types';
import { Icon } from './Icon';
import { useNavigate } from 'react-router-dom';
import { Focusable, FocusSection } from '../nav/spatial';
import '../styles/sports-b3.css';

type Seg = 'live' | 'rec' | 'soon';
const LABEL: Record<Seg, string> = { live: 'Live', rec: 'Recorded', soon: 'Coming up' };

/** Mount once at the top of each sports page: the capsule is portalled into the top bar's right-hand group (left of Settings). */
export default function LiveDock({ shortcut = true }: { shortcut?: boolean }) {
  // The capsule no longer sits in the top bar (it crowded it). Pages whose first row is their own Watch rail (the hub, a league, a team) pass
  // shortcut={false}; every other sports page (game, player, event, F1, cricket, Olympics) gets a small shortcut at the top right of the page
  // itself (sports audit, Dec 2026, Edison's R7: a live / recordings / upcoming shortcut near the top right on sports pages). It opens Sports → Watch.
  return shortcut ? <WatchShortcut /> : null;
}

function WatchShortcut() {
  const { items, loaded } = useDockItems();
  const nav = useNavigate();
  if (!loaded) return null;
  const live = liveSportCount(items);
  const go = () => {
    try {
      sessionStorage.setItem('evsiu.sports.view', 'watch');
    } catch {
      /* private mode */
    }
    nav('/sports');
  };
  const label = `Watch sports: ${live} live, ${items.rec.length} recorded, ${items.soon.length} coming up`;
  return (
    <div className="sx-short-row">
      <FocusSection focusKey="SX-short" className="sx-short-sec">
        <Focusable className="chip sm sx-short" focusKey="SX-short-go" onEnter={go} testId="sports-shortcut" label={label}>
          <span className="sx-short-i"><i className="b3-dk-dot live" /><b>{live}</b> live</span>
          <span className="sx-short-i sx-short-more"><i className="b3-dk-dot rec" /><b>{items.rec.length}</b> recorded</span>
          <span className="sx-short-i sx-short-more"><Icon name="clock" size={16} /><b>{items.soon.length}</b> coming up</span>
          <Icon name="chevronRight" size={16} />
        </Focusable>
      </FocusSection>
    </div>
  );
}

/** the dock's three lists, from the same guide + DVR reads as the Timeline row (shared cache keys: no extra requests) */
export function useDockItems(): { items: Record<Seg, TlItem[]>; loaded: boolean } {
  const { source, version } = useApp();
  const guide = useData(() => source.getLiveGuide({ hours: 36, sports: true }).catch(() => [] as LiveChannel[]), [version], 'live:guide:sports');
  const rec = useData(() => source.getRecordings().catch(() => ({ recordings: [], scheduled: [], series: [] }) as RecordingsData), [version], 'live:recordings');
  const [now, setNow] = useState(timelineNow);
  useEffect(() => {
    const t = setInterval(() => setNow(timelineNow()), 60_000);
    return () => clearInterval(t);
  }, []);
  // remembered per guide answer: the dock and Home's live band mount on every visit, and the build reads the whole guide
  const tl = useMemo(() => buildTimelineCached(working(guide.data), rec.data, undefined, 'dock', now), [guide.data, rec.data, now]);
  return { items: { live: tl.live, rec: tl.past, soon: tl.future }, loaded: guide.data !== undefined || rec.data !== undefined };
}

const workingOf = new WeakMap<LiveChannel[], LiveChannel[]>();
/** the guide without its dead channels, one array per guide answer (so the timeline cache sees the same channels each time) */
function working(g: LiveChannel[] | undefined): LiveChannel[] | undefined {
  if (!g) return g;
  let w = workingOf.get(g);
  if (!w) {
    w = g.filter((c) => !c.dead);
    workingOf.set(g, w);
  }
  return w;
}

/** Home's Live band: the dock's three counts as a line under the heading (same numbers as the capsule in the top bar) */
export function DockCounts({ lead }: { lead?: string } = {}) {
  const { items, loaded } = useDockItems();
  // live = channels airing sport now (shared isAiringSport), the same number as the Watch tab badge and the rail
  const n = (s: Seg) => (loaded ? String(s === 'live' ? liveSportCount(items) : items[s].length) : '-');
  return (
    <p className="b3-counts" data-testid="band-counts" aria-label={`${lead ? `${lead}: ` : ''}${n('live')} channels live, ${n('rec')} recorded, ${n('soon')} coming up`}>
      {lead && <span className="b3-ct b3-ct-lead">{lead}</span>}
      {(['live', 'rec', 'soon'] as const).map((s) => (
        <span key={s} className={`b3-ct b3-ct-${s}`} data-testid={`band-count-${s}`}>
          {s === 'live' ? <i className="b3-dk-dot live" /> : s === 'rec' ? <i className="b3-dk-dot rec" /> : <Icon name="clock" size={16} />}
          <b>{n(s)}</b> {s === 'live' ? (n(s) === '1' ? 'channel live' : 'channels live') : LABEL[s].toLowerCase()}
        </span>
      ))}
    </p>
  );
}
