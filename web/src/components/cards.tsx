import { SlideRow } from './SlideRow';
import React, { memo, startTransition, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { titleColourArt, useArtHue } from '../fx/titleHue';
import { soonLabel } from '../../../shared/facts';
import { providerBadge } from '../../../shared/catalog/merge';
import { serviceById } from '../../../shared/catalog/services';
import { flipFrom } from '../nav/flip';
import { pointerLeave, pointerTilt } from '../nav/focusfx';
import { focusBackdrop } from './PageBackdrop';
import { dwellPrefetch, pressPrefetch } from '../data/prefetch';
import { noteTitle } from '../data/pages';
import { tileDwell, tilePointerLeave } from './Preview';
import { useNavigate } from 'react-router-dom';
import { playCta } from '../../../shared/resume';
import type { Episode, Genre, ImageRef, Row, RowItem, TitleSummary } from '../../../shared/types';
import { imageUrl, proc, typeStyleFor } from '../art/procedural';
import { registerRow } from '../art/rowPrefetch';
import { flushSync } from 'react-dom';
import { Focusable, FocusSection, registerPlaceholder } from '../nav/spatial';
import { useSubtiles } from './useSubtiles';
import { openFor, shakeTile } from './subtileStore';
import { applyRemembered, arrivingAtTop, usePageState } from '../nav/restore';
import { Art, AvailabilityMark, posterMarkShown, shownAvailability, EmptyState, ProgressBar } from './ui';
import { useApp } from '../app/context';
import { comingBadge, isUnreleased } from '../../../shared/release-gate';
import { ComingBadge, gateProps } from './UnreleasedNote';
import { useListManage } from './listManage';
import { playId } from '../../../shared/cut-id';

export const titlePath = (t: Pick<TitleSummary, 'kind' | 'id'>) => `/title/${t.kind}/${encodeURIComponent(t.id)}`;
/** a tile opens straight into playback when the title is on the NAS (the player offers Resume / Start over itself); anything else opens its page */
// a film that is ready starts playing; a show opens its page (seasons, episodes, "you might like" all land there, never mid-series)
/** a poster / cover card opens the title's page (never starts playing); only Continue Watching / Up Next cards and the Play buttons play */
const openPath = (t: Pick<TitleSummary, 'kind' | 'id' | 'availability'>) => titlePath(t);
export const playPath = (t: Pick<TitleSummary, 'id' | 'tmdbId' | 'cut'>, episodeId?: string, opts: { restart?: boolean; lane?: 'now' | 'best' } = {}) => {
  const q = new URLSearchParams();
  if (episodeId) q.set('episode', episodeId);
  if (opts.restart) q.set('restart', '1');
  if (opts.lane === 'best') q.set('lane', 'best');
  const s = q.toString();
  return `/play/${encodeURIComponent(playId(t))}${s ? `?${s}` : ''}`;
};

/** Service chip text for a card corner ("MAX"): the service it is most popular on. */
function serviceChip(t: TitleSummary): string | undefined {
  const id = t.providers?.[0];
  return id ? serviceById(id)?.chip : undefined;
}

/**
 * The layered artwork of a focusable card (focus engine): lift wrapper (scale + lift + shadow) → idle wobble →
 * tilt (3D, from --rx/--ry) → artwork layer and title/logo layer that parallax against the tilt, plus the sheen.
 * A placeholder poster (no picture, or one that failed) is a quiet gradient (no text in the art itself) with the title as ONE layer on it; the caption under it then leaves its title out (.fx-lift.ph + .card-meta, apple.css) -- it used to be printed three times (in the art, as a layer, in the caption). On a TV only the focused poster has a caption, so the layer is what names the others.
 */
export function FxArt({ image, title, logo, variant, w, children }: { image: ImageRef; title?: string; logo?: ImageRef; variant: 'poster' | 'land'; w: number; children?: ReactNode }) {
  // a poster with no picture (none given, or the picture failed to load) is a placeholder
  const [failed, setFailed] = useState(false);
  const placeholder = variant === 'poster' && !!title && ((image.kind === 'proc' && image.variant === 'poster') || failed);
  const art: ImageRef = image.kind === 'proc' && image.variant === 'poster' ? { ...image, variant: 'cover' } : image;
  return (
    <div className={`fx-lift${placeholder ? ' ph' : ''}`}>
      <div className="fx-shadow" aria-hidden="true" />
      <div className="fx-breathe">
        <div className={`fx-tilt card-art ${variant === 'poster' ? 'poster' : 'land'}`}>
          <div className="fx-art">
            <Art image={art} alt="" w={w} fb={variant === "poster" ? "cover" : "still"} onFallback={variant === 'poster' ? setFailed : undefined} />
          </div>
          {placeholder && (
            <div className={`fx-logo poster-type pt-${typeStyleFor(image.kind === 'proc' ? image.seed : title!)}`} aria-hidden="true">
              <span>{title}</span>
            </div>
          )}
          {!placeholder && logo && (
            <div className="fx-logo land-logo" aria-hidden="true">
              <Art image={logo} alt="" w={240} fb="none" />
            </div>
          )}
          {children}
          <div className="fx-sheen" aria-hidden="true" />
          <div className="fx-edge" aria-hidden="true" />
        </div>
      </div>
    </div>
  );
}

export function PosterCard({ t, focusKey, caption, onOpen, onFocused, managing, onManageRemove }: { t: TitleSummary; focusKey?: string; caption?: string; onOpen?: () => void; onFocused?: () => void; /** zk-manage: the row is in remove mode (OK removes the title from the list) */ managing?: boolean; onManageRemove?: (t: TitleSummary) => void }) {
  const nav = useNavigate();
  const { source } = useApp();
  const ref = useRef<HTMLDivElement>(null);
  const chip = serviceChip(t);
  const avail = shownAvailability(t);
  const posterCta = playCta({ progress: t.user?.progress, played: t.user?.played, runtimeSec: (t.runtimeMin ?? 0) * 60 });
  const hold = useSubtiles('poster', { t, onRemove: onManageRemove ? () => onManageRemove(t) : undefined, removeLabel: 'Remove from Recently played' }, t.title);
  return (
    <Focusable
      as="div"
      focusKey={focusKey}
      extraProps={managing ? undefined : hold}
      className={`card poster-card fx${posterCta.kind === 'resume' ? ' poster-resuming' : ''}${managing ? ' is-managing' : ''}`}
      onEnter={
        managing && onManageRemove ? () => onManageRemove(t) : onOpen ??
        (() => {
          noteTitle(t);
          flipFrom(ref.current?.parentElement ?? null);
          nav(openPath(t));
        })
      }
      onPress={() => pressPrefetch(source, t.kind, t.id, t)}
      onFocused={() => {
        noteTitle(t);
        dwellPrefetch(source, t.kind, t.id);
        focusBackdrop(t.backdrop);
        tileDwell(ref.current?.parentElement ?? null, t, true);
        onFocused?.();
      }}
      onPointerMove={(e) => (pointerTilt(e), tileDwell(ref.current?.parentElement ?? null, t))}
      onPointerLeave={(e) => (pointerLeave(e), tilePointerLeave())}
      label={managing ? `Remove ${t.title}` : `${t.title}${t.year ? `, ${t.year}` : ''}`}
      testId={`card-${t.id}`}
    >
      <FxArt image={t.poster} title={t.title} variant="poster" w={220}>
        {managing && <span className="card-x" aria-hidden="true" data-testid="card-x"><svg viewBox="0 0 24 24" width="1em" height="1em"><path d="M7 7l10 10M17 7L7 17" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" fill="none" /></svg></span>}
        {chip && <span className="poster-chip">{chip}</span>}
        {posterMarkShown({ availability: avail, unreleased: t.unreleased }) && (
          <span className="poster-avail">
            <AvailabilityMark a={avail} compact unreleased={t.unreleased} />
          </span>
        )}
        <ComingBadge x={t} />
        {posterCta.kind === 'resume' && (
          <>
            <HuedProgress image={titleColourArt(t)} value={t.user!.progress!} />
          </>
        )}
      </FxArt>
      <div className="card-meta" ref={ref}>
        <span className="card-title">{t.title}</span>
        <span className="card-caption">{caption ?? badgeLine(t, chip ? t.providers?.[0] : undefined)}</span>
      </div>
    </Focusable>
  );
}

/** "#3 on Netflix" / "Popular on Max · Hulu" / year · genre. What the picture already says is not said again: the day on its "Coming ..."
 *  badge, the service on its chip (`chip` = that service's id: "#3 this week") */
function badgeLine(t: TitleSummary, chip?: string): string {
  const facts = [t.year || '', t.genres[0] ?? ''].filter(Boolean).join(' · ');
  if (isUnreleased(t)) return facts;
  const rank = chip ? t.official?.[chip] : undefined;
  return soonLabel(t.releaseDate) || (rank ? `#${rank} this week` : chip && !Object.keys(t.official ?? {}).length ? facts : providerBadge(t, (id) => serviceById(id)?.label ?? id) || facts);
}

function Top10Card({ t, rank, focusKey, onFocused }: { t: TitleSummary; rank: number; focusKey?: string; onFocused?: () => void }) {
  const nav = useNavigate();
  const { source } = useApp();
  const ref = useRef<HTMLDivElement>(null);
  const hold = useSubtiles('top10', { t, rank }, t.title);
  return (
    <Focusable
      as="div"
      focusKey={focusKey}
      extraProps={hold}
      className={`card top10-card fx${rank > 9 ? ' two' : ''}`}
      onEnter={() => {
        noteTitle(t);
        flipFrom(ref.current?.parentElement ?? null);
        nav(openPath(t));
      }}
      label={`Number ${rank}: ${t.title}`}
      testId={`top10-${rank}`}
      onPress={() => pressPrefetch(source, t.kind, t.id, t)}
      onFocused={() => (noteTitle(t), dwellPrefetch(source, t.kind, t.id), focusBackdrop(t.backdrop), tileDwell(ref.current?.parentElement ?? null, t, true), onFocused?.())}
      onPointerMove={(e) => (pointerTilt(e), tileDwell(ref.current?.parentElement ?? null, t))}
      onPointerLeave={(e) => (pointerLeave(e), tilePointerLeave())}
    >
      <span className="top10-num" aria-hidden="true" data-n={rank}>
        {rank}
      </span>
      <FxArt image={t.poster} title={t.title} variant="poster" w={220}>
        <ComingBadge x={t} />
      </FxArt>
      <div className="card-meta" ref={ref}>
        <span className="card-title">{t.title}</span>
        <span className="card-caption">{badgeLine(t)}</span>
      </div>
    </Focusable>
  );
}

function LandscapeCard({ item, focusKey, removable, onRemoved, onFocused, testPrefix = 'continue', managing, onManageRemove }: { item: RowItem; focusKey?: string; removable?: boolean; onRemoved?: () => void; onFocused?: () => void; testPrefix?: string; managing?: boolean; onManageRemove?: (t: TitleSummary) => void }) {
  const nav = useNavigate();
  const { source, toast } = useApp();
  const metaRef = useRef<HTMLDivElement>(null);
  const t = item.title;
  const ep = item.episode;
  // Continue / Up Next / collection card of something not out yet: greyed, Play explains instead of starting
  const gatedBy = isUnreleased(ep) ? ep : isUnreleased(t) ? t : undefined;
  const gate = gatedBy ? gateProps(gatedBy.unreleased!.label, toast) : {};
  const progress = ep?.user?.progress ?? t.user?.progress ?? 0;
  const runtime = (ep?.runtimeMin ?? t.runtimeMin ?? 0) * 60;
  const play = () => nav(playPath(t, ep?.id));
  // Apple TV app: "Resume · 23 min left" / "Next · S1, E4" / "Just arrived"
  const cta = playCta({ progress, played: ep?.user?.played ?? t.user?.played, runtimeSec: runtime });
  const resuming = cta.kind === 'resume';
  // the progress ledger keeps titles the NAS no longer has (Maintainerr evicted them): Play requests them again and
  // resumes at the same place
  const caption = resuming ? `Resume${cta.left ? ` · ${cta.left}` : ''}` : item.caption ?? '';
  // Hold OK / Menu / "..." : Resume, Go to show, Mark watched and (Up Next) Remove - the old Remove menu is one of the layer's lists now
  const hold = useSubtiles('continue', { t, ep, removable, onRemoved }, t.title);
  return (
    <Focusable
      as="div"
      focusKey={focusKey}
      extraProps={managing ? undefined : hold}
      className={`card land-card fx${resuming ? ' is-resuming' : ''}${managing ? ' is-managing' : ''}`}
      onEnter={managing && onManageRemove ? () => onManageRemove(t) : play}
      {...(managing ? {} : gate)}
      label={managing ? `Remove ${t.title}` : `${t.title}${ep ? `, ${item.caption}` : ''}${resuming ? `, ${Math.round(progress * 100)}% watched` : ''}`}
      testId={`${testPrefix}-${t.id}`}
      onFocused={() => (focusBackdrop(t.backdrop), dwellPrefetch(source, t.kind, t.id, 300, ep?.id), tileDwell(metaRef.current?.parentElement ?? null, t, true), onFocused?.())}
      onPointerMove={(e) => (pointerTilt(e), tileDwell(metaRef.current?.parentElement ?? null, t))}
      onPointerLeave={(e) => (pointerLeave(e), tilePointerLeave())}
    >
      <FxArt image={ep?.still ?? t.backdrop} title={t.title} logo={t.logo} variant="land" w={400}>
        <div className="land-scrim" />
        {ep && <span className="land-title" aria-hidden="true">{t.title}</span>}
        {resuming && (
          <>
            <HuedProgress image={titleColourArt(t)} value={progress} />
          </>
        )}
      </FxArt>
      <div className="card-meta" ref={metaRef}>
        <span className="card-title">{ep ? `S${ep.season}, E${ep.number} · ${ep.title}` : t.title}</span>
        <span className="card-caption">{gatedBy ? comingBadge(gatedBy) : caption}</span>
      </div>
      {managing && <span className="card-x" aria-hidden="true" data-testid="card-x"><svg viewBox="0 0 24 24" width="1em" height="1em"><path d="M7 7l10 10M17 7L7 17" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" fill="none" /></svg></span>}
      {removable && !managing && (
        <button
          className="card-more"
          aria-label={`Options for ${t.title}`}
          onClick={(e) => {
            e.stopPropagation();
            const card = e.currentTarget.closest<HTMLElement>('[data-hold]');
            const r = e.currentTarget.getBoundingClientRect();
            if (card && !openFor(card, 'menu', { l: r.left, t: r.top, w: r.width, h: r.height })) shakeTile(card);
          }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {'⋯'}
        </button>
      )}
    </Focusable>
  );
}

function EpisodeCard({ t, ep, focusKey, onEnter, onFocused }: { t: TitleSummary; ep: Episode; focusKey?: string; onEnter?: () => void; onFocused?: () => void }) {
  const nav = useNavigate();
  const { toast } = useApp();
  const gatedBy = isUnreleased(ep) ? ep : isUnreleased(t) ? t : undefined;
  const metaRef = useRef<HTMLDivElement>(null);
  const hold = useSubtiles('episode', { t, ep }, `${t.title}, ${ep.title}`);
  return (
    <Focusable
      as="div"
      focusKey={focusKey}
      extraProps={hold}
      className="card land-card episode-card"
      onEnter={onEnter ?? (() => nav(playPath(t, ep.id)))}
      {...(gatedBy ? gateProps(gatedBy.unreleased!.label, toast) : {})}
      label={`${t.title}, season ${ep.season} episode ${ep.number}, ${ep.title}`}
      testId={`ep-${ep.id}`}
      onFocused={() => (tileDwell(metaRef.current?.parentElement ?? null, t, true), onFocused?.())}
      onPointerMove={() => tileDwell(metaRef.current?.parentElement ?? null, t)}
      onPointerLeave={tilePointerLeave}
    >
      <div className="card-art land">
        <Art image={ep.still} alt="" w={380} />
        <div className="land-scrim" />
        {ep.user?.progress ? <HuedProgress image={titleColourArt(t)} value={ep.user.progress} /> : null}
      </div>
      <div className="card-meta" ref={metaRef}>
        <span className="card-title">{t.title}</span>
        <span className="card-caption">
          S{ep.season} · E{ep.number} {ep.title}
        </span>
        {gatedBy && <span className="card-caption">{comingBadge(gatedBy)}</span>}
      </div>
    </Focusable>
  );
}

export function GenreTile({ g, focusKey, onFocused }: { g: Genre; focusKey?: string; onFocused?: () => void }) {
  const nav = useNavigate();
  const hold = useSubtiles('genre', { g }, g.name);
  return (
    <Focusable as="div" focusKey={focusKey} extraProps={hold} className="card genre-tile" to={`/genre/${g.id}`} onEnter={() => nav(`/genre/${g.id}`)} label={g.name} testId={`genre-${g.id}`} onFocused={onFocused}>
      <div className="card-art land">
        <Art image={proc(g.seed, g.name, 'still')} alt="" />
        <span className="genre-name">{g.name}</span>
      </div>
    </Focusable>
  );
}

const idle = (fn: () => void) => {
  const ric = (window as unknown as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
  if (ric) ric(fn, { timeout: 400 });
  else setTimeout(fn, 50);
};

const MPoster = memo(PosterCard);
const MTop10 = memo(Top10Card);
const MLandscape = memo(LandscapeCard);
const MEpisode = memo(EpisodeCard);
const MGenre = memo(GenreTile);

/** Cards ahead of the focused one that stay mounted (spec: ±6), and rows mounted around the viewport (±1 screen). */
const CARD_AHEAD = 6;
const CARD_MIN = 8;

// a built row's real height, kept when it goes back to a placeholder (scrolled far away, or the page left for a title): the placeholder
// then holds exactly that height, so Back lands on the card that was opened (a phone placeholder was 308 px for a 243 px poster row,
// and the rows above the card were all placeholders after Back: the card ended ~290 px off)
const rowHeights = new Map<string, number>();
const rowHeightKey = (id: string) => `${typeof location === 'undefined' ? '' : location.pathname}|${id}`;
/** ...and the height of the last built row of each kind at this window size, for a row that was never built: it is as tall, so nothing under it moves when it is */
const kindHeights = new Map<string, number>();
const kindHeightKey = (layout: string) => `${typeof window === 'undefined' ? '' : `${window.innerWidth}x${window.innerHeight}`}|${layout}`;
const noteRowHeight = (id: string, layout: string, shell: HTMLElement | null) => {
  const sec = shell?.firstElementChild as HTMLElement | null;
  if (!sec || sec.hasAttribute('data-ph')) return;
  const h = sec.offsetHeight;
  if (h <= 0) return;
  rowHeights.set(rowHeightKey(id), h);
  // (a title that wraps, or stands above its note, makes that one row taller, not its kind: counted with a title of one line)
  const title = sec.querySelector<HTMLElement>('.row-head .row-title');
  const line = title ? parseFloat(getComputedStyle(title).lineHeight) : NaN;
  const wrapped = line > 0 ? Math.max(0, Math.round(title!.closest<HTMLElement>('.row-head')!.offsetHeight - line)) : 0;
  kindHeights.set(kindHeightKey(layout), h - wrapped);
};

export function RowView({ row, index, onChanged, underHero = false }: { row: Row; index: number; onChanged?: () => void; /** the rows start below a full banner (Home, Movies, Shows, a service) */ underHero?: boolean }) {
  const nav = useNavigate();
  const key = `ROW-${row.id}`;
  const ref = useRef<HTMLDivElement>(null);
  const lm = useListManage(row, onChanged);
  const [inRow, setInRow] = useState(false);
  // the first rows are there at once; under a banner, on a page just opened at its top, only the first can be in view on any screen, so the next ones
  // come right after (each row is some 120 elements, and nothing on the screen moves while the page is built; 24 Dec 2026)
  const [near, setNear] = useState(() => index < (underHero && arrivingAtTop() ? 1 : 3));
  // ...and the card shapes of the rows further down, which nobody can see yet, once the page has settled
  const [shapes, setShapes] = useState(() => index < 2 || !underHero || !arrivingAtTop());
  useEffect(() => {
    if (shapes) return;
    const t = setTimeout(() => startTransition(() => setShapes(true)), 700);
    return () => clearTimeout(t);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // the number of mounted cards is remembered with the page: Back must find the card the cursor was on (and the scroll offset it needs)
  const [limit, setLimit] = usePageState(`lim:${key}`, CARD_MIN, true);
  // the pending unmount of a row that went away (one per row): a row the D-pad builds on the spot, or one that holds the focus, cancels it
  const drop = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return setNear(true);
    // mount within one screen of the viewport; unmount only after the row has stayed away for a few seconds, so
    // moving up and down through rows never mounts/unmounts the same row on consecutive key presses.
    // Never the row that holds the focus: the observer reports a row the D-pad just built (below the screen while the scroll catches up)
    // only once it comes into view, and on a slow screen (Fire TV, a loaded runner) the 4 s timer from the row's earlier "away" fired
    // first and unmounted the focused card: the engine put the focus back on the row above and Up no longer retraced the way down
    const away = () => {
      if (el.querySelector('[data-focused="true"]')) drop.current = setTimeout(away, 4000);
      else setNear(false);
    };
    const io = new IntersectionObserver(([e]) => {
      clearTimeout(drop.current);
      // a transition: React builds the row in small slices and lets the next key press in between (a whole row of cards
      // in one task was a 100-360 ms stall at TV speed)
      if (e.isIntersecting) startTransition(() => setNear(true));
      else drop.current = setTimeout(away, 4000);
    }, { rootMargin: '100% 0px 100% 0px' });
    io.observe(el);
    // the built row's height, kept up to date while it is laid out (a hidden page measures 0 and is ignored)
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => noteRowHeight(row.id, row.layout, el));
    ro?.observe(el);
    return () => (io.disconnect(), ro?.disconnect(), clearTimeout(drop.current));
  }, []);
  const knownH = near ? undefined : rowHeights.get(rowHeightKey(row.id)) ?? kindHeights.get(kindHeightKey(row.layout));
  // a row that is not built yet still counts as a row for Up / Down: the press builds it on the spot (nav/spatial.tsx), so a held key can
  // never run past it
  const phRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = phRef.current;
    if (near || !el) return;
    return registerPlaceholder(el, () => {
      clearTimeout(drop.current); // built for a key press: an "away" from before must not take it down again
      flushSync(() => setNear(true));
    });
  }, [near]);
  const total = row.items.length + (row.genres?.length ?? 0);
  // the next-row prefetch (art/rowPrefetch.ts) reads this row's pictures while its cards are not mounted yet
  const nearRef = useRef(near);
  nearRef.current = near;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    return registerRow(el, {
      mounted: () => nearRef.current,
      urls: () => row.items.map((it) => imageUrl(row.layout === 'poster' || row.layout === 'top10' ? it.title.poster : row.layout === 'episode' ? it.episode?.still : (it.episode?.still ?? it.title.backdrop))).filter((u): u is string => !!u),
    });
  }, [row]);
  // grow in chunks so moving right re-renders the row once every few cards, not on every press
  // the mount itself is deferred to idle time (there are always ≥ CARD_AHEAD cards mounted ahead of focus), so a key
  // press never pays for mounting new cards
  const limitRef = useRef(CARD_MIN);
  limitRef.current = limit;
  const grow = useCallback((i: number) => {
    if (i + 1 + CARD_AHEAD <= limitRef.current) return;
    const next = i + 1 + CARD_AHEAD * 2;
    limitRef.current = next;
    idle(() => startTransition(() => setLimit((l) => Math.max(l, next))));
  }, []);
  // stable per-index focus callbacks keep the memoised cards from re-rendering when the row does
  const cbs = useRef(new Map<number, () => void>());
  const onFocusAt = (i: number) => {
    let f = cbs.current.get(i);
    if (!f) cbs.current.set(i, (f = () => grow(i)));
    return f;
  };
  // pointer/touch scrolling: one measurement per frame at most
  const scrollPending = useRef(false);
  const onScroll = (e: React.UIEvent<HTMLDivElement>) => {
    if (scrollPending.current) return;
    scrollPending.current = true;
    const el = e.currentTarget;
    requestAnimationFrame(() => {
      scrollPending.current = false;
      const card = el.firstElementChild as HTMLElement | null;
      if (card) grow(Math.ceil((el.scrollLeft + el.clientWidth) / (card.offsetWidth + 28)));
    });
  };
  return (
    <div ref={ref} className={`row-shell row-shell-${row.layout}`} data-row-id={row.id}>
      {!near ? (
        <section ref={phRef} data-ph="" className={`row row-${row.layout} row-placeholder`} style={knownH ? { height: knownH, minHeight: knownH, containIntrinsicSize: `auto ${knownH}px` } : undefined} aria-label={row.title} aria-busy="true" data-testid={`row-${row.id}`}>
          <div className="row-head">
            <h2 className="row-title">{row.title}</h2>
            {row.note && <span className="row-note">{row.note}</span>}
          </div>
          {/* round 10: never a bare header — card-shaped blocks at their final size until the row mounts */}
          {shapes && <SkeletonTrack layout={row.layout} />}
        </section>
      ) : (
        // a row with header buttons (Manage) is entered on its cards: the buttons take focus only once the row has it (one Up
        // from the cards), so walking Down the page never stops on them
        <FocusSection as="section" focusKey={key} className={`row row-${row.layout}`} row testId={`row-${row.id}`} ariaLabel={row.title} preferredChild={lm.controls ? `${key}-0` : undefined} onFocusWithin={lm.controls ? setInRow : undefined}>
          <div className="row-head">
            <h2 className="row-title">
              {row.seeAll ? (
                <button className="row-title-link" onClick={() => nav(row.seeAll!)} aria-label={`${row.title}, see all`}>
                  {row.title}
                  <span className="row-chev" aria-hidden="true">›</span>
                </button>
              ) : (
                row.title
              )}
            </h2>
            {row.note && <span className="row-note">{row.note}</span>}
            {lm.controls && (
              <FocusSection focusKey={`${key}-head`} className="row-head-ctl" focusable={inRow} row>
                {lm.controls}
              </FocusSection>
            )}
          </div>
          <SlideRow>
          <div ref={applyRemembered} className="row-track" onScroll={total > limit ? onScroll : undefined} style={{ ['--rise-delay' as string]: `${Math.min(index, 6) * 40}ms` }}>
            {row.layout === 'genre' && row.genres?.slice(0, limit).map((g, i) => <MGenre key={g.id} g={g} focusKey={`${key}-${i}`} onFocused={onFocusAt(i)} />)}
            {row.items.slice(0, limit).map((it, i) => {
              const fk = `${key}-${i}`;
              const f = onFocusAt(i);
              switch (row.layout) {
                case 'landscape':
                  return <MLandscape key={it.title.id + (it.episode?.id ?? '')} item={it} focusKey={fk} removable={row.removable || it.removable} onRemoved={onChanged} onFocused={f} managing={lm.managing} onManageRemove={lm.removeItem} testPrefix={row.id === 'continue' || row.id === 'upnext' ? 'continue' : row.id} />;
                case 'episode':
                  return <MEpisode key={it.episode!.id} t={it.title} ep={it.episode!} focusKey={fk} onFocused={f} />;
                case 'top10':
                  return <MTop10 key={it.title.id} t={it.title} rank={it.rank ?? i + 1} focusKey={fk} onFocused={f} />;
                default:
                  return <MPoster key={it.title.id} t={it.title} focusKey={fk} caption={it.caption} onFocused={f} managing={lm.managing} onManageRemove={row.id === 'recent' || row.id === 'ready' ? lm.removeItem : undefined} />;
              }
            })}
            {total > limit && <span className="row-more" aria-hidden="true" />}
            {/* the row's "see all" (the title is a pointer-only button): a remote reaches it as the row's last stop */}
            {row.seeAll && total <= limit && total > 0 && (
              <Focusable className="btn btn-pill row-seeall" focusKey={`${key}-all`} onEnter={() => nav(row.seeAll!)} testId={`seeall-${row.id}`} label={`${row.title}, see all`} style={{ flex: '0 0 auto', alignSelf: 'center', marginLeft: '0.5rem', marginRight: '2rem' }}>
                See all <span aria-hidden="true">›</span>
              </Focusable>
            )}
          </div>
          </SlideRow>
        </FocusSection>
      )}
    </div>
  );
}

export function TitleGrid({ items, focusPrefix = 'GRID', empty }: { items: TitleSummary[]; focusPrefix?: string; empty?: string }) {
  if (!items.length) return <EmptyState title={empty ?? 'Nothing here yet.'} scene="list" />;
  return (
    <FocusSection focusKey={focusPrefix} className="title-grid">
      {items.map((t, i) => (
        <PosterCard key={t.id} t={t} focusKey={`${focusPrefix}-${i}`} />
      ))}
    </FocusSection>
  );
}

/** card-shaped placeholders at the final card size (a row that hasn't mounted yet, a collection lane loading) */
export function SkeletonTrack({ layout, n = 8 }: { layout: string; n?: number }) {
  const land = layout !== 'poster' && layout !== 'top10';
  return (
    <div className="row-track sk-track" aria-hidden="true" data-testid="row-skeleton">
      {Array.from({ length: n }, (_, j) => (
        <div key={j} className={`card ${land ? 'land-card' : 'poster-card'}`}>
          <div className={`card-art ${land ? 'land' : 'poster'} skeleton`} />
        </div>
      ))}
    </div>
  );
}

/** a tile's progress bar in its title's own hue (hints of colour, idea 3: the same backdrop hue the loader and the title page use);
 *  the hue is read at idle and cached, so only tiles that show progress pay for it */
function HuedProgress({ image, value }: { image: ImageRef | undefined; value: number }) {
  const hue = useArtHue(image);
  return <ProgressBar value={value} className="on-art" hue={hue} />;
}
