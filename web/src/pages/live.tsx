// Live TV (code-split): the full guide grid (24 h, half-hour columns, a now line; virtualised in both directions so a
// TV only renders what is on screen), the channels list with now / next, recordings, favourites, and Multiview.
// Source-agnostic: whatever Jellyfin's Live TV has — antenna channels through an HDHomeRun, free streaming channels
// from an M3U playlist — with its XMLTV / Schedules Direct guide and DVR timers.
import { useHueMap } from '../fx/titleHue';
import '../styles/sports.css';
import { memo, startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { keepHop } from '../nav/tabs';
import { useRewriteAddress } from '../nav/rewrite';
import { createWarmScheduler, type WarmScheduler } from '../../../shared/live/warm';
import { guideWindow, moveFocus, programBox, programIndexAt, programsBetween, SLOT_MS, visibleRows, type GuideFocus } from '../../../shared/live/guide';
import { multiviewMax } from '../../../shared/quality/caps';
import { orderByNumber } from '../../../shared/live/channelOrder';
import type { LiveChannel, LiveProgram, RecordingsData } from '../../../shared/types';
import { useApp, useData, useVersion } from '../app/context';
import { mvPath, mvPicks } from '../app/multiview';
import { intents, removeIntent, setTeamRecording } from '../app/pendingRec';
import type { AutoRecStatus, AutoRecTeam } from '../../../shared/sports-autorec';
import { loadPage, peekPage } from '../data/pages';
import { proc } from '../art/procedural';
import { Icon } from '../components/Icon';
import { LivePreviewStrip } from '../components/LivePreviewStrip';
import { matchesAll, PageFind } from '../components/PageFind';
import { ChannelLogo, logoMetaOf } from '../components/ChannelLogo';
import { Art, EmptyState, ErrorNote, Modal, Spinner } from '../components/ui';
import { arrowPressFresh, Focusable, FocusSection, setFocus, useBackHandler, useInitialFocus } from '../nav/spatial';
import { useSubtiles } from '../components/useSubtiles';
import { VpnMark } from '../components/VpnMark';
import { useChannelFav } from '../components/useChannelFav';
import { useFocusFollowsItem } from '../nav/followFocus';
import { useStarredStatus } from '../components/starredStatus';
import '../styles/round5.css';
import '../styles/live-peek.css';
import '../styles/live-calm.css';
import { cameBack, forgetScroller, hasRemembered, rememberedUi, usePageState, useUiEcho } from '../nav/restore';
import { fadeSwap } from '../nav/pageFade';
import { isPhone, isTvLayout } from '../app/layout';
import { MetalPill } from '../fx/Libs';
import { fmtDate } from '../../../shared/date-format';

/** synopses fetched so far (the guide payload omits them); a programme's text never changes */
const overviews = new Map<string, string>();
/** the focused programme's synopsis: the guide ships without them (a third of its bytes), so ask once the focus rests */
function useOverview(p: LiveProgram | undefined, delay = 250): string | undefined {
  const { source } = useApp();
  const [, tick] = useState(0);
  const id = p?.id;
  const inline = p?.overview;
  useEffect(() => {
    if (!id || inline !== undefined || overviews.has(id)) return;
    const t = setTimeout(() => {
      void source.getProgramOverview(id).then((o) => { overviews.set(id, o); tick((n) => n + 1); }).catch(() => {});
    }, delay);
    return () => clearTimeout(t);
  }, [id, inline, source, delay]);
  return inline ?? (id ? overviews.get(id) : undefined);
}

/** tell the server which channel the focus has rested on (it resolves that stream ahead of the press); one scheduler per page, capped (shared/live/warm.ts) */
function useWarmScheduler(): WarmScheduler {
  const { source } = useApp();
  const ref = useRef<WarmScheduler>();
  if (!ref.current) ref.current = createWarmScheduler((name) => source.warmChannel?.(name));
  useEffect(() => () => ref.current?.dispose(), []);
  return ref.current;
}

const hhmm = (t: number | string) => fmtDate(t, { hour: 'numeric', minute: '2-digit' });

const TABS = [
  { id: 'guide', label: 'Guide' },
  { id: 'channels', label: 'Channels' },
  { id: 'recordings', label: 'Recordings' },
] as const;

/** an old /live/<tab> address: the Live page with that view picked (the address bar shows /live) */
export function LiveTabRedirect() {
  const { tab } = useParams();
  const loc = useLocation();
  const rewrite = useRewriteAddress();
  // (the address too: a second /live/… that arrives while the first is still on its way can carry the same key, and the page stayed blank)
  useEffect(() => rewrite('/live', { ...keepHop(loc.state), liveTab: tab }), [loc.key, loc.pathname]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

export function LivePage() {
  const { source, bump } = useApp();
  const version = useVersion();
  const nav = useNavigate();
  const loc = useLocation();
  // Guide / Channels / Recordings are views of the one Live page (one address, /live): page state, remembered on Back and on a return
  // to the Live tab, never a history entry. An old /live/<tab> link (a recording notification) lands here with the view in the state.
  const rewrite = useRewriteAddress();
  const asked = (loc.state as { liveTab?: string } | null)?.liveTab;
  const [tabRaw, setTab] = usePageState('tab', 'guide', true);
  useEffect(() => {
    if (!asked) return;
    setTab(asked);
    rewrite('/live', keepHop(loc.state)); // used once: a later Back to this entry restores what was picked since
  }, [asked]); // eslint-disable-line react-hooks/exhaustive-deps
  const want = asked ?? tabRaw;
  const tab = TABS.some((t) => t.id === want) ? want : 'guide';
  const [favOnly, setFavOnly] = usePageState('favOnly', false, true);
  const [group, setGroup] = usePageState('group', '', true);
  const [find, setFind] = usePageState('find', '', true);
  // two stages: the next 6 hours answer fast (small programme query) and the page is usable at once; the full 24 h replaces it
  // a return visit already holds the 24 h guide (shown at once, refreshed in the background): the 6 h stage would only download and
  // parse ~1.2 MB more of the same channels (speed pass, 8 Dec 2026: 1,500 channels, 1.2 MB + 2.5 MB of JSON per visit before)
  const [haveFull] = useState(() => !!peekPage<LiveChannel[]>('live:guide')?.data);
  const quick = useData(() => (haveFull ? Promise.resolve(undefined) : source.getLiveGuide({ hours: 6 })), [version, haveFull], haveFull ? undefined : 'live:guide:6');
  // the 24 h guide is asked for once the 6 h one is in (speed pass, 13 Dec 2026): asked side by side, the two (~0.5 MB + ~1 MB brotli,
  // 1,500+ channels) shared a Fire Stick's Wi-Fi and the 6 h stage, the one the page opens on, arrived later than it had to
  const full = useData(async () => {
    if (!haveFull && peekPage('live:guide:6')?.data === undefined) await loadPage('live:guide:6', () => source.getLiveGuide({ hours: 6 })).catch(() => undefined);
    return source.getLiveGuide({ hours: 24 });
  }, [version], 'live:guide');
  const loaded = full.data ?? quick.data;
  const error = loaded ? undefined : full.error ?? quick.error;
  const reload = full.reload;
  const data = useStarredStatus(loaded, reload);
  const [sheet, setSheet] = useState<{ ch: LiveChannel; p: LiveProgram } | null>(null);
  const groups = useMemo(() => [...new Set((data ?? []).map((c) => c.group).filter((g): g is string => !!g))].sort(), [data]);
  const withBlocks = useMemo(() => {
    const t = new Date();
    t.setMinutes(0, 0, 0);
    const start = new Date(t.getTime() - 3600_000).toISOString();
    const end = new Date(t.getTime() + 24 * 3600_000).toISOString();
    // by channel number only (Edison 15 Dec 2026: "keep them ordered by channel number"): a channel with no guide stays at its number
    return orderByNumber(data ?? []).map((c) => (c.programs.length ? c : { ...c, programs: [{ id: `${c.id}:live`, title: 'Live', episode: 'No guide for this channel', start, end }] }));
  }, [data]);
  const channels = useMemo(() => (data ? withBlocks.filter((c) => (!favOnly || c.favorite) && (!group || c.group === group) && matchesAll(find, `${c.name} ${c.number} ${c.group ?? ''}`)) : []), [data, withBlocks, favOnly, group, find]);
  // a remembered filter or find that matches nothing (back on Live from another tab) draws no guide and no tiles: the view's own tab
  // takes the focus then, so the remote never starts on a control that is not there
  const none = channels.length === 0;
  useInitialFocus(data ? (tab === 'guide' && !none ? 'GUIDE' : tab === 'channels' && !none ? 'CHT-0' : `LIVE-TAB-${tab}`) : null, [!!data, tab]);
  const max = multiviewMax(source.caps());
  const mvIds = (data ?? []).filter((c) => c.favorite && !c.dead).slice(0, max);
  const chosen = mvPicks();
  const mvList = chosen.length ? chosen : (mvIds.length >= 2 ? mvIds : (data ?? []).filter((c) => c.programs.some((p) => p.isSports && Date.parse(p.start) <= Date.now() && Date.parse(p.end) > Date.now())).concat(data ?? []).filter((c, i, a) => a.indexOf(c) === i).slice(0, max)).map((c) => c.id);
  // one lane of filters: All, Favorites, then the channel groups (Favorites and a group are each a view of their own, never both)
  const lanes = ['', '★', ...(groups.length > 1 ? groups : [])];
  const laneOn = (g: string) => (g === '★' ? favOnly : !favOnly && group === g);
  const pickLane = (g: string) => {
    setFavOnly(g === '★');
    setGroup(g === '★' ? '' : g);
  };
  return (
    <div className={`page live-page lv2${tab === 'guide' ? ' lv-guide' : ''}`} data-testid="live-page">
      {/* the page's name is the top bar's Live tab: no big title, no legend line, no counts (11 Dec 2026 redesign, Edison: "too cluttered") */}
      <h1 className="sr-only">Live TV</h1>
      <div className="lv-ctl">
        <FocusSection focusKey="LIVE-TABS" className="sg-seg" row>
          {TABS.map((t) => (
            <Focusable key={t.id} focusKey={`LIVE-TAB-${t.id}`} className={`seg${tab === t.id ? ' on' : ''}`} selected={tab === t.id} onEnter={() => fadeSwap(() => setTab(t.id))} testId={`live-tab-${t.id}`}>
              {t.label}
            </Focusable>
          ))}
        </FocusSection>
        <span className="lv-sp" />
        {tab !== 'recordings' && <LaneSelect lanes={lanes} on={laneOn} pick={(g) => fadeSwap(() => pickLane(g))} />}
        {tab !== 'recordings' && <PageFind value={find} onChange={setFind} placeholder="Find a channel" focusKey="LIVE-FIND" testId="live-find" />}
        {/* holds Multiview's place until the channels arrive, so the row does not jump when it appears */}
        {!data && <span className="icon-btn glass lv-mv" aria-hidden="true" style={{ visibility: 'hidden' }} />}
        {mvList.length >= (chosen.length ? 1 : 2) && (
          <Focusable className="icon-btn glass lv-mv" onEnter={() => nav(mvPath(mvList))} testId="live-multiview" label="Multiview" title="Multiview">
            <Icon name="grid4" size={20} />
          </Focusable>
        )}
      </div>
      {/* the guide failing (Jellyfin's Live TV unreachable / erroring) is not "no channels" */}
      {error && !data && <EmptyState title="Live TV unavailable" body={`The guide couldn’t be loaded from your server (${error.message || 'no answer'}). Recordings and everything else still work.`} primary={{ label: 'Try again', onEnter: reload, testId: 'live-retry' }} testId="live-unavailable" scene="error" />}
      {!data && !error && <Spinner />}
      {data && data.length === 0 && <p className="empty" data-testid="live-no-channels">No channels yet. Add an HDHomeRun or an M3U playlist in Jellyfin → Live TV, with an XMLTV or Schedules Direct guide.</p>}
      {data && data.length > 0 && channels.length === 0 && tab !== 'recordings' && <p className="empty" data-testid="live-find-empty">No channel matches{find ? ` “${find}”` : ' these filters'}.</p>}
      {data && data.length > 0 && tab !== 'recordings' && !find && !group && !favOnly && <LivePreviewStrip channels={data} />}
      {data && data.length > 0 && tab === 'guide' && channels.length > 0 && <GuideGrid channels={channels} onSheet={(ch, p) => setSheet({ ch, p })} onOpen={(ch, p) => (Date.parse(p.start) <= Date.now() && Date.parse(p.end) > Date.now() ? nav(`/play/${encodeURIComponent(ch.id)}?channel=1`) : setSheet({ ch, p }))} />}
      {data && tab === 'channels' && <ChannelsView channels={channels} />}
      {tab === 'recordings' && <RecordingsView version={version} onChanged={bump} />}
      <ProgramSheet
        sel={sheet}
        onClose={() => setSheet(null)}
        onChanged={() => {
          bump();
          setSheet(null);
        }}
      />
    </div>
  );
}

/** "All channels ▾": one glass button that opens the filters (All, Favorites, the channel groups) in a menu, the same menu as a
 *  show's seasons (12 Dec 2026, Edison: the row of filter pills "still looks too much") */
function LaneSelect({ lanes, on, pick }: { lanes: string[]; on: (g: string) => boolean; pick: (g: string) => void }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const cur = lanes.find(on) ?? '';
  const name = (g: string) => (g === '★' ? 'Favorites' : g || 'All channels');
  const key = (g: string) => (g === '★' ? 'fav' : g || 'all');
  useBackHandler(() => (setOpen(false), setFocus('LIVE-GROUPS-btn'), true), open);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  const choose = (g: string) => {
    setOpen(false);
    if (!on(g)) pick(g);
    setTimeout(() => setFocus('LIVE-GROUPS-btn'), 0);
  };
  return (
    <div className="season-picker lv-groups" ref={wrap}>
      <FocusSection focusKey="LIVE-GROUPS" className="season-select" row>
        <Focusable
          className={`btn btn-pill season-btn lv-groups-btn${open ? ' open' : ''}${cur ? ' filtered' : ''}`}
          focusKey="LIVE-GROUPS-btn"
          onEnter={() => {
            setOpen((o) => !o);
            setTimeout(() => setFocus(`LIVE-GROUP-${key(cur)}`), 30);
          }}
          onArrow={(dir) => {
            if (dir === 'down' && open) {
              setFocus(`LIVE-GROUP-${key(cur)}`);
              return false;
            }
            return true;
          }}
          testId="live-groups"
          label={`Showing ${name(cur)}, choose channels`}
        >
          {cur === '★' && <span className="lv-groups-star">★</span>}
          {name(cur)}
          <Icon name="chevronDown" size={18} />
        </Focusable>
      </FocusSection>
      {open && (
        <FocusSection focusKey="LIVE-GROUPMENU" className="season-menu glass lv-groups-menu" testId="live-groups-menu" boundary>
          {lanes.map((g) => (
            <Focusable key={key(g)} focusKey={`LIVE-GROUP-${key(g)}`} className={`season-opt${on(g) ? ' on' : ''}`} onEnter={() => choose(g)} testId={g === '★' ? 'live-fav-only' : `live-group-${g || 'all'}`} selected={on(g)} label={g === '★' ? 'Favorites only' : name(g)}>
              <span>{g === '★' ? '★ Favorites' : name(g)}</span>
              {on(g) ? <Icon name="check" size={16} /> : null}
            </Focusable>
          ))}
        </FocusSection>
      )}
    </div>
  );
}

// ---------- the guide grid ----------
interface Geo {
  rowH: number;
  slotPx: number;
  chW: number;
  headH: number;
  slotH: number;
}
// headH = the time ruler (slotH) + a row of its own under it for the NOW pill, so the pill can never sit on a slot label
// the channel column is a logo + its number (the name is the logo's own, the row's title and the programme card's), so it is narrow (11 Dec 2026)
// desktop / tablet: the app's rem grows with the window (14 px at 1280, ~16 at 1920, ~19 at 2560), so the guide grows with it: rows, columns
// and text keep the same proportions as the rest of the page instead of staying 14 px boxes on a big screen (12 Dec 2026, Edison: "sizing and spacing seem off")
const remScale = () => Math.max(1, Math.round((parseFloat(getComputedStyle(document.documentElement).fontSize) || 14) / 14 * 20) / 20);
// TV (20 Dec 2026, Edison on the Zidoo: "live is still super cramped"): rows tall enough for a title and a time line at the TV text
// size with air around them (measured in the page's own type size since 26 Dec: a Fire TV's 960px page got rows twice as big as the Zidoo's), and a channel column wide enough for a real 16:9 logo plus a four-digit number (1001 ran into the first programme)
const geo = (k = remScale()): Geo => (isPhone() ? { rowH: 64, slotPx: 168, chW: 96, headH: 44, slotH: 34 } : isTvLayout() ? { rowH: Math.round(59 * k), slotPx: Math.round(200 * k), chW: Math.round(145 * k), headH: Math.round(28 * k), slotH: Math.round(24 * k) } : { rowH: Math.round(70 * k), slotPx: Math.round(260 * k), chW: Math.round(150 * k), headH: Math.round(48 * k), slotH: Math.round(40 * k) });

export const GuideGrid = memo(function GuideGrid({ channels, onOpen, onSheet }: { channels: LiveChannel[]; onOpen: (ch: LiveChannel, p: LiveProgram) => void; /** the programme details sheet itself (a press on a programme that is on now plays it instead) */ onSheet?: (ch: LiveChannel, p: LiveProgram) => void }) {
  const [k, setK] = useState(remScale);
  useEffect(() => {
    if (isPhone() || isTvLayout()) return;
    const on = () => setK(remScale());
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  const g = useMemo(() => geo(k), [k]);
  const tvLayout = isTvLayout();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  const win = useMemo(() => guideWindow(now, 24), [Math.floor(now / SLOT_MS)]); // eslint-disable-line react-hooks/exhaustive-deps
  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, left: 0, w: 1400, h: 700 });
  // the guide's cursor (channel + time) is remembered with the page. It follows the CHANNEL, not the row: the list reorders under it
  // (the 24 h guide replacing the 6 h one, a background refresh, a favourite moving to the top, a channel going dead), and a cursor
  // kept as a row number then sat on, and opened, a different channel than the one it was put on (13 Dec 2026, Edison: "sometimes
  // clicking a live channel opens a different one")
  // the place it was left at comes back only with Back (from a programme): opened anew, the guide always starts at now
  const [cur, setCur] = useState<GuideFocus & { id?: string }>(() => {
    if (!cameBack()) {
      forgetScroller('live-guide');
      return { row: 0, t: now, id: channels[0]?.id };
    }
    const row = Math.min(Math.max(0, Math.round(rememberedUi('gRow', 0))), Math.max(0, channels.length - 1));
    const t = rememberedUi('gT', now);
    const id = rememberedUi('gId', '') || channels[row]?.id;
    return { row, t: t >= win.start && t < win.end ? t : now, id };
  });
  const rowOf = useMemo(() => new Map(channels.map((c, i) => [c.id, i])), [channels]);
  const focusRow = (cur.id !== undefined ? rowOf.get(cur.id) : undefined) ?? Math.min(cur.row, Math.max(0, channels.length - 1));
  const focus = useMemo<GuideFocus>(() => ({ row: focusRow, t: cur.t }), [focusRow, cur.t]);
  const chRef = useRef(channels);
  chRef.current = channels;
  const setFocusState = useCallback((f: GuideFocus) => setCur({ ...f, id: chRef.current[f.row]?.id }), []);
  useUiEcho('gRow', focus.row);
  useUiEcho('gT', focus.t);
  useUiEcho('gId', cur.id ?? '');
  const [active, setActive] = useState(false);
  const warm = useWarmScheduler();
  const warmName = active ? channels[focus.row]?.name : undefined;
  useEffect(() => { warm.rest(warmName); }, [warm, warmName]);
  const raf = useRef(0);
  const width = ((win.end - win.start) / SLOT_MS) * g.slotPx;
  const height = channels.length * g.rowH;
  const xOf = (t: number) => ((t - win.start) / SLOT_MS) * g.slotPx;
  // where the guide rests: the running half hour near the left; on a phone (two columns wide) now itself, so it shows what is coming
  const nowLeft = () => Math.max(0, isPhone() ? xOf(Date.now()) - g.slotPx * 0.2 : xOf(Math.floor(Date.now() / SLOT_MS) * SLOT_MS) - g.slotPx * 0.5);

  const measure = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(() => setView({ top: el.scrollTop, left: el.scrollLeft, w: el.clientWidth, h: el.clientHeight }));
  }, []);
  useEffect(() => {
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [measure]);
  // start with "now" near the left edge; measured before paint so titles of programmes that began
  // left of the view are not first drawn under the channel column and then jump right
  useLayoutEffect(() => {
    const el = scroller.current;
    // (not when Back is putting the guide back where it was left)
    if (el && !hasRemembered(el)) el.scrollLeft = nowLeft();
    if (el) setView({ top: el.scrollTop, left: el.scrollLeft, w: el.clientWidth, h: el.clientHeight });
    measure();
  }, [channels.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const focused = channels[focus.row] ? channels[focus.row].programs[programIndexAt(channels[focus.row].programs, focus.t)] : undefined;
  // the programme card: the D-pad / keyboard cursor's programme once it has rested a moment, or (mouse) the cell the pointer rests on.
  // Never while the cursor moves: a held key sweeping the rows shows no card and fetches no synopsis.
  const restKey = active && focused ? `${focus.row}:${focused.id}` : null;
  const [rested, setRested] = useState<string | null>(null);
  useEffect(() => {
    if (!restKey) return;
    const t = setTimeout(() => setRested(restKey), PEEK_REST_MS);
    return () => clearTimeout(t);
  }, [restKey]);
  const [hover, setHover] = useState<{ row: number; p: LiveProgram } | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(hoverTimer.current), []);
  const kbd = typeof document !== 'undefined' && document.documentElement.classList.contains('kbd');
  const peek = kbd && restKey && rested === restKey && focused ? { row: focus.row, p: focused } : !kbd ? hover : null;
  const peekOv = useOverview(peek?.p, 0);
  // Hold-Select on the guide: the layer is about the focused programme cell (the host is the whole grid; `.gp.focused` is the anchor)
  const focusedCh = channels[focus.row];
  const hold = useSubtiles('guideCell', { ch: focusedCh as LiveChannel, p: focused as LiveProgram, openSheet: () => focused && focusedCh && (onSheet ?? onOpen)(focusedCh, focused), now }, focused ? `${focused.title}, ${focusedCh?.name ?? ''}` : 'Programme', { anchor: '.gp.focused' });

  /** keep the focused programme in view */
  const reveal = useCallback(
    (f: GuideFocus) => {
      const el = scroller.current;
      const ch = channels[f.row];
      if (!el || !ch) return;
      const p = ch.programs[programIndexAt(ch.programs, f.t)];
      const top = f.row * g.rowH;
      if (top < el.scrollTop) el.scrollTop = top;
      else if (top + g.rowH > el.scrollTop + el.clientHeight - g.headH) el.scrollTop = top + g.rowH - el.clientHeight + g.headH;
      if (p) {
        const x = Math.max(xOf(Math.max(win.start, Date.parse(p.start))), xOf(f.t) - g.slotPx);
        const visibleW = el.clientWidth - g.chW;
        if (x < el.scrollLeft + 4) el.scrollLeft = Math.max(0, x - 4);
        else if (x > el.scrollLeft + visibleW - g.slotPx * 0.8) el.scrollLeft = x - visibleW + g.slotPx * 1.2;
      }
      // read now, not on the next frame: the cells' title padding (programmes that began left of the view) must follow the scroll in
      // the same paint, or the titles jump ~70 px a frame later (the guide's last load shift)
      setView({ top: el.scrollTop, left: el.scrollLeft, w: el.clientWidth, h: el.clientHeight });
    },
    [channels, g, win.start, measure], // eslint-disable-line react-hooks/exhaustive-deps
  );
  // the list reordered under the cursor (it follows its channel): keep that channel in view
  useEffect(() => {
    if (active) reveal(focus);
  }, [focus.row]); // eslint-disable-line react-hooks/exhaustive-deps

  const rows = visibleRows(view.top, view.h, g.rowH, channels.length, 2);
  // hints of colour (idea 5): each visible row's channel colour, from its real logo (a procedural placeholder logo has none)
  const hues = useHueMap(channels.slice(rows.first, rows.last + 1).map((c) => ({ id: c.id, image: c.logo })));
  const tFrom = win.start + ((view.left - g.slotPx) / g.slotPx) * SLOT_MS;
  const tTo = win.start + ((view.left + view.w + g.slotPx) / g.slotPx) * SLOT_MS;
  // away from now: the ruler's corner is the way back, and so is the remote's Back (its first press; the next one leaves Live)
  const nowOff = view.w > 0 && (xOf(now) < view.left || xOf(now) > view.left + view.w - g.chW);
  const ahead = !!focused && Date.parse(focused.start) > now;
  const toNow = () => {
    setFocusState({ row: focus.row, t: Date.now() });
    const el = scroller.current;
    if (el) {
      el.scrollLeft = nowLeft();
      setView({ top: el.scrollTop, left: el.scrollLeft, w: el.clientWidth, h: el.clientHeight });
    }
  };
  useBackHandler(() => (toNow(), true), active && kbd && (nowOff || ahead));
  const slots: number[] = [];
  for (let t = Math.max(win.start, Math.floor(tFrom / SLOT_MS) * SLOT_MS); t < Math.min(win.end, tTo); t += SLOT_MS) slots.push(t);

  return (
    <Focusable
      as="div"
      focusKey="GUIDE"
      extraProps={hold}
      className={`guide2${active ? ' active' : ''}`}
      label={focused ? `${channels[focus.row].number} ${channels[focus.row].name}: ${focused.title}, ${hhmm(focused.start)} to ${hhmm(focused.end)}` : 'TV guide'}
      testId="guide-grid"
      onFocused={() => {
        setActive(true);
        reveal(focus);
      }}
      onEnter={() => focused && onOpen(channels[focus.row], focused)}
      onArrow={(dir) => {
        const next = moveFocus(focus, dir as 'left' | 'right' | 'up' | 'down', channels, win);
        if (!next) {
          // nothing lies beside the guide: Left and Right stop at its ends, and the highlight stays
          if (dir === 'left' || dir === 'right') return false;
          // a held or queued press stops at the guide's edge (Fire TV, 10 Dec 2026: presses queued while the guide lagged ran on out of
          // its top row to the top bar); a fresh press leaves it
          if (!arrowPressFresh()) return false;
          setActive(false);
          return true; // edge: the controls above take focus
        }
        setFocusState(next);
        reveal(next);
        return false;
      }}
    >
      <div className="guide2-scroll" data-rk="live-guide" ref={scroller} onScroll={measure} style={{ ['--row-h' as string]: `${g.rowH}px`, ['--ch-w' as string]: `${g.chW}px`, ['--head-h' as string]: `${g.headH}px`, ['--slot-h' as string]: `${g.slotH}px` }}>
        <div className="guide2-canvas" style={{ width: width + g.chW, height: height + g.headH }}>
          <div className="guide2-times" style={{ width: width + g.chW }}>
            <span className="guide2-corner">
              {nowOff ? (
                <button type="button" tabIndex={-1} className="guide2-tonow" data-testid="guide-now" aria-label="Back to now" onClick={(e) => (e.stopPropagation(), toNow())}><Icon name="back" size={16} /> Now</button>
              ) : (
                <span data-testid="guide-day">{fmtDate(Math.max(now, tFrom), { weekday: 'short', month: 'short', day: 'numeric' })}</span>
              )}
            </span>
            {slots.map((t) => (
              <span key={t} className="guide2-slot mono" style={{ transform: `translateX(${g.chW + xOf(t)}px)`, width: g.slotPx }}>
                {hhmm(t)}
              </span>
            ))}
            <span className="guide2-nowchip mono" style={{ transform: `translateX(${g.chW + xOf(now)}px)` }}>
              {hhmm(now)}
            </span>
          </div>
          <div className="guide2-chans" style={{ height }}>
            {channels.slice(rows.first, rows.last + 1).map((c, i) => {
              const r = rows.first + i;
              return (
                <div key={c.id} className={`guide2-ch${r === focus.row && active ? ' row-on' : ''}${c.dead ? ' dead' : ''}`} title={c.dead ? `${c.name}: unavailable right now` : c.name} style={{ transform: `translateY(${r * g.rowH}px)` }} data-testid={`guide-ch-${c.id}`}>
                  {/* the VPN mark sits ON the logo (along its foot), so the narrow column never grows past the programmes (13 Dec 2026,
                      Edison: the VPN tag overlapped the guide). The star sits after the channel number, where it was, as a round button
                      that favourites / un-favourites the channel (14 Dec 2026, Edison: "i liked the star where it was before but it should
                      be in a circle as a button"); a remote holds OK on the row for the same, so TV shows it on favourites only */}
                  <span className="g-logo-box">
                    <GuideLogo c={c} />
                    {c.vpn && <VpnMark c={c} />}
                  </span>
                  <span className="ch-num mono">{c.number}</span>
                  {tvLayout ? c.favorite && <span className="ch-fav g-fav" aria-label="Favorite">★</span> : <FavStar c={c} small />}
                </div>
              );
            })}
          </div>
          <div className="guide2-progs" style={{ left: g.chW, width, height }}>
            {channels.slice(rows.first, rows.last + 1).map((c, i) => {
              const r = rows.first + i;
              return (
                <div key={c.id} className={`guide2-row${c.dead ? ' dead' : ''}${hues.has(c.id) ? ' hued' : ''}`} style={{ transform: `translateY(${r * g.rowH}px)`, ['--th' as string]: hues.get(c.id) }}>
                  {programsBetween(c.programs, Math.max(win.start, tFrom), Math.min(win.end, tTo)).map((p) => {
                    const { x, w } = programBox(p, win.start, win.end, g.slotPx);
                    const on = active && r === focus.row && focused?.id === p.id;
                    const airing = Date.parse(p.start) <= now && Date.parse(p.end) > now;
                    return (
                      <div
                        key={p.id}
                        className={`gp${on ? ' focused' : ''}${airing ? ' airing' : ''}${p.isSports ? ' sports' : ''}${p.timerId ? ' rec' : ''}`}
                        // a programme that began left of the view keeps its title readable next to the channel column
                        style={{ transform: `translateX(${x}px)`, width: Math.max(0, w - 4), paddingLeft: x < view.left ? `calc(0.75rem + ${Math.min(view.left - x, Math.max(0, w - 44))}px)` : undefined }}
                        data-testid={`prog-${p.id}`}
                        onPointerEnter={(e) => {
                          if (e.pointerType !== 'mouse') return;
                          clearTimeout(hoverTimer.current);
                          hoverTimer.current = setTimeout(() => setHover({ row: r, p }), PEEK_HOVER_MS);
                        }}
                        onPointerLeave={() => {
                          clearTimeout(hoverTimer.current);
                          setHover((h) => (h && h.p.id === p.id ? null : h));
                        }}
                        onPointerDown={() => {
                          // a press-and-hold on a cell is about that cell
                          if (!on) {
                            setFocusState({ row: r, t: Math.max(win.start, Date.parse(p.start)) });
                            setActive(true);
                          }
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          const f = { row: r, t: Math.max(win.start, Date.parse(p.start)) };
                          setFocusState(f);
                          setActive(true);
                          setFocus('GUIDE');
                          onOpen(c, p);
                        }}
                      >
                        <span className="gp-title">
                          {p.timerId && <span className="rec-dot" aria-label="Recording" />}
                          {p.seriesTimerId && <span className="rec-dot series" aria-label="Series recording" />}
                          {p.title}
                        </span>
                        <span className="gp-sub">{p.episode ?? `${hhmm(p.start)} – ${hhmm(p.end)}`}</span>
                        {airing && !noGuide(p) && <span className="gp-bar" style={{ transform: `scaleX(${(now - Date.parse(p.start)) / (Date.parse(p.end) - Date.parse(p.start))})` }} />}
                      </div>
                    );
                  })}
                </div>
              );
            })}
            <span className="guide2-now" style={{ transform: `translateX(${xOf(now)}px)`, height }} aria-hidden="true" />
          </div>
        </div>
      </div>
      {peek && <GuidePeek p={peek.p} ch={channels[peek.row] ? `${channels[peek.row]!.number} · ${channels[peek.row]!.name}` : undefined} row={peek.row} ov={peekOv} g={g} view={view} win={win} />}
    </Focusable>
  );
});

/** the stand-in block of a channel with no guide (see withBlocks): it has no real times */
const noGuide = (p: LiveProgram) => p.id.endsWith(':live');

/** how long the D-pad cursor rests on a programme before its card shows (a run of presses shows none) */
const PEEK_REST_MS = 450;
/** how long the mouse rests on a cell before its card shows */
const PEEK_HOVER_MS = 500;

/** The programme card: a small Liquid Glass card that floats beside the programme it is about (below its row, or above it near the
 *  bottom of the guide), with the full title, the time, the episode and the synopsis. It replaced the strip that ran under the whole
 *  guide (10 Dec 2026): the details now sit where the eye already is, and the guide keeps every row. Shown only when there is
 *  something the cell itself cannot say (a synopsis or an episode name). */
function GuidePeek({ p, ch, row, ov, g, view, win }: { p: LiveProgram; ch?: string; row: number; ov: string | undefined; g: Geo; view: { top: number; left: number; w: number; h: number }; win: { start: number; end: number } }) {
  const { x } = programBox(p, win.start, win.end, g.slotPx);
  const cellL = g.chW + Math.max(x, view.left) - view.left;
  const cellT = g.headH + row * g.rowH - view.top;
  const tv = isTvLayout();
  const width = Math.min(tv ? 560 : 440, view.w - g.chW - 24);
  if (width < 200) return null;
  // aligned with the programme's left edge; a programme near the right edge takes the card's right edge to the guide's instead
  const x0 = Math.max(g.chW + 12, cellL);
  const h: CSSProperties = x0 + width <= view.w - 12 ? { left: x0 } : { right: 12 };
  // on the side of the row with more of the guide showing (below when equal)
  const below = view.h - (cellT + g.rowH) >= cellT - g.headH;
  const style: CSSProperties = below ? { ...h, maxWidth: width, top: cellT + g.rowH + 6 } : { ...h, maxWidth: width, bottom: view.h - cellT + 6 };
  return (
    <div className={`guide-peek ${below ? 'below' : 'above'}`} style={style} data-testid="guide-peek" aria-live="polite">
      <span className="gpk-title">{p.title}</span>
      {ch && <span className="gpk-ch">{ch}</span>}
      <span className="gpk-meta">
        {/* the no-guide placeholder spans 25 h: its clock times would read like a real (stale) listing */}
        {noGuide(p) ? p.episode : `${hhmm(p.start)} – ${hhmm(p.end)}${p.episode ? ` · ${p.episode}` : ''}`}
      </span>
      {ov && <span className="gpk-ov">{ov}</span>}
    </div>
  );
}

/** a channel's mark in the guide's column: memoised, a D-pad move re-renders the guide but never a logo */
const GuideLogo = memo(function GuideLogo({ c }: { c: LiveChannel }) {
  return <ChannelLogo image={c.logo ?? proc(c.logoSeed, c.name, 'logo')} seed={c.id} meta={logoMetaOf(c)} w={160} className="g-logo" />;
}, (a, b) => a.c.id === b.c.id && a.c.logo === b.c.logo && a.c.logoBg === b.c.logoBg);

// ---------- programme sheet ----------
function ProgramSheet({ sel, onClose, onChanged }: { sel: { ch: LiveChannel; p: LiveProgram } | null; onClose: () => void; onChanged: () => void }) {
  const { source, toast, profile } = useApp();
  const nav = useNavigate();
  const [rec, setRec] = useState<RecordingsData | null>(null);
  useEffect(() => {
    if (sel) void source.getRecordings().then(setRec).catch(() => setRec(null));
  }, [sel, source]);
  useInitialFocus(sel ? 'SHEET-first' : null, [sel?.p.id]);
  const sheetOv = useOverview(sel?.p, 0);
  if (!sel) return null;
  const { ch, p } = sel;
  const now = Date.now();
  const airing = Date.parse(p.start) <= now && Date.parse(p.end) > now;
  const past = Date.parse(p.end) <= now;
  const recording = rec?.recordings.find((r) => r.programId === p.id);
  const timer = rec?.scheduled.find((t) => t.programId === p.id);
  const act = async (fn: () => Promise<unknown>, msg: string) => {
    try {
      await fn();
      toast(msg, 'ok');
      onChanged();
    } catch (e) {
      toast((e as Error).message, 'err');
    }
  };
  const first = airing ? 'watch' : recording ? 'play-rec' : 'record';
  return (
    <Modal open onClose={onClose} title={p.title} focusKey="SHEET" className="program-sheet">
      <p className="muted mono" data-testid="sheet-when">
        {ch.number} · {ch.name}{noGuide(p) ? '' : ` · ${fmtDate(p.start, { weekday: 'short' })} ${hhmm(p.start)} – ${hhmm(p.end)}`}
        {p.isNew ? ' · New' : ''}
      </p>
      {p.episode && <p>{p.episode}</p>}
      {sheetOv && <p className="muted">{sheetOv}</p>}
      <FocusSection focusKey="SHEET-ACT" className="sheet-actions">
        {airing && (
          <MetalPill><Focusable focusKey={first === 'watch' ? 'SHEET-first' : undefined} className="btn btn-pill btn-primary" onEnter={() => nav(`/play/${encodeURIComponent(ch.id)}?channel=1`)} testId="sheet-watch">
            <Icon name="play" size={16} /> Watch live
          </Focusable></MetalPill>
        )}
        {recording && (
          <Focusable focusKey={first === 'play-rec' ? 'SHEET-first' : undefined} className="btn btn-pill" onEnter={() => nav(`/play/${encodeURIComponent(recording.id)}?restart=1`)} testId="sheet-startover">
            <Icon name="restart" size={16} /> {airing ? 'Start over' : 'Play recording'}
          </Focusable>
        )}
        {!past && !profile?.isKids && !p.timerId && !timer && !recording && (
          <Focusable focusKey={first === 'record' ? 'SHEET-first' : undefined} className="btn btn-pill" onEnter={() => act(() => source.record(p.id), `Recording ${p.title}`)} testId="sheet-record">
            <span className="rec-dot" /> Record
          </Focusable>
        )}
        {!past && !profile?.isKids && p.seriesId && !p.seriesTimerId && (
          <Focusable className="btn btn-pill" onEnter={() => act(() => source.record(p.id, true), `Recording every new ${p.title}`)} testId="sheet-series">
            <span className="rec-dot series" /> Record series
          </Focusable>
        )}
        {(timer || (p.timerId && !p.timerId.startsWith('auto-'))) && (
          <Focusable className="btn btn-pill" onEnter={() => act(() => source.cancelRecording(timer?.id ?? p.timerId!), 'Recording cancelled')} testId="sheet-cancel">
            Cancel recording
          </Focusable>
        )}
        <Focusable className="btn btn-pill" onEnter={() => act(() => source.setChannelFavorite(ch.id, !ch.favorite), ch.favorite ? `${ch.name} removed from favorites` : `${ch.name} added to favorites`)} testId="sheet-fav">
          {ch.favorite ? '★ Favorite' : '☆ Add channel to favorites'}
        </Focusable>
      </FocusSection>
    </Modal>
  );
}

/** a star on a channel: tap / click to favorite (a remote holds Enter on the channel for the same in its sheet). Memoised: the guide
 *  re-renders on every D-pad move, and each visible row's star used to re-render with it (about 15 per press) for an unchanged star. */
const FavStar = memo(function FavStar({ c, small = false }: { c: LiveChannel; /** the guide's column: a round star button after the channel number */ small?: boolean }) {
  const { on, toggle } = useChannelFav(c.id, c.name, c.favorite);
  return (
    <button
      type="button"
      tabIndex={-1}
      className={`ch-star${small ? ' g-star' : ''}${on ? ' on' : ''}`}
      aria-label={on ? `Remove ${c.name} from favorites` : `Add ${c.name} to favorites`}
      aria-pressed={on}
      data-testid={`fav-${c.id}`}
      onClick={(e) => {
        e.stopPropagation();
        toggle();
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      {on ? '★' : '☆'}
    </button>
  );
}, (a, b) => a.c.id === b.c.id && a.c.favorite === b.c.favorite && a.c.name === b.c.name && a.small === b.small);

// ---------- channels: now / next ----------
function ChannelTile({ c, i, now, p, n, warm }: { c: LiveChannel; i: number; now: number; p?: LiveProgram; n?: LiveProgram; warm: WarmScheduler }) {
  const nav = useNavigate();
  const hold = useSubtiles('channel', { ch: c, p, now }, `${c.number} ${c.name}`);
  return (
    <Focusable as="div" focusKey={`CHT-${i}`} extraProps={hold} className={`channel-tile${c.dead ? ' dead' : ''}`} onEnter={() => nav(`/play/${encodeURIComponent(c.id)}?channel=1`)} onFocused={() => warm.rest(c.name)} label={`${c.number} ${c.name}${c.dead ? ', unavailable right now' : c.vpn === 'off' ? ', needs a VPN to play' : p ? `, now ${p.title}` : ''}`} testId={`chtile-${c.id}`}>
      <div className="ct-art">
        <ChannelLogo image={c.logo ?? proc(c.logoSeed, c.name, 'logo')} seed={c.id} meta={logoMetaOf(c)} />
        {c.vpn && <VpnMark c={c} />}
      </div>
      <div className="ct-meta">
        <span className="ct-name">
          <span className={`src-mark ${c.source ?? 'streaming'}`} /> <span className="ct-num mono">{c.number}</span> {c.name}
        </span>
        {c.dead && <span className="ct-off" data-testid={`ct-off-${c.id}`}>Unavailable right now</span>}
        {!c.dead && c.vpn === 'off' && <span className="ct-off" data-testid={`ct-vpn-${c.id}`}>Needs a VPN to play</span>}
        {/* live: no progress bar (Edison 12 Dec); the guide's now line shows where a programme is */}
        {p && !c.dead && <span className="ct-now">{p.title}</span>}
        {n && (
          <span className="ct-next muted">
            {hhmm(n.start)} {n.title}
          </span>
        )}
      </div>
      <FavStar c={c} />
    </Focusable>
  );
}

/** channel tiles drawn at first: a screenful and a bit on any layout (5 columns x 8 rows on a wide desktop, 3 x 13 on a TV) */
const CH_FIRST = 40;
/** tiles added each time the end comes within reach (about two screens' worth) */
const CH_MORE = 60;

/** Channels: the tiles are drawn a screenful at a time and more are added as the list scrolls toward its end. Drawing all of them
 *  (2,000 channels, 13 Dec 2026, Edison: "switching between subtabs in live is slow") froze the screen 0.2-0.3 s on a PC and
 *  1.3-2.4 s on a Fire TV (x4 CPU) when Channels opened, and the old screen took 0.2 s / 0.7-1 s to capture when leaving it.
 *  How far the list was drawn is page state, so Back and a return to the Live tab come back to a focused tile far down. */
function ChannelsView({ channels }: { channels: LiveChannel[] }) {
  const warm = useWarmScheduler();
  const now = Date.now();
  const [cap, setCap] = usePageState('chCap', CH_FIRST, true);
  const end = useRef<HTMLDivElement>(null);
  const shown = Math.min(cap, channels.length);
  const shownIds = useMemo(() => channels.slice(0, shown).map((c) => c.id), [channels, shown]);
  useFocusFollowsItem('CHT-', shownIds);
  useEffect(() => {
    const el = end.current;
    if (!el || shown >= channels.length || typeof IntersectionObserver === 'undefined') return;
    // the end marker comes within about a screen and a half: add the next batch (a new observer per batch, so a marker still in
    // reach after one batch fires again at once)
    const io = new IntersectionObserver((es) => {
      // as a transition: React draws the batch in slices, so a D-pad press or a scroll frame is never held up by it
      if (es.some((e) => e.isIntersecting)) startTransition(() => setCap((c) => Math.max(c, shown) + CH_MORE));
    }, { rootMargin: '0px 0px 150% 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [shown, channels.length, setCap]);
  return (
    <>
      <FocusSection focusKey="CHT" className="channel-tiles" testId="channel-tiles">
        {channels.slice(0, shown).map((c, i) => {
          const k = programIndexAt(c.programs, now);
          const p = k >= 0 ? c.programs[k] : undefined;
          const n = k >= 0 ? c.programs[k + 1] : undefined;
          // keyed by place, like its focus key: a reorder (a star moves a channel to the top) must not hand the focused instance a new
          // key while another instance takes CHT-i over with a stale ring (two tiles showed the ring after a Hold star, 14 Dec 2026)
          return <ChannelTile key={`slot-${i}`} c={c} i={i} now={now} p={p} n={n} warm={warm} />;
        })}
      </FocusSection>
      {shown < channels.length && <div ref={end} className="ct-more" aria-hidden="true" data-testid="channel-tiles-more" />}
    </>
  );
}

// ---------- recordings ----------
function RecordingsView({ version, onChanged }: { version: number; onChanged: () => void }) {
  const { source, toast, profile } = useApp();
  const nav = useNavigate();
  const { data, error, reload } = useData(() => source.getRecordings(), [version], 'live:recordings');
  const [ask, setAsk] = useState<{ id: string; title: string } | null>(null);
  const [waiting, setWaiting] = useState(() => intents().filter((i) => Date.parse(i.start) > Date.now() - 30 * 60_000));
  const [rules, setRules] = useState<AutoRecStatus | null>(null);
  useEffect(() => {
    let live = true;
    if (!profile?.isKids) void source.getAutoRec?.().then((r) => live && setRules(r), () => undefined);
    return () => void (live = false);
  }, [version, profile?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (error) return <ErrorNote error={error} retry={reload} />;
  if (!data) return <Spinner />;
  // coming up: what the DVR has scheduled, the games still waiting for a channel to list them (kept on this device), and the teams whose
  // every game is recorded (the household's rules, Sports › Recording)
  const soon = [
    ...waiting.map((w) => ({ kind: 'wait' as const, start: w.start, w })),
    ...data.scheduled.map((t) => ({ kind: 'timer' as const, start: t.start, t })),
  ].sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const teams = rules?.rules.teams ?? [];
  const stopTeam = async (t: AutoRecTeam) => {
    try {
      setRules(await setTeamRecording(source, t, false));
    } catch (e) {
      return toast(`Couldn’t change it: ${(e as Error).message || 'try again'}`, 'err');
    }
    toast(`${t.name} games won’t be recorded from now on`, 'info');
    onChanged();
  };
  const cancel = async (id: string, series?: boolean) => {
    try {
      await source.cancelRecording(id, series);
    } catch (e) {
      // the list stays as it is (the recording is still scheduled): say so
      toast(`Couldn’t cancel the ${series ? 'series recording' : 'recording'} — ${(e as Error).message || 'try again'}`, 'err');
      return;
    }
    toast(series ? 'Series recording cancelled' : 'Recording cancelled', 'info');
    onChanged();
  };
  const remove = async (id: string) => {
    try {
      await source.deleteRecording(id);
    } catch (e) {
      toast(`Couldn’t delete it — ${(e as Error).message || 'try again'}`, 'err');
      return;
    }
    setAsk(null);
    toast('Recording deleted', 'info');
    onChanged();
  };
  return (
    <div className="recordings" data-testid="recordings">
      {data.recordings.length === 0 && soon.length === 0 && teams.length === 0 && data.series.length === 0 && <p className="empty">Nothing recorded yet. Open a programme in the guide and choose Record.</p>}
      {data.recordings.length > 0 && (
        <FocusSection focusKey="REC" className="row" row>
          <div className="row-head">
            <h2 className="row-title">Recordings</h2>
          </div>
          <div className="row-track">
            {data.recordings.map((r, i) => (
              <Focusable key={r.id} as="div" focusKey={`REC-${i}`} className="card land-card rec-card" onEnter={() => nav(`/play/${encodeURIComponent(r.id)}?restart=1`)} testId={`rec-${r.programId ?? r.id}`} label={`${r.title}, ${r.status === 'recording' ? 'recording now' : 'recorded'}`}>
                <div className="card-art land">
                  <div className="rec-tile" data-testid="rec-tile">
                    {/* bottom layer: always there, so a missing / failed picture still leaves a designed tile (logo + title on a neutral ground) */}
                    <div className="rec-fb">
                      {r.channelLogo && <Art image={r.channelLogo} alt={r.channelName} className="rec-fb-logo" fb="none" w={200} />}
                      <span className="rec-fb-title">{r.title}</span>
                    </div>
                    {r.image && <Art image={r.image} w={400} fb="none" className="rec-pic" />}
                    {r.still && <Art image={r.still} w={400} fb="none" className="rec-pic" />}
                  </div>
                  <div className="land-scrim" />
                  {r.status === 'recording' && <span className="live-pill rec">● REC</span>}
                </div>
                <div className="card-meta">
                  <span className="card-title">{r.title}</span>
                  <span className="card-caption">
                    {r.channelName} · {fmtDate(r.start, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}
                    {r.status === 'recording' ? ' · recording' : ''}
                  </span>
<span className="rec-del-wrap" onClick={(e) => e.stopPropagation()}>
                  <Focusable className="btn btn-pill small rec-del" onEnter={() => setAsk({ id: r.id, title: r.title })} testId={`rec-delete-${r.programId ?? r.id}`} label={`Delete ${r.title}`}>
                    Delete
                  </Focusable>
                  </span>
                </div>
              </Focusable>
            ))}
          </div>
        </FocusSection>
      )}
      {(soon.length > 0 || teams.length > 0) && (
        <section className="rec-list" data-testid="rec-soon">
          <h2 className="row-title">Coming up</h2>
          <FocusSection focusKey="SCHED">
            {soon.map((s) =>
              s.kind === 'wait' ? (
                <div key={s.w.gameId} className="rec-item" data-testid={`wait-${s.w.gameId}`}>
                  <span className="mono">{fmtDate(s.start, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</span>
                  <span>{s.w.label}</span>
                  <span className="muted">Waiting for a channel to list it</span>
                  <Focusable className="btn btn-pill small" onEnter={() => (removeIntent(s.w.gameId), setWaiting((l) => l.filter((x) => x !== s.w)), toast(`${s.w.label} won’t be recorded`, 'info'))} testId={`wait-cancel-${s.w.gameId}`} label={`Cancel ${s.w.label}`}>
                    Cancel
                  </Focusable>
                </div>
              ) : (
                <div key={s.t.id} className="rec-item" data-testid={`sched-${s.t.programId}`}>
                  <span className="mono">{fmtDate(s.t.start, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</span>
                  <span>{s.t.title}</span>
                  <span className="muted">{s.t.channelName}</span>
                  {!s.t.id.startsWith('auto-') && (
                    <Focusable className="btn btn-pill small" onEnter={() => cancel(s.t.id)} testId={`sched-cancel-${s.t.programId}`}>
                      {s.t.status === 'recording' ? 'Stop recording' : 'Cancel'}
                    </Focusable>
                  )}
                </div>
              ),
            )}
            {teams.map((t) => (
              <div key={`${t.league}:${t.teamId}`} className="rec-item" data-testid={`rec-team-${t.league}-${t.teamId}`}>
                <span className="mono">Always</span>
                <span>{t.name}</span>
                <span className="muted">Every game</span>
                <Focusable className="btn btn-pill small" onEnter={() => void stopTeam(t)} testId={`rec-team-cancel-${t.league}-${t.teamId}`} label={`Stop recording ${t.name}`}>
                  Cancel
                </Focusable>
              </div>
            ))}
          </FocusSection>
        </section>
      )}
      {data.series.length > 0 && (
        <section className="rec-list">
          <h2 className="row-title">Series recordings</h2>
          <FocusSection focusKey="SERIES">
            {data.series.map((s) => (
              <div key={s.id} className="rec-item">
                <span>{s.title}</span>
                <span className="muted">
                  {s.channelName ?? 'Any channel'} · {s.newOnly ? 'new episodes' : 'all airings'}
                </span>
                <Focusable className="btn btn-pill small" onEnter={() => cancel(s.id, true)}>
                  Stop
                </Focusable>
              </div>
            ))}
          </FocusSection>
        </section>
      )}
      <Modal open={!!ask} onClose={() => setAsk(null)} title={`Delete “${ask?.title ?? ''}”?`} focusKey="REC-DEL">
        <p className="muted">The recording is removed.</p>
        <FocusSection focusKey="REC-DEL-ACT" className="modal-actions" row>
          <Focusable className="btn btn-pill" onEnter={() => setAsk(null)} testId="rec-delete-keep">
            Keep
          </Focusable>
          <Focusable className="btn btn-pill btn-danger" onEnter={() => ask && void remove(ask.id)} testId="rec-delete-confirm">
            Delete
          </Focusable>
        </FocusSection>
      </Modal>
    </div>
  );
}
