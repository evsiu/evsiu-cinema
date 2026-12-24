// The sports time rail (used on every sports page): LIVE is the default view, scroll right for what airs next, scroll left
// for what you recorded. Live tiles play a muted picture while they are on screen (the same decoder budget as the Live
// strip); upcoming tiles carry a Record button; recordings resume where you stopped. Data is whatever the page already
// loaded (guide + DVR): nothing is fetched here beyond the preview streams.
import { SlideRow } from './SlideRow';
import { ChannelLogo, logoMetaOf } from './ChannelLogo';
import { startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useApp, useData } from '../app/context';
import { proc } from '../art/procedural';
import { Focusable, FocusSection } from '../nav/spatial';
import { onlySport, timelineSummary, buildTimelineCached, timelineNow, timelineScopeKey, liveSportCount, type TlItem, type TlScope } from '../../../shared/sports-timeline';
import type { SportGroup } from '../../../shared/sports';
import type { LiveChannel, RecordingsData } from '../../../shared/types';
import { Art } from './ui';
import { Icon } from './Icon';
import { PreviewVideo, useLivePreviews, usePreviewBudget } from './livePreviews';
import { usePreviewFailures } from './previewBudget';
import '../styles/sports-timeline.css';
import '../styles/sports-b3.css';
import { hasRemembered, visitRestores } from '../nav/restore';
import { isTvLayout } from '../app/layout';
import { fmtDate } from '../../../shared/date-format';

type Seg = 'past' | 'live' | 'future';
/** the tiles from "now" on that the first draw makes (more than fit on any screen) */
const RAIL_FIRST = 12;

const clock = (iso: string) => fmtDate(iso, { hour: 'numeric', minute: '2-digit' });
const day = (iso: string) => {
  const d = new Date(iso);
  const t = new Date();
  const k = (x: Date) => `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`;
  if (k(d) === k(t)) return 'Today';
  const n = new Date(t.getTime() + 86_400_000);
  return k(d) === k(n) ? 'Tomorrow' : fmtDate(d, { weekday: 'short' });
};
const until = (iso: string, now: number) => {
  const m = Math.round((Date.parse(iso) - now) / 60_000);
  if (m < 1) return 'starting';
  if (m < 60) return `in ${m} min`;
  const h = Math.floor(m / 60);
  return h < 24 ? `in ${h} h${m % 60 ? ` ${m % 60} min` : ''}` : `in ${Math.floor(h / 24)} d`;
};
/**
 * The second line of an upcoming tile: the countdown within a day ("in 1 h 58 min"), the day beyond it ("Wed"). One of the two, never both:
 * "Tomorrow · in 1 h 58 min" wrapped to a second line on a 720p TV and ran into the Record pill (14 Dec 2026, r47 gate).
 */
const soonLine = (iso: string, now: number): string => (Date.parse(iso) - now < 86_400_000 ? until(iso, now) : day(iso));
const ago = (iso: string, now: number) => {
  if (!Number.isFinite(Date.parse(iso))) return 'Recorded';
  const m = Math.round((now - Date.parse(iso)) / 60_000);
  if (m < 60) return `${Math.max(1, m)} min ago`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} h ago` : `${Math.floor(h / 24)} d ago`;
};

export interface SportsTimelineProps {
  channels: LiveChannel[] | undefined;
  rec: RecordingsData | undefined;
  scope?: TlScope;
  /** games the scoreboard says are in progress right now (a game can be live with no channel of ours carrying it) */
  liveGames?: number;
  /** header text, default "Live now" */
  title?: string;
  /** show the sport chips (the hub, where every sport is mixed) */
  chips?: boolean;
  /** render nothing when there is nothing in scope (a game / team page) instead of the empty note */
  hideWhenEmpty?: boolean;
  /** called after a recording is scheduled (the page reloads its DVR data) */
  reload?: () => void;
  /** a stable prefix so several rails on one page keep distinct focus keys */
  idPrefix?: string;
  /** play muted pictures on the live tiles (default). Off where another player on the page already uses the decoder budget */
  previews?: boolean;
}

export function SportsTimeline({ channels, rec, scope, liveGames = 0, title = 'Live now', chips = false, hideWhenEmpty = false, reload, idPrefix = 'TL', previews = true }: SportsTimelineProps) {
  const { source, toast } = useApp();
  const nav = useNavigate();
  const tv = isTvLayout();
  const budget = usePreviewBudget();
  const [sport, setSport] = useState<SportGroup | 'all'>('all');
  const [now, setNow] = useState(timelineNow);
  useEffect(() => {
    const t = setInterval(() => setNow(timelineNow()), 30_000);
    return () => clearInterval(t);
  }, []);
  const scopeKey = timelineScopeKey(scope);
  const base = useMemo(() => buildTimelineCached(channels, rec, scope, scopeKey, now), [channels, rec, scopeKey, now]); // eslint-disable-line react-hooks/exhaustive-deps
  const tl = useMemo(() => onlySport(base, sport), [base, sport]);
  const total = tl.past.length + tl.live.length + tl.future.length;
  // the rail opens at "now" with a handful of tiles in view, and a full day has some 180: the first draw makes what can be seen (and a few more), the
  // rest follows once the page is on screen. Building all of them held the switch to Watch for 0.15 to 0.35 s on a TV (24 Dec 2026)
  const [full, setFull] = useState(visitRestores);
  useEffect(() => {
    if (full || !total) return;
    const t = setTimeout(() => startTransition(() => setFull(true)), 300);
    return () => clearTimeout(t);
  }, [full, total > 0]); // eslint-disable-line react-hooks/exhaustive-deps

  const section = useRef<HTMLElement>(null);
  const getRail = useCallback(() => section.current?.querySelector<HTMLDivElement>('.tl-rail') ?? null, []);
  const liveAnchor = useRef<HTMLDivElement>(null);
  const futureAnchor = useRef<HTMLDivElement>(null);
  const [seg, setSeg] = useState<Seg>('live');
  const [onScreen, setOnScreen] = useState(false);
  const [inView, setInView] = useState<string[]>([]);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [dwellId, setDwellId] = useState<string | null>(null);

  // ---- default view = live: park the rail so the NOW marker sits at the left edge (once per scope / sport) ----
  const anchored = useRef('');
  // the marker rests at the rail's own gutter (96px on the TV), never inside the safe zone
  const padL = (r: HTMLElement) => parseFloat(getComputedStyle(r).paddingLeft) || 8;
  const goLive = useCallback((smooth: boolean) => {
    const r = getRail();
    const a = liveAnchor.current;
    if (!r || !a) return;
    r.scrollTo({ left: Math.max(0, a.offsetLeft - padL(r)), behavior: smooth && !tv ? 'smooth' : 'auto' });
  }, [tv, getRail]);
  const goFuture = () => {
    // pressed before the rest of the rail was drawn: the short rail ends before "Coming up" can come to the front
    if (!full) flushSync(() => setFull(true));
    if (futureAnchor.current) getRail()?.scrollTo({ left: Math.max(0, futureAnchor.current.offsetLeft - padL(getRail()!)), behavior: tv ? 'auto' : 'smooth' });
  };
  const goPast = () => getRail()?.scrollTo({ left: 0, behavior: tv ? 'auto' : 'smooth' });
  useLayoutEffect(() => {
    const k = `${scopeKey}|${sport}|${total > 0}`;
    if (anchored.current === k || total === 0) return;
    anchored.current = k;
    // Back puts the rail where it was left: it is not parked on "now" again
    if (hasRemembered(getRail())) return;
    goLive(false);
    setSeg('live');
  });

  // which third is showing: the one under the rail's centre
  const onScroll = useCallback(() => {
    const r = getRail();
    const a = liveAnchor.current;
    const f = futureAnchor.current;
    if (!r || !a || !f) return;
    const mid = r.scrollLeft + r.clientWidth / 2;
    setSeg(mid < a.offsetLeft ? 'past' : mid >= f.offsetLeft ? 'future' : 'live');
  }, [getRail]);
  useEffect(() => {
    const r = getRail();
    if (!r) return;
    r.addEventListener('scroll', onScroll, { passive: true });
    return () => r.removeEventListener('scroll', onScroll);
  }, [getRail, onScroll, total > 0]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- previews: only live tiles that are inside the rail's window AND on screen, within the decoder budget ----
  useEffect(() => {
    const el = section.current;
    if (!el || typeof IntersectionObserver === 'undefined') return setOnScreen(true);
    const io = new IntersectionObserver(([e]) => setOnScreen(!!e?.isIntersecting && !document.hidden), { threshold: 0.2 });
    io.observe(el);
    return () => io.disconnect();
  }, [total > 0]);
  useEffect(() => {
    const r = getRail();
    if (!r || typeof IntersectionObserver === 'undefined') return setInView(tl.live.map((i) => i.channelId));
    const seen = new Set<string>();
    const io = new IntersectionObserver(
      (es) => {
        for (const e of es) {
          const id = (e.target as HTMLElement).dataset.cid;
          if (!id) continue;
          if (e.isIntersecting) seen.add(id);
          else seen.delete(id);
        }
        setInView([...seen]);
      },
      { root: r, threshold: 0.6 },
    );
    r.querySelectorAll<HTMLElement>('[data-live-tile]').forEach((n) => io.observe(n));
    return () => io.disconnect();
  }, [full, tl.live.map((i) => i.channelId).join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!tv) return;
    const t = setTimeout(() => setDwellId(focusId), focusId ? 450 : 0);
    return () => clearTimeout(t);
  }, [focusId, tv]);
  const order = tl.live.map((i) => i.channelId);
  // a tile the pointer / finger is on plays first (the rest by rail order), then the page-wide budget decides (previewBudget.ts)
  const visibleLive = order.filter((id) => inView.includes(id));
  const lead = !tv && focusId && visibleLive.includes(focusId) ? [focusId] : [];
  const failures = usePreviewFailures();
  const wanted = previews ? (tv ? order.filter((id) => id === dwellId && inView.includes(id)) : [...lead, ...visibleLive.filter((id) => id !== lead[0]), ]).slice(0, Math.max(1, budget)) : [];
  const { sessions, bump, fail, policy } = useLivePreviews(`tl:${idPrefix}`, wanted, onScreen, failures);

  const record = (it: TlItem) => {
    if (!it.programId) return;
    if (it.status === 'scheduled' || it.status === 'conflict') return cancel(it);
    void source
      .record(it.programId)
      .then(() => (toast(`Recording “${it.title}”`), reload?.()))
      .catch((e: Error) => toast(`Couldn’t schedule that — ${e.message || 'try again'}`, 'err'));
  };
  // stop an in-progress recording or cancel a scheduled one (the same call: the timer behind it)
  const cancel = (it: TlItem) => {
    if (!it.timerId) return toast('Open the Recordings page to change this one', 'info');
    void source
      .cancelRecording(it.timerId)
      .then(() => (toast(it.status === 'recording' ? `Stopped recording “${it.title}”` : `Cancelled “${it.title}”`), reload?.()))
      .catch((e: Error) => toast(`Couldn’t do that — ${e.message || 'try again'}`, 'err'));
  };
  const open = (it: TlItem) => {
    if (it.kind === 'rec') nav(`/play/${encodeURIComponent(it.playId)}?restart=1`);
    else if (it.kind === 'live') nav(`/play/${encodeURIComponent(it.playId)}?channel=1`);
    else record(it);
  };

  if (channels === undefined && rec === undefined) return null;
  if (total === 0 && hideWhenEmpty) return null;
  const k = (s: string) => `${idPrefix}-${s}`;
  let n = 0;
  const tile = (it: TlItem) => {
    const i = n++;
    const c = it.channel ?? channels?.find((x) => x.id === it.channelId);
    const logo = c ? (c.logo ?? proc(c.logoSeed, c.name, 'logo')) : proc(it.channelId, it.channelName, 'logo');
    return (
      <Focusable
        key={it.key}
        as="div"
        focusKey={k(`T${i}`)}
        className={`tl-tile k-${it.kind}${it.status ? ` s-${it.status}` : ''}`}
        onEnter={() => open(it)}
        onFocused={() => (bump(), setFocusId(it.channelId))}
        onPointerMove={it.kind === 'live' && !tv ? () => (bump(), focusId !== it.channelId && setFocusId(it.channelId)) : undefined}
        label={`${it.title}, ${it.kind === 'live' ? 'live now' : it.kind === 'rec' ? 'recording' : `${day(it.start)} ${clock(it.start)}`}, ${it.channelName}`}
        testId={`tl-${it.kind}-${it.key.split(':').slice(1).join('-')}`}
        extraProps={it.kind === 'live' ? { 'data-live-tile': '', 'data-cid': it.channelId } : undefined}
      >
        <div className="tl-pic">
          {/* the channel's own mark, whole, is always underneath: a recording whose frame is missing, slow or broken never shows a blank tile */}
          <ChannelLogo image={logo} seed={it.channelId} meta={c ? logoMetaOf(c) : undefined} className="tl-logo" />
          {it.kind === 'rec' && it.image && <Art image={it.image} w={320} fb="none" className="tl-shot" />}
          {it.kind === 'rec' && it.still && <Art image={it.still} w={320} fb="none" className="tl-shot" />}
          {it.kind === 'live' && sessions[it.channelId] && <PreviewVideo key={sessions[it.channelId]!.playSessionId} session={sessions[it.channelId]!} onFail={() => fail(it.channelId)} />}
          {it.kind === 'live' && <span className="tl-badge live"><i />LIVE</span>}
          {it.kind === 'rec' && <span className={`tl-badge ${it.status === 'recording' ? 'rec' : 'done'}`}>{it.status === 'recording' ? 'REC' : 'RECORDED'}</span>}
          {it.kind === 'soon' && <span className="tl-when"><b>{clock(it.start)}</b><small>{soonLine(it.start, now)}</small></span>}
          {it.kind === 'soon' && (
            <span className={`tl-act${it.status ? ' on' : ''}`}>
              <i className="rec-dot" /> {it.status === 'conflict' ? 'Conflict · cancel' : it.status === 'scheduled' ? 'Scheduled · cancel' : 'Record'}
            </span>
          )}
          {it.kind === 'rec' && it.status === 'recording' && it.timerId && (
            <button type="button" tabIndex={-1} className="tl-stop" data-testid={`tl-stop-${it.key.split(':').slice(1).join('-')}`} onClick={(e) => { e.stopPropagation(); cancel(it); }}><i className="rec-dot" /> Stop recording</button>
          )}
          {it.kind === 'rec' && it.status !== 'recording' && <span className="tl-act"><Icon name="play" size={13} /> {it.progress && it.progress > 0.02 && it.progress < 0.97 ? 'Resume' : 'Play'}</span>}
          {it.kind === 'rec' && it.status === 'recording' && !it.timerId && <span className="tl-act"><Icon name="play" size={13} /> Watch</span>}
          {(it.progress ?? 0) > 0 && it.kind !== 'soon' && <span className="tl-bar"><i style={{ width: `${Math.min(100, (it.progress ?? 0) * 100)}%` }} /></span>}
        </div>
        <div className="tl-meta">
          <span className="tl-title">{it.title}</span>
          <span className="tl-sub">{it.kind === 'rec' ? [ago(it.start, now), it.channelName].filter(Boolean).join(' · ') : it.kind === 'live' ? it.sub : `${it.channelName}`}</span>
        </div>
      </Focusable>
    );
  };

  // the guide is still on its way (a first visit, right after a restart): no counts yet. "0 live · 0 coming up" and "Nothing is live"
  // showed for a moment before the real 69 / 40 (13 Dec live check)
  const loading = channels === undefined;
  const jump = (s: Seg, label: string, count: number, go: () => void) => (
    <Focusable key={s} focusKey={k(`J-${s}`)} className={`tl-jump${seg === s ? ' on' : ''}`} selected={seg === s} onEnter={go} testId={`tl-jump-${s}`} label={loading ? label : `${label}, ${count}`}>
      {s === 'past' && <span aria-hidden="true">‹</span>} {label} {!loading && <em>{count}</em>} {s === 'future' && <span aria-hidden="true">›</span>}
    </Focusable>
  );

  return (
    <section className="tl" ref={section} data-testid="sports-timeline" data-preview={policy.mode === 'stream' ? 'stream' : `still:${policy.reason}`} data-engine={policy.engine} data-device={policy.device} data-seg={seg} aria-label={`${title}: live now, coming up and recorded`}>
      <div className="tl-head">
        <h2 className="tl-h">{tl.live.length > 0 && <i className="tl-dot" />}{title}{scope?.label ? <span className="muted"> · {scope.label}</span> : null}</h2>
        <span className="tl-sum" data-testid="tl-summary">{loading ? '' : timelineSummary(tl)}</span>
        <FocusSection focusKey={k('JUMP')} className="tl-jumps" row>
          {jump('past', 'Recorded', tl.past.length, goPast)}
          {jump('live', 'Live', liveSportCount(tl), () => goLive(true))}
          {jump('future', 'Coming up', tl.future.length, goFuture)}
        </FocusSection>
        {chips && base.sports.length > 1 && (
          <FocusSection focusKey={k('CHIPS')} className="tl-chips" row testId="tl-chips">
          {(['all', ...base.sports] as const).map((s) => (
            <Focusable key={s} focusKey={k(`C-${s}`)} className={`chip sm${sport === s ? ' on' : ''}`} selected={sport === s} onEnter={() => setSport(s)} testId={`tl-chip-${s}`}>
              {s === 'all' ? 'All sports' : s}
            </Focusable>
          ))}
        </FocusSection>
      )}
      </div>
      {loading ? (
        <div className="sx-skel-grid" aria-hidden="true" data-testid="tl-loading">
          {Array.from({ length: 4 }, (_, i) => <span key={i} className="sk sk-card" />)}
        </div>
      ) : total === 0 ? (
        <p className="empty tl-empty" data-testid="tl-empty">
          {liveGames > 0
            ? `${liveGames} ${scope?.label ?? 'sports'} game${liveGames === 1 ? ' is' : 's are'} in progress on the scoreboard, but none of your channels is carrying a live feed of ${liveGames === 1 ? 'it' : 'them'}. Add the broadcaster under Live TV, or schedule a recording from the guide.`
            : `Nothing${scope?.label ? ` ${scope.label}` : ' sports'} is live, coming up in the next 36 hours or recorded. Add channels under Live TV, or schedule a recording from the guide.`}
        </p>
      ) : (
        <SlideRow className="tl-frame">
          <FocusSection focusKey={k('RAIL')} className="row-track tl-rail" row testId="tl-rail">
            {tl.past.length > 0 && <div className="tl-mark past" aria-hidden="true"><span>Recorded</span></div>}
            {tl.past.map(tile)}
            <div className="tl-mark now" ref={liveAnchor} aria-hidden="true"><span>Live</span></div>
            {tl.live.length === 0 && (
              <div className="tl-quiet" data-testid="tl-quiet">
                <b>Nothing live right now</b>
                <small>{tl.future.length ? `Next up ${day(tl.future[0]!.start).toLowerCase()} at ${clock(tl.future[0]!.start)} →` : 'Check back soon'}</small>
              </div>
            )}
            {(full ? tl.live : tl.live.slice(0, RAIL_FIRST)).map(tile)}
            <div className="tl-mark soon" ref={futureAnchor} aria-hidden="true"><span>Coming up</span></div>
            {(full ? tl.future : tl.future.slice(0, Math.max(0, RAIL_FIRST - tl.live.length))).map(tile)}
            {tl.future.length === 0 && <div className="tl-quiet end"><small>Nothing else scheduled in the next 36 hours</small></div>}
          </FocusSection>
          {seg !== 'live' && (
            <button type="button" tabIndex={-1} className="tl-snap" onClick={() => goLive(true)} data-testid="tl-snap">
              {seg === 'past' ? 'Live ›' : '‹ Live'}
            </button>
          )}
        </SlideRow>
      )}
    </section>
  );
}

/** the rail with its own guide + DVR (36 h ahead), for pages that don't already load them: game, team, player, F1 */
export function LiveRail(props: Omit<SportsTimelineProps, 'channels' | 'rec' | 'reload'>) {
  const { source, version } = useApp();
  const guide = useData(() => source.getLiveGuide({ hours: 36, sports: true }).catch(() => [] as LiveChannel[]), [version], 'live:guide:sports');
  const rec = useData(() => source.getRecordings().catch(() => ({ recordings: [], scheduled: [], series: [] }) as RecordingsData), [version], 'live:recordings');
  return <SportsTimeline {...props} channels={guide.data} rec={rec.data} reload={() => { guide.reload(); rec.reload(); }} />;
}
