import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useApp } from '../app/context';
import { Focusable, FocusSection } from '../nav/spatial';
import { Icon } from './Icon';
import { ProfileAvatar } from './Avatar';
import { prefetchPage, tabAhead, warmChunk } from '../data/pages';
import { savingData } from '../app/netinfo';
import { perfSnapshot } from '../app/perfmetrics';
import { imageQueue } from '../art/loader';
import { leading } from '../art/lead';
import { isTvLayout } from '../app/layout';
import { goTab } from '../nav/tabs';
import { fadePending, subscribePending } from '../nav/pageFade';
import { nativeCheckUpdates, updateForBar, updateForBarNow } from '../native/bridge';

const TABS = [
  { path: '/search', label: 'Search', icon: 'search', iconOnly: true },
  { path: '/', label: 'Home', icon: 'home' },
  { path: '/movies', label: 'Movies', icon: 'movies' },
  { path: '/shows', label: 'Shows', icon: 'shows' },
  { path: '/sports', label: 'Sports', icon: 'sports' },
  { path: '/live', label: 'Live', icon: 'live' },
  { path: '/mylist', label: 'My List', icon: 'list' },
  { path: '/downloads', label: 'Downloads', icon: 'download' },
];

// the top bar's search pill is gone: Search is the magnifier tab at the left of the bar (a small icon button up top on a phone)
const PHONE_TABS = ['/', '/movies', '/shows', '/sports', '/live', '/mylist'];

/** the bar has room for the word "Update" (tv.css .top-update) */
const UPDATE_ROOM = '(min-width: 1101px)';

/** the newest notification already surfaced (shared across TabBar mounts) */
let seenNote: { source: unknown; id: string | null } = { source: null, id: null };

export function TabBar() {
  const loc = useLocation();
  const nav = useNavigate();
  const { profile, source, toast } = useApp();
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    // (the Back button lives outside the bar and moves up into the logo's place)
    document.documentElement.classList.toggle('page-scrolled', scrolled);
    return () => document.documentElement.classList.remove('page-scrolled');
  }, [scrolled]);
  const [, tick] = useState(0);
  const seen = useRef<string | null>(null);
  const unread = source.notifications().filter((n) => !n.read).length;
  const unreadRef = useRef(unread);
  unreadRef.current = unread;
  // "Ready to watch": surface new notifications (e.g. a title that finished preparing in the background)
  useEffect(() => {
    // the baseline is taken once per app run (per source), not per mount: the bar unmounts under the player / Preparing, and a title that
    // became ready meanwhile must still get its toast when the bar comes back
    if (seenNote.source !== source) seenNote = { source, id: source.notifications()[0]?.id ?? null };
    seen.current = seenNote.id;
    const t = setInterval(() => {
      const newest = source.notifications()[0];
      if (newest && newest.id !== seen.current) {
        seen.current = newest.id;
        seenNote.id = newest.id;
        if (!newest.read) toast(newest.message, 'ok');
      }
      // re-render only when the unread badge would change
      const n = source.notifications().filter((x) => !x.read).length;
      if (n !== unreadRef.current) tick((x) => x + 1);
    }, 3000);
    return () => clearInterval(t);
  }, [source, toast]);
  useEffect(() => {
    // the tabs' code and first answers come in while nothing happens, one tab at a time, so the first press on a tab draws its page like the second
    // one does. A TV read the code when the ring rested on a tab, which held up the next move by a quarter of a second (Live, 23 Dec 2026); a phone
    // has no resting at all: every first Movies, Shows or Sports waited 0.3 to 0.5 s for its answer after the press (27 Dec 2026)
    const left = ['/movies', '/shows', '/live', '/sports', '/mylist'];
    // then the code of the pages opened from there; a TV reads it when the ring rests on a tile (data/prefetch.ts), so moving is never held up
    const code = isTvLayout() || savingData() ? [] : ['/title/', '/settings', '/service/', '/genre/', '/browse'];
    // Movies and Shows open like Home does, small and first. The rest (code and boards, some 45 requests) waits until the start itself is over: 6 s after
    // its first card. A slow start used to have all of it land on top of its own requests (e2e/b9-perf.live.spec.ts)
    const over = () => performance.now() > (perfSnapshot().firstCard ?? Infinity) + 6000 || performance.now() > 20_000;
    let t = setTimeout(function next() {
      // what is on screen goes first: pictures still loading, or a page out of sight
      const busy = document.hidden || leading() || imageQueue.running > 0 || (left.length < 4 && !over());
      const p = busy ? undefined : left.shift();
      if (p) tabAhead(source, p, { favoriteTeams: source.getSettings().favoriteTeams }, !isTvLayout());
      else if (!busy) warmChunk(code.shift()!);
      if (left.length + code.length) t = setTimeout(next, busy ? 1000 : isTvLayout() ? 1500 : 600);
    }, 3500);
    return () => clearTimeout(t);
  }, [source]);
  useEffect(() => {
    // a 40 px sentinel at the top of the document instead of a scroll listener: reading scrollY on every scroll event
    // forces layout in the middle of D-pad scrolling
    const s = document.createElement('div');
    s.setAttribute('aria-hidden', 'true');
    s.style.cssText = 'position:absolute;top:0;left:0;width:1px;height:40px;pointer-events:none;visibility:hidden';
    document.body.prepend(s);
    if (typeof IntersectionObserver === 'undefined') return () => s.remove();
    const io = new IntersectionObserver(([e]) => setScrolled(!e.isIntersecting));
    io.observe(s);
    return () => (io.disconnect(), s.remove());
  }, []);
  // a newer TV app is waiting: a chip in line with Settings and the profile picture. Where the bar leaves no room for it (a Fire TV's
  // narrow page) the gear carries a green dot instead, and "Update available" is the first row behind it
  const [update, setUpdate] = useState(updateForBarNow);
  useEffect(() => {
    let on = true;
    const ask = () => void updateForBar().then((u) => on && setUpdate(u));
    ask();
    const t = setInterval(ask, 3_600_000);
    return () => ((on = false), clearInterval(t));
  }, []);
  // a switch that waits for its page (nav/pageFade.ts) marks the new tab at once: the press answers in the same frame
  const pending = useSyncExternalStore(subscribePending, fadePending, () => null);
  const here = pending ?? loc.pathname;
  const active = (p: string) => (p === '/' ? here === '/' : here.startsWith(p));
  const line = useRef<HTMLSpanElement>(null);
  useTabUnderline(line, here);
  // round 10 (TV audit): the top bar is hidden in the 10-foot layout (sidebar only) — its controls must not be D-pad
  // targets there (Up from a title's buttons used to land on an invisible tab and focus was lost)
  return (
    <>
      <header className={`tabbar-wrap${scrolled ? ' scrolled' : ''}`} data-testid="tabbar">
        <div className="brand" aria-label="evsiu Media">
          <span className="brand-seal" aria-hidden="true" />
          <span className="brand-word">media</span>
        </div>
        <FocusSection as="nav" focusKey="TABS" className="tabbar glass" ariaLabel="Main">
          {TABS.map((t) => (
            <Focusable
              key={t.path}
              focusKey={`TAB-${t.label}`}
              className={`tab${active(t.path) ? ' active' : ''}${t.iconOnly ? ' tab-icon' : ''}`}
              onEnter={() => goTab(nav, loc, t.path)}
              onFocused={() => prefetchPage(source, t.path)}
              onPointerMove={() => prefetchPage(source, t.path)}
              label={t.label}
              testId={`tab-${t.label.toLowerCase().replace(' ', '')}`}
              onArrow={(dir) => dir !== 'up'}
             
            >
              {t.iconOnly ? <Icon name={t.icon} size={22} /> : t.label}
            </Focusable>
          ))}
          {/* the page you are on: one underline that slides from tab to tab (9 Dec 2026, Edison: "i dont like the dot on the top bar, can we make it an underline") */}
          <span ref={line} className="tab-underline" aria-hidden="true" />
        </FocusSection>
        <FocusSection focusKey="TOPRIGHT" className="top-right">
          <button className="icon-btn glass phone-search" aria-label="Search" data-testid="phone-search" onClick={() => nav('/search')}>
            <Icon name="search" size={20} />
          </button>
          {update && matchMedia(UPDATE_ROOM).matches && (
            <Focusable className="icon-btn glass top-update" focusKey="TOP-update" label="Update available" title="Update available" onEnter={nativeCheckUpdates} testId="top-update">
              Update
            </Focusable>
          )}
          <Focusable className="icon-btn glass" focusKey="TOP-bell" label={`Settings${update ? ', update available' : ''}${unread ? `, ${unread} unread notifications` : ''}`} onEnter={() => (unread ? nav('/settings/notifications') : loc.pathname.startsWith('/settings') ? closeSettings(nav) : nav('/settings'))} testId="top-settings">
            <Icon name="settings" size={20} />
            {unread > 0 ? <span className="dot-seal" aria-hidden="true" /> : update ? <span className="dot-seal dot-update" aria-hidden="true" /> : null}
          </Focusable>
          <Focusable className="avatar-btn" focusKey="TOP-avatar" label={`Profile ${profile?.name ?? ''}, switch profile`} onEnter={() => nav('/profiles')} testId="avatar">
            {profile ? <ProfileAvatar p={profile} className="tb-avatar" deferred /> : null}
          </Focusable>
        </FocusSection>
      </header>
      <nav className="phonebar glass" aria-label="Main">
        {TABS.filter((t) => PHONE_TABS.includes(t.path)).map((t) => (
          <button key={t.path} className={`phonetab${active(t.path) ? ' active' : ''}`} onPointerDown={() => prefetchPage(source, t.path, 0)} onClick={() => goTab(nav, loc, t.path)} data-testid={`ptab-${t.label.toLowerCase().replace(' ', '')}`}>
            <Icon name={t.icon} size={22} />
            <span>{t.label}</span>
          </button>
        ))}
      </nav>
    </>
  );
}

/** the underline is drawn at this width and scaled to the label: only transform changes, so the slide stays on the compositor (Fire TV) */
const LINE_BASE = 100;

/** puts the sliding underline under the active tab's label: on page change, and when the bar resizes (window, fonts, layout switch). Every tab's place is
 *  measured once and kept, so a press only writes a transform: measuring at the press made the browser lay the page out several times per switch */
function useTabUnderline(line: React.RefObject<HTMLSpanElement | null>, path: string) {
  const placed = useRef(false);
  const spots = useRef(new WeakMap<Element, { x: number; w: number }>());
  const place = useRef(() => {
    const el = line.current;
    const tab = el?.parentElement?.querySelector<HTMLElement>('.tab.active');
    if (!el) return;
    let at = tab ? spots.current.get(tab) : undefined;
    if (tab && !at && tab.offsetWidth) {
      const cs = getComputedStyle(tab);
      const padL = parseFloat(cs.paddingLeft) || 0;
      at = { x: tab.offsetLeft + padL, w: Math.max(8, tab.clientWidth - padL - (parseFloat(cs.paddingRight) || 0)) };
      spots.current.set(tab, at);
    }
    if (!at) return el.classList.remove('on');
    el.style.transform = `translate3d(${at.x}px,0,0) scaleX(${at.w / LINE_BASE})`;
    el.classList.add('on');
    if (!placed.current) {
      placed.current = true;
      // the first placement appears in place; only later page changes slide
      requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('ready')));
    }
  });
  useLayoutEffect(() => place.current(), [path]);
  useLayoutEffect(() => {
    const bar = line.current?.parentElement;
    if (!bar) return;
    const again = () => {
      spots.current = new WeakMap();
      place.current();
    };
    void document.fonts?.ready.then(again, () => undefined);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(again);
    ro.observe(bar);
    return () => ro.disconnect();
  }, [line]);
}

/** the gear on the Settings page itself closes it again: back where the person came from, else Home */
function closeSettings(nav: ReturnType<typeof useNavigate>) {
  const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
  if (idx > 0) nav(-1);
  else nav('/');
}
