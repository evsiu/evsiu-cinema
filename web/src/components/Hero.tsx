// Home / Movies / TV / service hero (Apple TV app): full-bleed backdrop with a slow Ken Burns drift, the title's
// logo art (TMDB logos; else the title in Jost Light), one meta line, a Play capsule + "+" circle, a small service
// badge and page dots. Round 11: 1.8 s after it shows, the trailer preview crossfades in (mouse hover and D-pad focus
// both count; it stops when focus moves into the rows, the hero scrolls off-screen or the tab is hidden, and comes
// back 1.2 s after you return); pressing Down slides the hero up with the backdrop at half scroll speed while the rows
// rise over the gradient.
import { hueVars, titleColourArt, useArtHue } from '../fx/titleHue';
import { followIndex, highlightPlace, type HighlightPlace, PAGE_TOP_PX, HERO_FOCUS_IDLE_MS, HERO_PREVIEW_HOLD_MS, HERO_SLIDE_MS } from './heroRules';
import { toggleMyList, useListed } from '../data/myList';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { comingBadge, comingEpisode } from '../../../shared/release-gate';
import { isPlayable } from '../../../shared/availability';
import type { TitleSummary } from '../../../shared/types';
import { useApp } from '../app/context';
import { fastMode } from '../app/fast';
import { constrainedNetwork } from '../app/netinfo';
import { noteTitle, registerTopArt } from '../data/pages';
import { pressPrefetch } from '../data/prefetch';
import { Focusable, FocusSection, getCurrentFocusKey, setFocus } from '../nav/spatial';
import { MetalPill } from '../fx/Libs';
import { playPath, titlePath } from './cards';
import { Icon } from './Icon';
import { PlayWheel } from './PlayCta';
import { playCta } from '../../../shared/resume';
import { Art, AvailabilityMark, shownAvailability } from './ui';
import { gateLabel, gateProps } from './UnreleasedNote';
import { HERO_DELAY_MS, HERO_RETURN_MS, prefetchPreview, previewsAllowed, TrailerPreview, usePreviewSound } from './Preview';
import { VolumeControl } from './Volume';
import { focalOf } from '../art/fit';
import { artRaw, measureWidth, sizedUrl } from './art';
import { fetchPicture, logoWidth, warmPicture } from '../art/reveal';
import { afterLead, leading } from '../art/lead';
import { useArtShade } from './useArtShade';
import { unattended } from '../app/motionRest';
import { bakedGlass } from '../app/glass';

/** the title's own focal point (when its picture has one) as CSS variables, so the still, the Ken Burns layer and the trailer all crop around it */
const focalVars = (img: TitleSummary['backdrop'] | undefined) => {
  const f = img?.kind === 'url' ? focalOf(img.focal) : undefined;
  return f ? ({ '--focal-x': `${Math.round(f.x * 100)}%`, '--focal-y': `${Math.round(f.y * 100)}%` } as React.CSSProperties) : undefined;
};

/** phones held upright get the portrait poster (the 16:9 backdrop would be sliced to a strip); TV, tablets and landscape keep the backdrop */
/** CSS scroll-driven animations available: the hero parallax runs on the compositor (marks html.sd-parallax once). */
let sdParallax: boolean | undefined;
/** a trailer starts only once the remote has been still this long */
const KEYS_QUIET_MS = 700;
let movedAt = -1e9;
if (typeof window !== 'undefined') window.addEventListener('keydown', () => { movedAt = performance.now(); }, { capture: true, passive: true });

function scrollDrivenParallax(): boolean {
  if (sdParallax === undefined) {
    try {
      sdParallax = typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('animation-timeline: scroll()') && CSS.supports('animation-range: 0px 1200px');
    } catch {
      sdParallax = false;
    }
    // the rule lives here, not in the initial CSS (that file has a gzip budget): added once, only where the engine can run it.
    // The backdrop moves down at half the scroll speed over the first 1200 px, then stays parked: the same curve as the JS path below.
    if (sdParallax) {
      document.documentElement.classList.add('sd-parallax');
      const st = document.createElement('style');
      st.textContent = 'html.sd-parallax .hero-pan{animation:hero-parallax linear both;animation-timeline:scroll(root block);animation-range:0px 1200px}@keyframes hero-parallax{from{transform:translate3d(0,0,0)}to{transform:translate3d(0,600px,0)}}';
      document.head.appendChild(st);
    }
  }
  return sdParallax;
}
const portraitPhone = (): boolean => typeof window !== 'undefined' && !!window.matchMedia?.('(max-width: 600px) and (orientation: portrait)').matches && !document.documentElement.classList.contains('layout-tv');
const heroArt = (x: TitleSummary | undefined, p: boolean) => (p ? x?.poster : x?.backdrop);

let heroVisible = true;
let lastKeyAt = 0;
/** the width the big picture was last asked at, for a page opened from one without a hero (Sports, Live) */
let heroWidth = 0;
registerTopArt((data, later) => {
  const t = (data as { hero?: TitleSummary[] } | undefined)?.hero?.[0];
  if (!t || constrainedNetwork()) return null;
  const now = document.querySelector<HTMLImageElement>('.hero-img.in');
  if (now) heroWidth = measureWidth(now) ?? 0;
  const bd = artRaw(heroArt(t, portraitPhone()));
  const lg = artRaw(t.logo);
  if (later) {
    if (heroWidth && bd?.includes('/api/img?')) fetchPicture(sizedUrl(bd, heroWidth));
    if (lg?.includes('/api/img?')) fetchPicture(sizedUrl(lg, logoWidth.hero || measureWidth(null, 560)));
    return null;
  }
  const waits = [
    heroWidth && bd?.includes('/api/img?') ? warmPicture(sizedUrl(bd, heroWidth)) : null,
    lg?.includes('/api/img?') ? warmPicture(sizedUrl(lg, logoWidth.hero || measureWidth(null, 560))) : null,
  ].filter(Boolean);
  return waits.length ? Promise.all(waits) : null;
});

/** run `fn` once when the tab is visible again or the person touches the app (the latest caller wins) */
let attentionFn: (() => void) | null = null;
function waitForAttention(fn: () => void): void {
  const first = !attentionFn;
  attentionFn = fn;
  if (!first) return;
  const opts: AddEventListenerOptions = { capture: true, passive: true };
  const back = () => {
    if (document.hidden) return;
    const f = attentionFn;
    attentionFn = null;
    for (const ev of ['visibilitychange', 'pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart']) (ev === 'visibilitychange' ? document : window).removeEventListener(ev, back, opts);
    // after the input that woke the app has been counted (motionRest listens in the same capture phase)
    if (f) setTimeout(f, 0);
  };
  for (const ev of ['visibilitychange', 'pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart']) (ev === 'visibilitychange' ? document : window).addEventListener(ev, back, opts);
}
if (typeof window !== 'undefined') window.addEventListener('keydown', () => (lastKeyAt = performance.now()), { capture: true, passive: true });


/** reduced motion, from the system or from Settings > Motion: the banner doesn't move by itself */
const stillPlease = () => document.documentElement.dataset.fx === 'off' || (typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches);

export function Hero({ items, kicker, focusKey = 'HERO' }: { items: TitleSummary[]; kicker?: string; focusKey?: string }) {
  const [i, setI] = useState(0);
  const [pp] = useState(portraitPhone);
  const [prev, setPrev] = useState<number | null>(null);
  const [preview, setPreview] = useState(false);
  // the preview layer stays mounted (for its fade-out) once it has started for this title
  const [pvFor, setPvFor] = useState<string | null>(null);
  const pvForRef = useRef<string | null>(null);
  pvForRef.current = pvFor;
  const [playing, setPlaying] = useState(false);
  const nav = useNavigate();
  const { source, toast, settings, bump } = useApp();
  const { sound, toggle: toggleSound, onBlocked: soundBlocked, volume: pvVolume, setVolume: setPvVolume } = usePreviewSound(pvFor);
  const root = useRef<HTMLElement>(null);
  const art = useRef<HTMLDivElement>(null);
  const previewTimer = useRef<ReturnType<typeof setTimeout>>();
  /** this hero is (mostly) on screen */
  const onScreen = useRef(true);
  const pvStartedAt = useRef(0);
  /** the remote's highlight rests on the row under the banner, the banner still filling the screen: the trailer plays, without sound */
  const [under, setUnder] = useState(false);
  const n = items.length;
  // the list can change under the banner (the Home data refreshes, a title leaves): the banner stays on the title it shows,
  // wherever that title now sits, and an index past the end can't empty the banner (followIndex). Adjusted during render, so no
  // frame ever shows another title's picture or logo under this one's buttons (Edison, 12 Dec 2026: "the banner sometimes glitches
  // on what it shows")
  const idsKey = items.map((x) => x.id).join('|');
  const shownIds = useRef(idsKey);
  const shownId = useRef<string | undefined>(items[i]?.id);
  if (shownIds.current !== idsKey) {
    const at = followIndex(shownId.current, items, i);
    shownIds.current = idsKey;
    if (at !== i) setI(at);
    if (prev !== null) setPrev(null);
  }
  shownId.current = items[Math.min(i, Math.max(0, n - 1))]?.id;
  const go = (d: number) => {
    setPreview(false);
    setPvFor(null);
    setPrev(i);
    setI((x) => (x + d + n) % n);
  };

  // phones: drag the big card sideways — it follows the finger, the neighbouring title slides in behind it, and it settles
  // on release (far or fast enough → next / previous title; otherwise it springs back). Vertical drags still scroll the
  // page (touch-action: pan-y); the pointer is captured only once the drag is clearly horizontal.
  const [peek, setPeek] = useState<number | null>(null);
  const [slide, setSlide] = useState<'l' | 'r' | null>(null);
  const drag = useRef<{ x: number; y: number; t: number; locked: boolean; dir: number } | null>(null);
  const draggedAt = useRef(-1e9); // not 0: that is the page's own start, and a click in its first 350 ms was taken for the end of a swipe
  const setDrag = (px: number) => root.current?.style.setProperty('--hero-drag', `${px}px`);
  const swipeHandlers = {
    onPointerDown: (e: React.PointerEvent) => {
      if (e.pointerType !== 'mouse') lastKeyAt = performance.now(); // a finger on the banner: it doesn't move on by itself under it
      drag.current = e.pointerType === 'mouse' || n < 2 ? null : { x: e.clientX, y: e.clientY, t: performance.now(), locked: false, dir: 0 };
    },
    onPointerMove: (e: React.PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      const dx = e.clientX - d.x;
      const dy = e.clientY - d.y;
      if (!d.locked) {
        if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) return void (drag.current = null); // a scroll
        if (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
        d.locked = true;
        try {
          root.current?.setPointerCapture(e.pointerId);
        } catch {
          /* the pointer is already gone */
        }
        lastKeyAt = performance.now() + 6000; // a person is driving: no auto-rotation for a while
        setPreview(false);
        root.current?.classList.remove('settling');
      }
      setDrag(dx);
      const dir = dx < 0 ? 1 : -1;
      if (dir !== d.dir) {
        d.dir = dir;
        root.current?.style.setProperty('--hero-dir', String(dir));
        setPeek((i + dir + n) % n);
      }
    },
    onPointerUp: (e: React.PointerEvent) => {
      const d = drag.current;
      drag.current = null;
      if (!d?.locked) return;
      draggedAt.current = performance.now();
      const dx = e.clientX - d.x;
      const w = root.current?.clientWidth ?? 400;
      const fast = Math.abs(dx) / Math.max(1, performance.now() - d.t) > 0.5 && Math.abs(dx) > 32;
      root.current?.classList.add('settling');
      if (Math.abs(dx) > Math.min(110, w * 0.22) || fast) {
        setSlide(dx < 0 ? 'l' : 'r');
        go(dx < 0 ? 1 : -1);
        setDrag(0);
        setTimeout(() => (setSlide(null), setPeek(null)), 420);
      } else {
        setDrag(0); // springs back
        setTimeout(() => setPeek(null), 260);
      }
    },
    onPointerCancel: () => {
      if (drag.current?.locked) (root.current?.classList.add('settling'), setDrag(0), setTimeout(() => setPeek(null), 260));
      drag.current = null;
    },
    // the finger that dragged must not also press a button under it
    onClickCapture: (e: React.MouseEvent) => {
      if (performance.now() - draggedAt.current < 350) (e.stopPropagation(), e.preventDefault());
    },
  };

  // rotate only when visible and the remote has been idle: a full-screen crossfade mid-navigation costs a big repaint.
  // Edison (11 Dec 2026): "the top banners ... dont look like they [auto scroll] anymore". Two holds had grown into a stop:
  //  - a playing preview held the slide for its whole clip (~60 s, now that previews really play), so the banner sat on one title;
  //    a preview now keeps its slide for HERO_PREVIEW_HOLD_MS, then the next title comes;
  //  - focus resting on the hero's own buttons (where a TV starts) blocked rotation for good; now only recent use of the remote does
  //    (HERO_FOCUS_IDLE_MS), and OK right after a change is ignored so it can't start the title that just slid away (9 Dec, Fire TV).
  const rotatedAt = useRef(-1e9);
  const shownAt = useRef(0);
  useEffect(() => void (shownAt.current = performance.now()), [i]);
  useEffect(() => {
    // (nor with reduced motion on: the dots, a swipe and Right still change it)
    if (n < 2 || !settings.autoplayPreviews || stillPlease()) return;
    const t = setInterval(() => {
      const now = performance.now();
      if (now - shownAt.current < HERO_SLIDE_MS) return;
      const pvAge = now - pvStartedAt.current;
      const previewing = (playing || preview) && pvAge < HERO_PREVIEW_HOLD_MS;
      // the D-pad ring (engine focus) counts, not only DOM focus: a TV web view's DOM focus can lag or be lost
      const focusOnHero = !!document.activeElement?.closest?.('.hero') || !!root.current?.querySelector('[data-focused="true"]');
      const idle = now - lastKeyAt > (focusOnHero ? HERO_FOCUS_IDLE_MS : 4000);
      if (!previewing && !document.hidden && heroVisible && idle && !unattended(now)) {
        rotatedAt.current = now;
        go(1);
      }
    }, 3000);
    return () => clearInterval(t);
  });
  /** OK / click on a hero button within a moment of a rotation: ignored (the person meant the title that just slid away) */
  const justRotated = () => performance.now() - rotatedAt.current < 900;

  // the next slide's picture and logo are fetched and decoded while this one shows, so a rotation brings both in the same frame
  // (the logo used to pop in after the backdrop). Only once this slide has settled; one backdrop and one logo, kept by art/reveal.ts.
  // Fast mode's banner stays put: only for a person who has started to go through it
  useEffect(() => {
    if (n < 2 || (i === 0 && fastMode())) return;
    let on = true;
    const tm = setTimeout(() => afterLead(() => {
      if (!on) return;
      const nx = items[(i + 1) % n];
      const cur = art.current?.querySelector<HTMLImageElement>('.hero-img.in');
      const bd = artRaw(heroArt(nx, pp));
      if (bd && cur && bd.includes('/api/img?')) warmPicture(sizedUrl(bd, measureWidth(cur)));
      const lg = artRaw(nx?.logo);
      if (lg && lg.includes('/api/img?')) warmPicture(sizedUrl(lg, logoWidth.hero || measureWidth(null, 560)));
    }), 3000);
    return () => ((on = false), clearTimeout(tm));
  }, [i, n]); // eslint-disable-line react-hooks/exhaustive-deps

  // visibility + parallax: the backdrop moves at half the scroll speed (one transform write per frame)
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    let io: IntersectionObserver | null = null;
    let offscreen = false;
    let parkedAt = -1;
    if (typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver(
        ([e]) => {
          heroVisible = e.intersectionRatio > 0.5;
          offscreen = e.intersectionRatio === 0;
          // round 11: the preview pauses (fades out) once the hero is mostly scrolled away, and comes back after you return
          const was = onScreen.current;
          onScreen.current = e.intersectionRatio >= 0.25;
          if (was && !onScreen.current) pvAway.current();
          else if (!was && onScreen.current) pvBack.current();
          if (!offscreen) parkedAt = -1;
          // the Ken Burns drift stops once the hero is scrolled out of view (nothing to see, still a layer to composite)
          el.classList.toggle('offscreen', offscreen);
        },
        { threshold: [0, 0.5, 1] },
      );
      io.observe(el);
    }
    let raf = 0;
    // where the engine has scroll-driven animations (Chromium 115+: the Fire TV / Android TV WebView, desktop Chrome / Edge) the parallax is
    // pure CSS (apple.css, html.sd-parallax): the compositor moves the backdrop in the same frame as the scroll, with no scroll listener, no
    // rAF and no style write on the main thread (the JS path below lagged the page by a frame and restyled the hero on every scrolled frame)
    // a 4K TV box (glass-baked): no parallax. A picture that slides against its own page makes the engine redraw the whole 4K banner on every
    // scrolled frame, twice to five times the cost of the scroll itself (22 Dec 2026: the lag moving around Home on the Zidoo)
    if (fastMode()) return () => io?.disconnect();
    if (bakedGlass() || scrollDrivenParallax()) return () => io?.disconnect();
    // round 6: once the hero is out of view (and its backdrop parked at the last position) scrolling the rows no longer
    // costs a rAF callback + style write per frame (≈ 1.4 per D-pad press in the key-latency trace)
    const onScroll = () => {
      if (raf || (offscreen && parkedAt >= 0)) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const y = Math.min(window.scrollY, 1200);
        if (art.current) art.current.style.transform = y ? `translate3d(0, ${(y * 0.5).toFixed(1)}px, 0)` : '';
        if (offscreen) parkedAt = y;
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      io?.disconnect();
      window.removeEventListener('scroll', onScroll);
      cancelAnimationFrame(raf);
    };
  }, []);

  // the text shade follows this slide's picture (components/useArtShade.ts)
  useArtShade(root, '.hero-img.in', () => root.current?.querySelector('.hero-content'), `${items[i]?.id}|${pp}`);

  // round 11: the preview starts on its own 1.8 s after the hero shows (no focus dwell needed), unless focus is down in
  // the rows; hover / focus coming back restarts it after 1.2 s
  const t = items[i];
  const listed = useListed(t);
  const tRef = useRef(t);
  tRef.current = t;
  const previewRef = useRef(preview);
  previewRef.current = preview;
  const schedule = (ms: number, byPointer = false) => {
    clearTimeout(previewTimer.current);
    previewTimer.current = undefined;
    if (!tRef.current || !previewsAllowed(settings.autoplayPreviews)) return;
    // a hidden tab or an unattended screen starts nothing: it waits for the tab to come back / the next input instead of asking the
    // server every 1.5 s (a desktop tab left open asked ~110 times a minute)
    if (document.hidden || unattended()) return void waitForAttention(() => schedule(HERO_RETURN_MS, byPointer));
    // the decision (server clip ready? NAS trailer?) and the server's pre-buffer while the delay runs; off screen: only once it is back
    if (onScreen.current) prefetchPreview(source, tRef.current, true);
    const run = () => {
      previewTimer.current = undefined;
      // the picture under it is still coming in: a trailer now would take half the line from it (a phone away from home, 31 Dec 2026)
      if (leading()) return void (previewTimer.current = setTimeout(run, 300));
      // the remote is moving right now: a trailer's first frames (player, decoder, a full-screen layer) would land in the middle of the move
      const quiet = performance.now() - movedAt;
      if (quiet < KEYS_QUIET_MS) return void schedule(KEYS_QUIET_MS - quiet + 50, byPointer);
      const cur = tRef.current;
      // only a D-pad / keyboard user's focus down in the rows holds the preview back; a stale highlight left on a tile (touch, mouse) must not
      const at = placeOf(document.querySelector('[data-focused="true"]'));
      const focusElsewhere = at === 'rows' && document.documentElement.classList.contains('kbd');
      if (!cur) return;
      // not on screen / tab hidden right now: look again shortly, so a slide that came up meanwhile still gets its preview
      if (document.hidden || unattended()) return void schedule(0, byPointer);
      if (!onScreen.current) return void schedule(1500, byPointer);
      if (focusElsewhere && !byPointer) return;
      pvStartedAt.current = performance.now();
      setUnder(at === 'under' && document.documentElement.classList.contains('kbd'));
      setPvFor(cur.id);
      setPreview(true);
    };
    previewTimer.current = setTimeout(run, ms);
  };
  // focus on the top bar / search capsule is still "looking at the hero": the preview keeps playing there; only the rows hold it back
  const onBar = (el: Element | null) => !!el?.closest?.('[data-testid="tabbar"], .hero-top');
  // where the highlight is (heroRules.ts, rule 8). A row that fits under the banner is reached without the page moving, so the banner is
  // still what the person looks at. A title card has a preview of its own (one trailer at a time), and a menu or sheet covers the banner
  const placeOf = (el: Element | null): HighlightPlace =>
    highlightPlace({
      none: !el,
      banner: !!el && (!!root.current?.contains(el) || onBar(el)),
      pageAtTop: window.scrollY <= PAGE_TOP_PX,
      inPage: !!el && !!root.current?.parentElement?.contains(el),
      titleCard: !!el?.closest('.card'),
    });
  const pvAway = useRef(() => undefined as void);
  const pvBack = useRef(() => undefined as void);
  pvAway.current = () => {
    clearTimeout(previewTimer.current);
    previewTimer.current = undefined;
    setPreview(false);
  };
  pvBack.current = () => {
    if (!previewRef.current) schedule(HERO_RETURN_MS);
  };
  useEffect(() => {
    // a new title (rotation, swipe, Right on More info): the old title's preview ends and the new one starts from scratch, so what
    // plays always belongs to the Play button on screen (a stale "playing" flag used to stop the new one from ever starting)
    setPreview(false);
    setPlaying(false);
    schedule(HERO_DELAY_MS);
    return () => clearTimeout(previewTimer.current);
  }, [t?.id, settings.autoplayPreviews]); // eslint-disable-line react-hooks/exhaustive-deps
  // the mouse over the hero counts as attention (web): back after 1.2 s
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const enter = () => !previewRef.current && !previewTimer.current && schedule(HERO_RETURN_MS, true);
    el.addEventListener('pointerenter', enter);
    return () => el.removeEventListener('pointerenter', enter);
  }); // eslint-disable-line react-hooks/exhaustive-deps
  const startPreviewTimer = () => {
    // focus is (back) in the hero: the drift resumes (the keydown check below only parks it)
    root.current?.classList.remove('idle');
    if ((previewRef.current && pvForRef.current === tRef.current?.id) || previewTimer.current) return;
    schedule(HERO_RETURN_MS);
  };
  useEffect(() => {
    // after a key: if focus left the banner, pause the drift; if the banner is no longer what is looked at, drop the preview. Once parked
    // ('idle') further down the page nothing to do per key: coming back is handled by the hero buttons' onFocused (startPreviewTimer)
    const look = (moved: boolean) => {
      if (root.current?.classList.contains('idle') && window.scrollY > PAGE_TOP_PX && !previewRef.current && !previewTimer.current) return;
      requestAnimationFrame(() => {
        const focused = document.querySelector('[data-focused="true"]');
        if (moved && !focused) return;
        const at = focused ? placeOf(focused) : 'rows';
        // the Ken Burns drift pauses while you're in the rows: glass over a moving backdrop would be re-blurred every frame
        root.current?.classList.toggle('idle', at !== 'banner');
        setUnder(at === 'under');
        if (at === 'rows') {
          clearTimeout(previewTimer.current);
          previewTimer.current = undefined;
          setPreview(false);
        } else if (at === 'under' && !previewRef.current && !previewTimer.current) pvBack.current();
      });
    };
    const onKey = () => look(false);
    // on a busy device the cursor lands more than a frame after the key: the look above still saw it in the hero, and the preview (with
    // its sound) played on under the rows until the next key. So look again when the cursor lands (not after a click or a touch).
    const kbd = () => document.documentElement.classList.contains('kbd');
    const onLand = () => kbd() && look(true);
    // the page leaves its top, or is back at it, after the cursor has landed
    let top = window.scrollY <= PAGE_TOP_PX;
    const onScroll = () => {
      const now = window.scrollY <= PAGE_TOP_PX;
      if (now === top) return;
      top = now;
      if (kbd()) look(true);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, { passive: true });
    document.addEventListener('focusin', onLand);
    return () => (window.removeEventListener('keydown', onKey), window.removeEventListener('scroll', onScroll), document.removeEventListener('focusin', onLand), clearTimeout(previewTimer.current));
  }, []);

  // the sound toggle leaves with the preview: focus steps back to "More info"
  useEffect(() => {
    if (!playing && getCurrentFocusKey() === `${focusKey}-sound`) setFocus(`${focusKey}-info`);
  }, [playing, focusKey]);

  // hints of colour: the banner title's hue lights the glow, and the glass rims (fx/titleHue)
  const hue = useArtHue(titleColourArt(t)); // the title's one colour picture, also on a phone's poster hero
  if (!n || !t) return null;
  const cta = playCta({ progress: t.user?.progress, played: t.user?.played, runtimeSec: (t.runtimeMin ?? 0) * 60 });
  const gateLabelNow = gateLabel(t);
  const gate = { label: gateLabelNow, props: gateProps(gateLabelNow, toast) };
  // caught up on this show: the button says when the next episode comes, and opens the show page (Edison, 30 Dec 2026)
  const waits = gate.label ? '' : comingEpisode(t.nextOut);
  const playLabel = isPlayable(t.availability) ? cta.label : t.availability.state === 'ondemand' ? 'Play' : 'Play when ready';
  const meta = [t.year || null, t.genres.slice(0, 2).join(' · ') || null, t.cert ?? null].filter(Boolean).join(' · ');
  // Up from the hero: with the top bar present the central router picks the nearest row above (rects are measured live
  // per press and rapid presses scroll instantly); the TV Search-capsule case stays special
  const upToTabs = (dir: string) => {
    if (dir !== 'up') return true;
    const bar = document.querySelector('[data-testid="tabbar"] .tabbar');
    if (!bar || !bar.getClientRects().length || getComputedStyle(bar).visibility === 'hidden') {
      // TV (no top bar): Up goes to the Search capsule above the hero
      if (document.documentElement.classList.contains('layout-tv') && focusKey === 'HERO') {
        setFocus('HERO-search');
        return false;
      }
      return true;
    }
    // top bar present: the geometric router (nav/dpad.ts) picks the nearest row above (a find bar, else the tab bar)
    return true;
  };
  const nextOnRight = (dir: string) => {
    if (dir === 'right' && n > 1) {
      go(1);
      return false;
    }
    return true;
  };
  return (
    // The focus region is only the text/buttons block: the rows below rise into the hero's bottom scrim, and
    // spatial navigation measures regions, so a full-height region would make Down skip the first row.
    <section className={`hero${hue != null ? ' hue-on' : ''}`} style={hueVars(hue)} {...swipeHandlers} data-row="" data-top="" data-testid="hero" aria-label={kicker ?? 'Featured'} ref={root} data-rotated={prev !== null ? '' : undefined} data-slide={slide ?? undefined}>
      {/* the art's fade-out (its mask) and the scrims stay on .hero-art, fixed to the banner's box; only the pictures inside .hero-pan move
          with the parallax. The pan used to be .hero-art itself, so scrolling slid the faded bottom out of the banner and its
          lower edge became a hard line (Edison, 15 Dec 2026: "when we scroll down the banner bottom is a flat edge") */}
      <div className={pp ? 'hero-art hero-poster' : 'hero-art'} aria-hidden="true" data-testid="hero-art" style={focalVars(heroArt(t, pp))}>
        <div className="hero-pan" ref={art}>
        {prev !== null && prev !== i && <Art key={`p${items[prev]?.id}`} image={heroArt(items[prev], pp)} className="hero-img out" eager />}
        {peek !== null && peek !== i && <Art key={`k${items[peek]?.id}`} image={heroArt(items[peek], pp)} className="hero-img peek" eager />}
        <Art key={t.id} image={heroArt(t, pp)} className={`hero-img in kenburns${prev === null && !slide ? ' h1st' : ''}`} eager fb={pp ? 'poster' : 'backdrop'} />
        {pvFor === t.id && <TrailerPreview key={`v${t.id}`} t={t} active={preview} sound={sound && !under} volume={pvVolume} onSoundBlocked={soundBlocked} onPlaying={setPlaying} onActivate={() => (noteTitle(t), nav(titlePath(t)))} className="hero-preview" testId="hero-preview" />}
        </div>
        <div className="scrim-left" />
        <div className="scrim-bottom" />
      </div>
      <FocusSection focusKey={focusKey} className="hero-content" key={`c${t.id}`}>
        {t.logo ? (
          <h1 className="hero-logo">
            <Art image={t.logo} alt={t.title} eager w={560} fb="text" />
          </h1>
        ) : (
          <h1 className="hero-title">{t.title}</h1>
        )}
        <div className="hero-meta">
          {!gate.label && <AvailabilityMark a={shownAvailability(t)} />}
          {meta && <span>{meta}</span>}
        </div>
        {t.overview && <p className="hero-overview">{t.overview}</p>}
        <div className="hero-actions">
          <MetalPill><Focusable className={`btn btn-capsule${waits ? ' btn-waits' : ''}`} focusKey={`${focusKey}-play`} onEnter={() => !justRotated() && (waits ? (noteTitle(t), nav(titlePath(t))) : nav(playPath(t)))} {...gate.props} onFocused={startPreviewTimer} onArrow={upToTabs} testId="hero-play">
            {gate.label ? comingBadge(t) : waits || (<><PlayWheel cta={cta} size={26} /> {playLabel}</>)}
          </Focusable></MetalPill>
          <Focusable
            className="btn btn-circle"
            focusKey={`${focusKey}-list`}
            label={listed ? 'Remove from My List' : 'Add to My List'}
            onFocused={startPreviewTimer}
            onArrow={upToTabs}
            testId="hero-list"
            onEnter={async () => {
              try {
                await toggleMyList(source, t, !listed);
              } catch (e) {
                return toast(`Couldn’t update My List — ${(e as Error).message || 'try again'}`, 'err');
              }
              bump();
              toast(listed ? `Removed ${t.title} from My List` : `Added ${t.title} to My List`, 'ok');
            }}
          >
            <Icon name={listed ? 'check' : 'plus'} size={24} />
          </Focusable>
          <Focusable className="btn btn-circle" focusKey={`${focusKey}-info`} label="More info" onEnter={() => !justRotated() && (noteTitle(t), nav(titlePath(t)))} onPress={() => pressPrefetch(source, t.kind, t.id, t)} onFocused={startPreviewTimer} onArrow={(d) => upToTabs(d) && (playing || nextOnRight(d))} testId="hero-info">
            <Icon name="info" size={22} />
          </Focusable>
          {playing && (
            <VolumeControl
              testId="hero-volume"
              buttonTestId="hero-sound"
              className="hero-sound"
              focusKey={`${focusKey}-sound`}
              labels={['Mute preview', 'Unmute preview']}
              value={pvVolume}
              muted={!sound}
              onToggleMute={toggleSound}
              onChange={setPvVolume}
              onArrowOut={(d) => upToTabs(d) && nextOnRight(d)}
            />
          )}
        </div>
      </FocusSection>
      {n > 1 && (
        <div className="hero-dots" role="tablist" aria-label="Featured titles">
          {items.map((x, k) => (
            <button key={x.id} role="tab" aria-selected={k === i} aria-label={x.title} className={k === i ? 'on' : ''} onClick={() => go(k - i)} />
          ))}
        </div>
      )}
    </section>
  );
}
