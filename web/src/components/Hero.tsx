// Home / Movies / TV / service hero (Apple TV app): full-bleed backdrop with a slow Ken Burns drift, the title's
// logo art (TMDB logos; else the title in Jost Light), one meta line, a Play capsule + "+" circle, a small service
// badge and page dots. After 3 s of focus a muted local preview crossfades in (800 ms); pressing Down slides the hero
// up with the backdrop at half scroll speed while the rows rise over the gradient.
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { isPlayable } from '../../../shared/availability';
import type { TitleSummary } from '../../../shared/types';
import { useApp } from '../app/context';
import { noteTitle, prefetchPage } from '../data/pages';
import { Focusable, FocusSection, getCurrentFocusKey, setFocus } from '../nav/spatial';
import { badgeLine, playPath, titlePath } from './cards';
import { Icon } from './Icon';
import { Art, AvailabilityMark } from './ui';
import { previewsAllowed, TrailerPreview, usePreviewSound } from './Preview';
import { VolumeControl } from './Volume';

let heroVisible = true;
let lastKeyAt = 0;
if (typeof window !== 'undefined') window.addEventListener('keydown', () => (lastKeyAt = performance.now()), { capture: true, passive: true });


export function Hero({ items, kicker, focusKey = 'HERO' }: { items: TitleSummary[]; kicker?: string; focusKey?: string }) {
  const [i, setI] = useState(0);
  const [prev, setPrev] = useState<number | null>(null);
  const [inList, setInList] = useState<Record<string, boolean>>({});
  const [preview, setPreview] = useState(false);
  // the preview layer stays mounted (for its fade-out) once it has started for this title
  const [pvFor, setPvFor] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const nav = useNavigate();
  const { source, toast, settings } = useApp();
  const { sound, toggle: toggleSound, onBlocked: soundBlocked, volume: pvVolume, setVolume: setPvVolume } = usePreviewSound(pvFor);
  const root = useRef<HTMLElement>(null);
  const art = useRef<HTMLDivElement>(null);
  const previewTimer = useRef<ReturnType<typeof setTimeout>>();
  const n = items.length;
  const go = (d: number) => {
    setPreview(false);
    setPvFor(null);
    setPrev(i);
    setI((x) => (x + d + n) % n);
  };

  // rotate only when visible and the remote has been idle: a full-screen crossfade mid-navigation costs a big repaint
  useEffect(() => {
    if (n < 2 || !settings.autoplayPreviews) return;
    const t = setInterval(() => {
      if (!document.activeElement?.closest?.('.hero') && !document.hidden && heroVisible && performance.now() - lastKeyAt > 4000) go(1);
    }, 9000);
    return () => clearInterval(t);
  });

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
          if (!offscreen) parkedAt = -1;
          // the Ken Burns drift stops once the hero is scrolled out of view (nothing to see, still a layer to composite)
          el.classList.toggle('offscreen', offscreen);
        },
        { threshold: [0, 0.5, 1] },
      );
      io.observe(el);
    }
    let raf = 0;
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

  // muted preview after 3 s of focus on the hero; stops as soon as focus leaves it
  const t = items[i];
  const startPreviewTimer = () => {
    // focus is (back) in the hero: the drift resumes (the keydown check below only parks it)
    root.current?.classList.remove('idle');
    clearTimeout(previewTimer.current);
    // round 9: any title may preview (its trailer is looked up on activation: NAS trailer, else YouTube where allowed);
    // still ≥ 3 s of focus first (HIG: interactive video never sooner than 0.5 s; Apple waits a few seconds)
    if (!t || !previewsAllowed(settings.autoplayPreviews)) return;
    previewTimer.current = setTimeout(() => {
      if (root.current?.querySelector('[data-focused="true"]')) {
        setPvFor(t.id);
        setPreview(true);
      }
    }, 3000);
  };
  useEffect(() => {
    // after a key: if focus left the hero, pause the drift and drop the preview. Once parked ('idle') nothing to do per
    // key — coming back is handled by the hero buttons' onFocused (startPreviewTimer)
    const onKey = () =>
      !root.current?.classList.contains('idle') &&
      requestAnimationFrame(() => {
        const inHero = !!root.current?.querySelector('[data-focused="true"]');
        // the Ken Burns drift pauses while you're in the rows: glass over a moving backdrop would be re-blurred every frame
        root.current?.classList.toggle('idle', !inHero);
        if (!inHero) {
          clearTimeout(previewTimer.current);
          setPreview(false);
        }
      });
    window.addEventListener('keydown', onKey);
    return () => (window.removeEventListener('keydown', onKey), clearTimeout(previewTimer.current));
  }, []);

  // the sound toggle leaves with the preview: focus steps back to "More info"
  useEffect(() => {
    if (!playing && getCurrentFocusKey() === `${focusKey}-sound`) setFocus(`${focusKey}-info`);
  }, [playing, focusKey]);

  if (!n || !t) return null;
  const listed = inList[t.id] ?? !!t.user?.inMyList;
  const resume = t.user?.progress && t.user.progress > 0.02;
  const playLabel = isPlayable(t.availability) ? (resume ? 'Resume' : 'Play') : t.availability.state === 'ondemand' ? 'Play' : 'Play when ready';
  const chip = badgeLine(t);
  const meta = [t.year || null, t.genres.slice(0, 2).join(' · ') || null, t.cert ?? null].filter(Boolean).join(' · ');
  // Up from the hero goes to the top tab bar (web layout) at once: geometry-based navigation finds nothing above the
  // hero while the smooth scroll back to the top is still running, so quick presses were dropped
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
    setFocus('TABS');
    return false;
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
    <section className="hero" data-row="" data-top="" data-testid="hero" aria-label={kicker ?? 'Featured'} ref={root} data-rotated={prev !== null ? '' : undefined}>
      <div className="hero-art" aria-hidden="true" ref={art}>
        {prev !== null && prev !== i && <Art key={`p${items[prev]?.id}`} image={items[prev]?.backdrop} className="hero-img out" eager />}
        <Art key={t.id} image={t.backdrop} className="hero-img in kenburns" eager fb="backdrop" />
        {pvFor === t.id && <TrailerPreview key={`v${t.id}`} t={t} active={preview} sound={sound} volume={pvVolume} onSoundBlocked={soundBlocked} onPlaying={setPlaying} onActivate={() => (noteTitle(t), nav(titlePath(t)))} className="hero-preview" testId="hero-preview" />}
        <div className="scrim-left" />
        <div className="scrim-bottom" />
      </div>
      {focusKey === 'HERO' && typeof document !== 'undefined' && document.documentElement.classList.contains('layout-tv') && (
        <FocusSection focusKey="HERO-top" className="hero-top" row>
          <Focusable className="btn btn-pill hero-search" focusKey="HERO-search" onEnter={() => nav('/search')} onFocused={() => prefetchPage(source, '/search', 0)} label="Search" testId="hero-search">
            <Icon name="search" size={20} /> Search
          </Focusable>
        </FocusSection>
      )}
      <FocusSection focusKey={focusKey} className="hero-content" key={`c${t.id}`}>
        {chip && <span className="hero-chip">{chip}</span>}
        {t.logo ? (
          <h1 className="hero-logo">
            <Art image={t.logo} alt={t.title} eager w={560} fb="text" />
          </h1>
        ) : (
          <h1 className="hero-title">{t.title}</h1>
        )}
        <div className="hero-meta">
          <AvailabilityMark a={t.availability} />
          {meta && <span>{meta}</span>}
        </div>
        {t.overview && <p className="hero-overview">{t.overview}</p>}
        <div className="hero-actions">
          <Focusable className="btn btn-capsule" focusKey={`${focusKey}-play`} onEnter={() => nav(playPath(t))} onFocused={startPreviewTimer} onArrow={upToTabs} testId="hero-play">
            <Icon name="play" size={22} /> {playLabel}
          </Focusable>
          <Focusable
            className="btn btn-circle"
            focusKey={`${focusKey}-list`}
            label={listed ? 'Remove from My List' : 'Add to My List'}
            onFocused={startPreviewTimer}
            onArrow={upToTabs}
            testId="hero-list"
            onEnter={async () => {
              try {
                await source.setMyList(t, !listed);
              } catch (e) {
                return toast(`Couldn’t update My List — ${(e as Error).message || 'try again'}`, 'err');
              }
              setInList((m) => ({ ...m, [t.id]: !listed }));
              toast(listed ? `Removed ${t.title} from My List` : `Added ${t.title} to My List`, 'ok');
            }}
          >
            <Icon name={listed ? 'check' : 'plus'} size={24} />
          </Focusable>
          <Focusable className="btn btn-circle" focusKey={`${focusKey}-info`} label="More info" onEnter={() => (noteTitle(t), nav(titlePath(t)))} onFocused={startPreviewTimer} onArrow={(d) => upToTabs(d) && (playing || nextOnRight(d))} testId="hero-info">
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
