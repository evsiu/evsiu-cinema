// The live dock (Round 3 "Live dock, final form"): a capsule in the top bar on every sports page showing what is live, recorded and coming up,
// from the same guide + DVR data the Timeline row reads (same cache keys: no extra requests). It is a shortcut: select a count and a small
// panel lists the next few items of that kind; it never replaces the Timeline row. Phone: collapses to the live count only.
// Scores never appear here (titles and channels only), so hide-scores needs no special case.
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useApp, useData } from '../app/context';
import { Focusable, FocusSection, setFocus, useBackHandler } from '../nav/spatial';
import { buildTimeline, type TlItem } from '../../../shared/sports-timeline';
import type { LiveChannel, RecordingsData } from '../../../shared/types';
import { Icon } from './Icon';
import '../styles/sports-b3.css';

type Seg = 'live' | 'rec' | 'soon';
const LABEL: Record<Seg, string> = { live: 'Live', rec: 'Recorded', soon: 'Coming up' };
const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const dayOf = (iso: string) => {
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString() ? 'Today' : d.toLocaleDateString('en-US', { weekday: 'short' });
};

/** Mount once at the top of each sports page: the capsule is portalled into the top bar's right-hand group (left of Settings). */
export default function LiveDock() {
  const [host, setHost] = useState<Element | null>(null);
  useEffect(() => setHost(document.querySelector('.tabbar-wrap .top-right')), []);
  return host ? createPortal(<Dock />, host) : null;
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
  const n = (s: Seg) => (loaded ? String(items[s].length) : '-');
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

function Dock() {
  const nav = useNavigate();
  const { items, loaded } = useDockItems();
  const [open, setOpen] = useState<Seg | null>(null);
  // the TV remote's Back (and Escape) closes the open list first and puts focus back on its segment; the page behind is left alone
  useBackHandler(() => {
    if (!open) return false;
    const was = open;
    setOpen(null);
    setFocus(`DOCK-${was}`);
    return true;
  }, !!open);
  const count = (s: Seg) => (loaded ? String(items[s].length) : '-');
  const toWatch = () => {
    try { sessionStorage.setItem('evsiu.sports.view', 'watch'); } catch { /* private mode */ }
    setOpen(null);
    nav('/sports');
  };
  const go = (it: TlItem) => {
    setOpen(null);
    if (it.kind === 'rec') nav(`/play/${encodeURIComponent(it.playId)}?restart=1`);
    else if (it.kind === 'live') nav(`/play/${encodeURIComponent(it.playId)}?channel=1`);
    else toWatch();
  };
  const seg = (s: Seg) => (
    <Focusable key={s} focusKey={`DOCK-${s}`} className={`b3-dk b3-dk-${s}${open === s ? ' on' : ''}`} selected={open === s} onEnter={() => setOpen(open === s ? null : s)} testId={`dock-${s}`} label={`${LABEL[s]}, ${count(s)}. ${open === s ? 'Close list' : 'Show list'}`}>
      {s === 'live' ? <i className="b3-dk-dot live" /> : s === 'rec' ? <i className="b3-dk-dot rec" /> : <Icon name="clock" size={16} />}
      <span className="b3-dk-word">{LABEL[s]}</span>
      <b>{count(s)}</b>
    </Focusable>
  );
  return (
    <div className="b3-dock" data-testid="live-dock" data-open={open ?? ''}>
      <FocusSection focusKey="DOCK" className="b3-dock-cap" row>
        {(['live', 'rec', 'soon'] as const).map(seg)}
      </FocusSection>
      {open && (
        <FocusSection focusKey="DOCK-panel" className="b3-dock-panel" testId="dock-panel">
          <div className="b3-dp-tabs" role="tablist">
            {(['live', 'rec', 'soon'] as const).map((s) => (
              <Focusable key={s} focusKey={`DOCK-tab-${s}`} className={`b3-dp-tab${open === s ? ' on' : ''}`} selected={open === s} onEnter={() => setOpen(s)} testId={`dock-tab-${s}`}>
                {LABEL[s]} <em>{count(s)}</em>
              </Focusable>
            ))}
          </div>
          {items[open].slice(0, 4).map((it, i) => (
            <Focusable key={it.key} as="div" focusKey={`DOCK-i${i}`} className="b3-dp-item" onEnter={() => go(it)} testId={`dock-item-${i}`} label={`${it.title}, ${it.channelName}`}>
              <span className="b3-dp-t"><b>{it.title}</b><small>{it.kind === 'soon' ? `${dayOf(it.start)} ${clock(it.start)} · ${it.channelName}` : it.kind === 'rec' ? it.channelName : it.sub}</small></span>
            </Focusable>
          ))}
          {items[open].length === 0 && <p className="b3-dp-none">{open === 'live' ? 'Nothing live right now.' : open === 'rec' ? 'No sports recordings yet.' : 'Nothing scheduled in the next 36 hours.'}</p>}
          <div className="b3-dp-foot">
            <Focusable className="btn btn-primary" onEnter={toWatch} testId="dock-open-watch">Open Watch</Focusable>
            {items[open].length > 4 && <span className="b3-dp-more">+ {items[open].length - 4} more</span>}
          </div>
        </FocusSection>
      )}
    </div>
  );
}
