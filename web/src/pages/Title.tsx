import { SEARCH_DOWN } from '../../../shared/search-state';
import { useSearchDown } from './useSearchDown';
import { toggleMyList, useListed } from '../data/myList';
import { hueVars, titleColourArt, useArtHue } from '../fx/titleHue';
import { leavesPhrase } from '../../../shared/janitor-policy';
import { ArtWash } from '../components/ArtWash';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { handOver, holdReveal, isHeld } from '../art/reveal';
import { getTitleCached, invalidateTitle, invalidateTitles } from '../data/prefetch';
import { titlePollActive, titlePollDelayMs } from '../../../shared/prepare-budget';
import { TrailerOverlay } from '../components/TrailerOverlay';
import { titleTrailer } from '../../../shared/links';
import { PLAY_FOCUS_DWELL_MS } from '../../../shared/prewarm';
import { fastLoad, preloadHls, warmPlay } from '../player/warmup';
import { resolvePlayFocus, resolveTitleAhead } from '../data/resolve';
import { Modal } from '../components/ui';
import { TitleMenu } from '../components/TitleMenu';
import { OtherCopyRow } from '../components/OtherCopyRow';
import { CutPicker } from '../components/CutPicker';
import { asCut, cutNow } from '../data/cuts';
import { menuLangs } from '../components/titleMenuLogic';
import { originalOf } from '../../../shared/title-prefs';
import { isOut, outLabel } from '../../../shared/release';
import { comingBadge, comingEpisode, isUnreleased } from '../../../shared/release-gate';
import { gateProps, useGate } from '../components/UnreleasedNote';
import { comingLine, money, videoShelves } from '../../../shared/facts';
import { groupTitleCredits } from '../../../shared/people';
import '../styles/people.css';
import { useNavigate, useParams } from 'react-router-dom';
import { isPlayable } from '../../../shared/availability';
import { formatRuntime, playCta } from '../../../shared/resume';
import { ctaLabel, PlayWheel, useCta } from '../components/PlayCta';
import type { Credit, Episode, Rating, Season, TitleDetail, TitleExtra, TitleKind, TitleSpecials, TitleSummary, TitleVideo } from '../../../shared/types';
import { everyEpisode, pickSeasons } from '../data/specials';
import { useApp, useData } from '../app/context';
import { usePageTitle } from '../app/pageTitle';
import { whenPicturesIn } from '../app/picturesIn';
import { isTvLayout } from '../app/layout';
import { UNDO_MS } from '../data/removed';
import { useSubtiles } from '../components/useSubtiles';
import type { SubtileCtxMap } from '../components/subtileRegistry';
import { proc } from '../art/procedural';
import { FxArt, PosterCard, playPath } from '../components/cards';
import { SlideRow } from '../components/SlideRow';
/** the same play page, opening with a watch party across homes (Player: wp=1) */
const withParty = (p: string) => `${p}${p.includes('?') ? '&' : '?'}wp=1`;
/** a TV hosts from its lobby (pages/PartyTv.tsx): the QR for phones shows there, before the picture takes the screen */
const partyLobby = (t: TitleDetail, epId?: string) => {
  const ep = epId ? everyEpisode(t).find((e) => e.id === epId) : undefined;
  const q = new URLSearchParams({ play: playPath(t, epId), k: t.kind, id: t.id, n: t.title });
  if (ep) (q.set('s', String(ep.season)), q.set('e', String(ep.number)));
  return `/together/host?${q}`;
};
import { supportsDownloads } from '../downloads';
import { canDownloadProfile } from '../downloads/plan';
import { DlEpisodeButton, DlMenuRow, DlMovieButton, DlProvider, DlShowMenu } from '../downloads/TitleDownloads';
import '../styles/download.css';
import '../styles/about-sheet.css';
import '../styles/action-row.css';
import '../styles/title-facts.css';
import { titleTags } from '../../../shared/title-tags';
import { serviceById } from '../../../shared/catalog/services';
import { pointerLeave, pointerTilt } from '../nav/focusfx';
import { Icon } from '../components/Icon';
import { isTvClient } from '../art/loader';
import { artRaw, shownArt } from '../components/art';
import { Art, AvailabilityMark, Badge, ErrorNote, ProgressBar, Seal, shownAvailability, Spinner } from '../components/ui';
import { preparingHere } from '../data/store';
import { Focusable, FocusSection, setFocus, useBackHandler, useInitialFocus } from '../nav/spatial';
import { MetalPill } from '../fx/Libs';
import { prefetchPreview, previewPosition, previewsAllowed, TITLE_DELAY_MS, TrailerPreview, useFocusDwell, usePreviewSound } from '../components/Preview';
import { VolumeControl } from '../components/Volume';
import { loadPage, pageKeys, peekPage, peekTitle } from '../data/pages';
import { isOnNas } from '../../../shared/filters';
import { usePageState } from '../nav/restore';
import { fadeSwap, fadeWaiting } from '../nav/pageFade';
import { useArtShade } from '../components/useArtShade';


const LANG_CODE: Record<string, string> = { english: 'EN', spanish: 'ES', french: 'FR', german: 'DE', italian: 'IT', japanese: 'JA', korean: 'KO', mandarin: 'ZH', chinese: 'ZH', cantonese: 'ZH', portuguese: 'PT', russian: 'RU', hindi: 'HI', arabic: 'AR', dutch: 'NL', swedish: 'SV', danish: 'DA', norwegian: 'NO', finnish: 'FI', polish: 'PL', turkish: 'TR', thai: 'TH', hebrew: 'HE', greek: 'EL', czech: 'CS', ukrainian: 'UK' };
/** "EN · ES": the spoken languages as two-letter badges (first three) */
/** the "..." button the title menu opens next to */
const menuAnchor = () => document.querySelector('[data-testid="title-actions-more"]');

export function langBadge(names?: string[]): string {
  const codes = [...new Set((names ?? []).map((n) => LANG_CODE[n.trim().toLowerCase()] ?? (/^[A-Za-z]{2}$/.test(n.trim()) ? n.trim().toUpperCase() : n.trim().slice(0, 2).toUpperCase())).filter(Boolean))];
  return codes.slice(0, 3).join(' · ');
}

type Marks = Record<string, boolean>;
/** the details with those episodes' marks changed */
function marked(t: TitleDetail, marks: Marks): TitleDetail {
  if (!t.seasons || !Object.keys(marks).length) return t;
  return { ...t, seasons: t.seasons.map((s) => markedSeason(s, marks)) };
}
const markedSeason = (s: Season, marks: Marks): Season => ({ ...s, episodes: s.episodes.map((e) => (e.id in marks ? { ...e, user: { ...e.user, played: marks[e.id], progress: undefined, positionSec: undefined } } : e)) });
/** the specials last shown, by show */
const shownSpecials = new Map<string, Season>();
function keepSpecials(id: string, s?: Season): void {
  shownSpecials.delete(id);
  if (s) shownSpecials.set(id, s);
  if (shownSpecials.size > 20) shownSpecials.delete(shownSpecials.keys().next().value as string);
}
const aired = (e: Episode) => !isUnreleased(e) && (!!e.unreleased || !!e.listed || isOut(e.airDate));

export function TitlePage() {
  const { type, id } = useParams();
  const kind = (type === 'show' ? 'show' : 'movie') as TitleKind;
  const { source } = useApp();
  const { data, error, reload } = useData(() => getTitleCached(source, kind, id!), [kind, id], pageKeys.title(kind, id!));
  usePageTitle(data?.title);
  // episodes marked watched / unwatched on this page a moment ago: shown at once, until the server's own answer is in
  const [marks, setMarks] = useState<Marks>({});
  useEffect(() => setMarks({}), [data]);
  const markLocal = useCallback((m: Marks | null) => {
    if (m) {
      const s = shownSpecials.get(id!);
      if (s) shownSpecials.set(id!, markedSeason(s, m));
      return setMarks((cur) => ({ ...cur, ...m }));
    }
    invalidateTitle(kind, id!);
    reload();
  }, [kind, id, reload]);
  // "More like this" for a title that can be got (not on the NAS) is TMDB's related lists, 0.3-1.8 s cold (live, 13 Dec 2026): asked
  // beside the details instead of after them. Not when the card says it is in the library: those details switch to the Jellyfin id and
  // its own, fast, similar list (library cards carry jf- ids, so a tmdb- link with no card is almost always one that can be got).
  // TitleView's useData picks the answer up.
  useEffect(() => {
    if (!id?.startsWith('tmdb-')) return;
    const card = peekTitle(kind, id);
    const key = `more:${kind}:${id}`;
    if (!(card && isOnNas(card)) && !peekPage(key)) void loadPage(key, () => source.getMoreLikeThis(kind, id)).catch(() => undefined);
  }, [kind, id, source]);
  // a film nobody has looked up yet: its other versions join the page when they are known
  useEffect(() => {
    if (!data?.cutsPending || !source.findCuts) return;
    let on = true;
    source.findCuts(id!).then((r) => on && r.cuts && (invalidateTitle(kind, id!), reload()), () => undefined);
    return () => void (on = false);
  }, [data?.cutsPending, kind, id, source, reload]);
  // a show whose seasons' own videos the server has not read yet: the shelves fill in when they are known
  const [videos, setVideos] = useState<{ id: string; list: TitleVideo[] } | null>(null);
  useEffect(() => {
    if (!data?.videosPending || !source.titleVideos) return;
    let on = true;
    source.titleVideos(id!).then((list) => on && setVideos({ id: id!, list }), () => undefined);
    return () => void (on = false);
  }, [data?.videosPending, id, source]);
  // a show's specials: the ones here already, then the ones a search finds. Kept for the way Back, so the row that was open is there at once
  const [, drawSpecials] = useState(0);
  useEffect(() => {
    if (!data?.specialsPending || !source.titleSpecials) return;
    let on = true;
    const take = (r: TitleSpecials) => {
      if (on) (keepSpecials(id!, r.season), drawSpecials((n) => n + 1));
      return r;
    };
    source.titleSpecials(id!).then(take).then((r) => on && r.pending ? source.titleSpecials!(id!, true).then(take) : r).catch(() => undefined);
    return () => void (on = false);
  }, [data, id, source]);
  const specials = data?.specialsPending ? data.specials ?? shownSpecials.get(id!) : undefined;
  // while the title is actually being fetched (requested / preparing — never just On demand), keep the availability
  // mark live: this title only (the rest of the title cache stays), backing off 3 s → 30 s, paused while the page is
  // hidden, stopped on unmount
  // (asked for on this device a moment ago: polled too, the details in hand may be from before Play)
  const state = data && (data.cuts?.some((c) => c.availability?.state === 'preparing') ? 'preparing' : shownAvailability(data).state);
  useEffect(() => {
    if (!titlePollActive(state)) return;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      clearTimeout(timer);
      if (document.visibilityState === 'hidden') return;
      timer = setTimeout(() => {
        invalidateTitle(kind, id!);
        reload();
        attempt++;
        schedule();
      }, titlePollDelayMs(attempt));
    };
    const onVis = () => (document.visibilityState === 'hidden' ? clearTimeout(timer) : schedule());
    schedule();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [state, kind, id, reload]);
  // round 9: the hero is drawn at once from the card's summary while the details load (same layout, so nothing moves
  // when they arrive); without one (a deep link) the page waits on a plain spinner as before
  const k = `${kind}:${id}`;
  const peek = useRef<{ k: string; t?: TitleSummary; unseen?: boolean }>({ k: '' });
  if (peek.current.k !== k) peek.current = { k, t: data ? undefined : peekTitle(kind, id!) };
  if (error) return <ErrorNote error={error} retry={reload} />;
  if (!data) return peek.current.t ? <TitlePeek t={peek.current.t} /> : <Spinner />;
  // a peek nobody saw (TV: held for the full page) is not something to replace quietly: the full page comes in as a new page
  if (peek.current.t && peek.current.unseen === undefined) peek.current.unseen = typeof document !== 'undefined' && isHeld(document.querySelector('.page.title-peek'));
  return <TitleView t={marked({ ...data, ...(videos?.id === id && data.videosPending ? { videos: videos!.list } : {}), ...(specials ? { specials } : {}) }, marks)} onMark={markLocal} key={data.id} enter={!peek.current.t || !!peek.current.unseen} />;
}

/** the backdrop the peek showed for a title (its raw art URL): the full page keeps that picture underneath until its own has loaded — no blank flash between the two */
const peekedBackdrop = new Map<string, string>();

/** The title page's hero from a TitleSummary (backdrop, logo/name, meta, badges, overview) with inert action shapes. */
function TitlePeek({ t }: { t: TitleSummary }) {
  const metaBits = [t.year ? String(t.year) : '', t.genres.slice(0, 2).join(', '), t.kind === 'movie' && t.runtimeMin ? formatRuntime(t.runtimeMin) : ''].filter(Boolean);
  const onWay = !isPlayable(t.availability) && shownAvailability(t).state === 'preparing';
  const rawBd = artRaw(t.backdrop);
  if (rawBd) { peekedBackdrop.set(t.id, rawBd); if (peekedBackdrop.size > 40) peekedBackdrop.delete(peekedBackdrop.keys().next().value as string); }
  // On a TV the peek waits (unseen, within the page hold budget) for the full page: shown, it came in as a step of its own (backdrop and
  // text, then the logo, badges and buttons a moment later), 12 Dec 2026 Fire Stick. The full page then appears in one piece.
  const ref = useRef<HTMLDivElement>(null);
  const tok = useRef({});
  useLayoutEffect(() => {
    const html = document.documentElement.classList;
    // a cross-fade already keeps the old screen up until the full page is in (nav/pageFade.ts): holding the peek too only delays it
    if ((!html.contains('native-tv') && !html.contains('layout-tv')) || fadeWaiting()) return;
    holdReveal(tok.current, ref.current);
    // the full page replaces this one: still unseen, the hold carries over to the full page (it holds for its own logo and backdrop)
    return () => handOver(tok.current);
  }, []);
  return (
    <div ref={ref} className="page title-page title-peek" data-testid="title-page-peek" aria-busy="true">
      <div className="title-backdrop" aria-hidden="true">
        <Art image={t.backdrop} eager fb="backdrop" />
        <div className="scrim-left" />
        <div className="scrim-bottom" />
      </div>
      <section className="title-hero">
        {t.logo ? (
          <h1 className="title-logo">
            <Art image={t.logo} alt={t.title} eager w={600} fb="text" />
          </h1>
        ) : (
          <h1 className="title-name">{t.title}</h1>
        )}
        <TitleFactsLine t={t} bits={metaBits} said={isUnreleased(t) || (onWay && shownAvailability(t).state === 'preparing')} />
        <div className="title-actions peek-actions" aria-hidden="true">
          <span className={`btn btn-capsule btn-play-wide${isUnreleased(t) ? ' is-unavailable' : ''}`}>
            <span className="play-main">
              {onWay ? <><i className="onway-ring" /> Getting ready</> : <><Icon name="play" size={22} /> Play</>}
            </span>
          </span>
          {[0, 1, 2, 3, 4, 5, 6].map((i) => (
            <span key={i} className="btn btn-circle" />
          ))}
        </div>
        <div className="title-desc">
          <p className="title-overview">{t.overview}</p>
        </div>
        <p className="title-credits" />
      </section>
    </div>
  );
}

/**
 * The line under the title: Ready · year · genres · length, then the age rating, score and picture / sound tags. One line on every screen
 * with the room (title-facts.css); a tag that doesn't fit is left out whole, last ones first, and stays listed under "Picture and sound"
 * lower on the page. A phone and an upright tablet get two tidy lines: facts, tags.
 */
function TitleFactsLine({ t, bits, said }: { t: TitleSummary & Pick<TitleDetail, 'facts'>; bits: string[]; /** the Play button already says it ("Coming Nov 20", "Getting ready") */ said: boolean }) {
  const langs = langBadge(t.facts?.spokenLanguages);
  return (
    <div className="title-meta" data-testid="title-meta">
      <div className="tm-facts">
        {!said && <AvailabilityMark a={shownAvailability(t)} unreleased={t.unreleased} />}
        {bits.map((m) => (
          <span key={m} className={`tm-bit${m === t.genres.slice(0, 2).join(', ') ? ' tm-genres' : ''}`}>
            {m}
          </span>
        ))}
      </div>
      <div className="tm-tags">
        {t.cert && <Badge>{t.cert}</Badge>}
        {t.facts?.score ? (
          <span className="tm-score" data-testid="title-score" title={`TMDB · ${t.facts.votes?.toLocaleString('en-US') ?? ''} votes`}>
            <i aria-hidden="true">★</i>
            {t.facts.score.toFixed(1)}
          </span>
        ) : null}
        {titleTags(t.badges).map((b) => (
          <Badge key={b}>{b}</Badge>
        ))}
        {langs && <span className="badge outline" data-testid="title-langs" title={t.facts?.spokenLanguages.join(', ')}>{langs}</span>}
      </div>
    </div>
  );
}

function TitleView({ t, enter = true, onMark }: { t: TitleDetail; enter?: boolean; /** these marks changed; null = the server has them, read the page again */ onMark: (m: Marks | null) => void }) {
  // hints of colour: the title's hue lights the glow behind it, and the glass rims (fx/titleHue)
  const hue = useArtHue(titleColourArt(t));
  const nav = useNavigate();
  const { source, toast, profile, settings, bump } = useApp();
  const [sheet, setSheet] = useState(false);
  const listed = useListed(t);
  const [rating, setRating] = useState<Rating | undefined>(t.user?.rating);
  // the menu's languages: the file's real tracks, or (not on the NAS yet) only the original and yours
  const langs = menuLangs(t, originalOf(t.id), { audio: settings.defaultAudioLang, subtitle: settings.defaultSubtitleLang });
  // the selected season is remembered with the page (Back from an episode returns to the season that was open)
  const [season, setSeason] = usePageState('season', -1, true);
  const seasons = pickSeasons(t);
  const seasonShown = seasons.some((s) => s.number === season) ? season : (t.seasons?.flatMap((s) => s.episodes).find((e) => e.id === t.nextEpisodeId)?.season ?? 1);
  const more = useData(() => source.getMoreLikeThis(t.kind, t.id), [t.id], `more:${t.kind}:${t.id}`);

  const nextEp = t.seasons?.flatMap((s) => s.episodes).find((e) => e.id === t.nextEpisodeId);
  // "..." menu > More languages: what copies of this title carry (a film by name + year; a show by its name)
  const langLookup = useMemo(() => (t.kind === 'movie' ? { query: `${t.title} ${t.year ?? ''}`.trim(), kind: 'movie' as const, ...(t.year ? { year: t.year } : {}) } : { query: t.title, kind: 'tv' as const }), [t.kind, t.title, t.year]);
  // resolve-ahead: opening a title that is not on the NAS finds and verifies its release now (nothing is fetched); Play then grabs it at once
  // the line decides the picture (always away from home, at home when the film is converted): measured here, once this page's pictures are in, so Play does not wait for it
  useEffect(() => whenPicturesIn(() => void source.measureLine?.()), [source, t.id]);
  useEffect(() => { resolveTitleAhead(source, t); }, [t.id, t.nextEpisodeId, t.availability.state]); // eslint-disable-line react-hooks/exhaustive-deps
  // Edison (11 Dec 2026): visiting a page never fetches a film (no clutter on the NAS); only Play / Get does
  // the film's versions: which one Play starts (`p` = the film as that version). A page that came without them asks once
  const [cut, setCut] = usePageState('cut', '', true);
  const theCut = cutNow(t, cut);
  const p = asCut(t, theCut);
  const progress = nextEp?.user?.progress ?? (t.kind === 'movie' ? p.user?.progress : undefined);
  const playable = isPlayable(p.availability) && (!nextEp || nextEp.availability.state === 'ready');
  /** what Play would start is being fetched: the button says so and opens the waiting screen again */
  const onWay = !playable && !isUnreleased(nextEp ?? t) && (nextEp?.availability.state === 'preparing' || shownAvailability(p).state === 'preparing' || preparingHere(p.id));
  // not out yet (the title, or the episode Play would start): Play / Get / Download / versions are greyed with the reason, never a silent no-op
  const gate = useGate(isUnreleased(nextEp) ? nextEp : t);
  // nothing new can be found right now: said here, before anyone presses Play and waits
  const searchDown = useSearchDown(source, !playable && !gate.label);
  const runtimeSec = (nextEp?.runtimeMin ?? p.runtimeMin ?? 0) * 60;
  // Play / Resume / Watch again: the label, wheel and time left come from one rule (shared/resume.ts playCta)
  const cta = useCta({ progress, played: nextEp ? nextEp.user?.played : t.kind === 'movie' ? p.user?.played : undefined, runtimeSec });
  const resumable = cta.kind === 'resume';
  const playLabel = ctaLabel(cta, t.kind === 'show' && nextEp ? `S${nextEp.season} E${nextEp.number}` : '');

  // evsiu Media streams on demand: there is no "Get" / download step. Focusing a title requests nothing; a film page open 5 s starts
  // its fetch (above). Play on one that isn't on the NAS yet goes straight to the Preparing screen (the load / offload system).
  useInitialFocus('TITLE-play', [t.id]);
  // round 11: the trailer crossfades into the backdrop after 1 s with focus (or the pointer) in the hero — at once,
  // continuing from the same moment, when the page was opened from a playing preview (Netflix); leaves with focus
  const heroRef = useRef<HTMLElement>(null);
  // the text shade follows the backdrop picture (components/useArtShade.ts)
  const backdropRef = useRef<HTMLDivElement>(null);
  useArtShade(backdropRef, 'img.art', () => heroRef.current, artRaw(t.backdrop) ?? t.id);
  const handoff = useRef<{ id: string; on: boolean }>({ id: '', on: false });
  if (handoff.current.id !== t.id) handoff.current = { id: t.id, on: previewPosition(t.id, 5000) !== undefined };
  const pvAllowed = previewsAllowed(settings.autoplayPreviews);
  const dwellOn = useFocusDwell(heroRef, handoff.current.on ? 0 : TITLE_DELAY_MS, pvAllowed);
  // touch screens (phone / tablet) have no hover and no D-pad focus, so the dwell never fires there: the trailer simply starts
  // a moment after the page opens, and stops when the page scrolls the hero away or the tab is hidden (TrailerPreview)
  const [touchOn, setTouchOn] = useState(false);
  useEffect(() => {
    setTouchOn(false);
    // touch, or any pointer / mouse session (no D-pad focus ring): the trailer starts by itself; only a D-pad / keyboard session waits for focus (dwell)
    // every newly opened title starts its trailer by itself (keyboard / D-pad sessions included), not only after a focus dwell
    if (!pvAllowed) return;
    const k = setTimeout(() => setTouchOn(true), handoff.current.on ? 0 : TITLE_DELAY_MS);
    const el = heroRef.current;
    let io: IntersectionObserver | undefined;
    if (el && typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver(([e]) => e && !e.isIntersecting && setTouchOn(false), { threshold: 0.2 });
      io.observe(el);
    }
    return () => {
      clearTimeout(k);
      io?.disconnect();
    };
  }, [t.id, pvAllowed]); // eslint-disable-line react-hooks/exhaustive-deps
  const pvOn = dwellOn || touchOn;
  // the decision and the server's pre-buffer while the 1 s runs
  useEffect(() => void (pvAllowed && prefetchPreview(source, t, true)), [t.id, pvAllowed]); // eslint-disable-line react-hooks/exhaustive-deps
  const [pvStarted, setPvStarted] = useState(false);
  useEffect(() => void (pvOn && setPvStarted(true)), [pvOn]);
  const [pvPlaying, setPvPlaying] = useState(false);
  const pvSound = usePreviewSound(t.id);
  const playFocusTimer = useRef<ReturnType<typeof setTimeout>>();
  const [filmWatched, setFilmWatched] = useState(!!t.user?.played);
  const allEps = t.seasons?.flatMap((s) => s.episodes).filter(aired) ?? [];
  const watched = allEps.length ? allEps.every((e) => e.user?.played) : filmWatched;
  /** mark some episodes (one, a season, the show): only the ones that change, so Undo puts back exactly what was there */
  const markEpisodes = async (eps: Episode[], on: boolean, what: string, undo = false) => {
    const change = eps.filter((e) => aired(e) && !!e.user?.played !== on);
    if (!change.length) return toast(`${what} is already marked`, 'info');
    onMark(Object.fromEntries(change.map((e) => [e.id, on])));
    try {
      // a few at a time: a long show is hundreds of episodes
      const queue = [...change];
      await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
        for (let e = queue.shift(); e; e = queue.shift()) await source.markWatched(t, on, e.id);
      }));
    } catch (e) {
      onMark(null);
      return failed('mark it')(e);
    }
    invalidateTitles();
    onMark(null);
    const back = change.map((e) => ({ ...e, user: { ...e.user, played: on } }));
    toast(undo ? `${what} is back as it was` : `${what} marked as ${on ? 'watched' : 'unwatched'}`, 'ok', undo ? undefined : { label: 'Undo', ms: UNDO_MS, run: () => void markEpisodes(back, !on, what, true) });
  };
  const markFilm = async (on: boolean, undo = false) => {
    try {
      await source.markWatched(t, on);
    } catch (e) {
      return failed('mark it')(e);
    }
    setFilmWatched(on);
    invalidateTitles();
    onMark(null);
    toast(`${t.title} marked as ${on ? 'watched' : 'unwatched'}`, 'ok', undo ? undefined : { label: 'Undo', ms: UNDO_MS, run: () => void markFilm(!on, true) });
  };

  // round 10 (flow audit): a failed write says so instead of an unhandled rejection with nothing on screen
  const failed = (what: string) => (e: unknown) => toast(`Couldn’t ${what} — ${(e as Error).message || 'try again'}`, 'err');
  const toggleList = async () => {
    try {
      await toggleMyList(source, t, !listed);
    } catch (e) {
      return failed(listed ? 'remove it from My List' : 'add it to My List')(e);
    }
    bump();
    toast(listed ? 'Removed from My List' : 'Added to My List', 'ok');
  };
  const rate = async (r: Rating) => {
    const next = rating === r ? undefined : r;
    try {
      await source.rate(t, next ?? null);
    } catch (e) {
      return failed('save the rating')(e);
    }
    setRating(next);
    toast(next ? { up: 'Rated: I like this', down: 'Rated: Not for me', love: 'Rated: Love this!' }[next] : 'Rating removed', 'ok');
  };
  // admin: delete this title's files from the NAS (Radarr / Sonarr + Jellyfin), after an in-app confirm
  const [dropAsk, setDropAsk] = useState(false);
  const [dropBusy, setDropBusy] = useState(false);
  const canDrop = !!profile?.isAdmin && !!source.removeFromNas && (t.availability.state === 'ready' || t.availability.state === 'partial');
  const dropFromNas = async () => {
    if (dropBusy || !source.removeFromNas) return;
    setDropBusy(true);
    try {
      const r = await source.removeFromNas(t.id);
      setDropAsk(false);
      if (r.errors.length) return void toast(r.errors[0]!, 'err');
      toast(`Offloaded ${r.title}`, 'ok');
      invalidateTitles();
      nav(-1);
    } catch (e) {
      failed('remove it')(e);
    } finally {
      setDropBusy(false);
    }
  };
  const share = async () => {
    const url = location.href;
    try {
      if (navigator.share) await navigator.share({ title: t.title, url });
      else {
        await navigator.clipboard.writeText(url);
        toast('Link copied', 'ok');
      }
    } catch {
      toast('Link: ' + url, 'info');
    }
  };

  // the Trailer button only when a trailer is known: a Jellyfin local trailer (the app's player) or TMDB's YouTube one
  // (a full-screen youtube-nocookie overlay); nothing to 404 on
  const trailer = titleTrailer(t);
  const [ytOpen, setYtOpen] = useState(false);
  // two shelves: trailers and clips, then deleted scenes and the other extras; the library's own first in each
  const shelves = videoShelves(t.videos);
  const isClip = (x: TitleExtra) => x.kind === 'Trailer' || x.kind === 'Clip';
  const ownClips = t.extras.filter(isClip);
  const ownExtras = t.extras.filter((x) => !isClip(x));
  // a video from one of the shelves (YouTube key)
  const [video, setVideo] = useState<{ key: string; name: string } | null>(null);
  // the secondary actions (restart, rating, watched, share, offline) live in one "⋯" menu: the row keeps Play / Get, My List and Trailer
  const [actionsOpen, setActionsOpen] = useState(false);
  // Download = save a copy on this device for later (the long-term path). Never on Kids profiles / guests; watching normally needs no download
  const canDownload = supportsDownloads(source) && canDownloadProfile(profile) && !(t.availability.state === 'unavailable');
  // "Notify me when it's ready" (live: the BFF's per-profile watch) — and its Cancel (DELETE /api/notify/:id)
  const notifier = source.notifyWhenReady && source.cancelNotify ? source : null;
  const [notifying, setNotifying] = useState(!!t.user?.notify);
  const toggleNotify = async () => {
    if (!notifier) return;
    try {
      if (notifying) {
        await notifier.cancelNotify!(t.id);
        setNotifying(false);
        toast('We won’t notify you about this one', 'info');
      } else {
        const how = await notifier.notifyWhenReady!(t);
        setNotifying(true);
        toast(how === 'push' ? `We’ll notify this device when ${t.title} is ready` : `We’ll let you know in the app when ${t.title} is ready`, 'ok');
      }
      invalidateTitle(t.kind, t.id);
    } catch (e) {
      failed(notifying ? 'cancel the reminder' : 'set the reminder')(e);
    }
  };

  const directors = t.crew.filter((c) => c.department === 'Directing');
  const metaBits = [t.year ? String(t.year) : '', t.genres.slice(0, 2).join(', '), t.kind === 'movie' && p.runtimeMin ? formatRuntime(p.runtimeMin) : t.kind === 'show' && t.seasons?.length ? `${t.seasons.length} Season${t.seasons.length > 1 ? 's' : ''}` : ''].filter(Boolean);
  // two clocks can name a day (the clean-up's and the server's own rule): the earliest one is the day it goes
  const leaves = [t.nasLeaves, t.leavingOn ? { at: t.leavingOn, why: undefined, episode: undefined } : undefined].filter((x): x is NonNullable<typeof x> => !!x).sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0];
  // the day Play waits for stands on the button; the line under the title is for another day ("In theaters ..." before it can be played)
  const comingOn = gate.label ? comingBadge(isUnreleased(nextEp) ? nextEp : t) : '';
  const comingWord = comingOn && isUnreleased(nextEp) && !isUnreleased(t) ? comingEpisode(nextEp) : comingOn;
  const next = comingLine(t.kind, t.facts);
  const coming = next && comingOn && next.endsWith(comingOn.replace('Coming ', '')) ? undefined : next;
  const listedDay = t.listed && !isOut(t.listed) ? outLabel(t.listed) : undefined;
  const popularOn = (t.providers ?? []).map((id) => ({ id, label: serviceById(id)?.label ?? id, rank: t.official?.[id] }));
  const seasonNow = seasons.find((x) => x.number === seasonShown);
  const seasonEps = seasonNow?.episodes.filter(aired) ?? [];
  const seasonWatched = seasonEps.length > 0 && seasonEps.every((e) => e.user?.played);
  const markLabel = `Mark ${t.kind === 'show' ? 'the whole show ' : ''}as ${watched ? 'unwatched' : 'watched'}`;
  return (
    <DlProvider t={t} enabled={canDownload} season={seasonShown} play={(t.kind === 'show' ? isUnreleased(t) : gate.label) ? undefined : (ep) => nav(playPath(t, ep ?? nextEp?.id))}>
    <div className={`page title-page${enter ? '' : ' no-enter'}${hue != null ? ' hue-on' : ''}`} style={hueVars(hue)} data-testid="title-page" data-title-id={t.id}>
      <div className="title-backdrop" aria-hidden="true" ref={backdropRef}>
        <Art image={t.backdrop} eager fb="backdrop" under={peekedBackdrop.get(t.id) ? shownArt.get(peekedBackdrop.get(t.id)!) : undefined} />
        {pvStarted && <TrailerPreview key={t.id} t={t} active={pvOn && !ytOpen && !video} sound={pvSound.sound} volume={pvSound.volume} onSoundBlocked={pvSound.onBlocked} onPlaying={setPvPlaying} className="title-preview" testId="title-preview" />}
        <ArtWash hue={hue} />
        <div className="scrim-left" />
        <div className="scrim-bottom" />
      </div>
      <section className="title-hero" data-row="" data-top="" ref={heroRef}>
        {t.logo ? (
          <h1 className="title-logo">
            <Art image={t.logo} alt={t.title} eager w={600} fb="text" />
          </h1>
        ) : (
          <h1 className="title-name">{t.title}</h1>
        )}
        <TitleFactsLine t={t} bits={metaBits} said={isUnreleased(t) || (onWay && shownAvailability(t).state === 'preparing')} />
        {/* what happens next and when it goes: one quiet line, never stacked */}
        {(listedDay || coming || leaves) && (
          <div className="title-when">
            {listedDay ? <p className="listed-day" data-testid="title-listed">Listed for {listedDay}</p> : coming && <p className="title-coming" data-testid="title-coming">{coming}</p>}
            {leaves && (
              <p className="leaving" data-testid="title-nas-leaves" title={leaves.why}>
                {leaves.episode ? `${leaves.episode.replace(' · ', ' ')} leaves` : 'Leaves'} {leavesPhrase(Date.parse(leaves.at), Date.now())}
              </p>
            )}
          </div>
        )}
        <FocusSection focusKey="TITLE-actions" className={`title-actions${resumable && !gate.label ? ' has-restart' : ''}`} row top>
          <MetalPill><Focusable
            className="btn btn-capsule btn-play-wide"
            focusKey="TITLE-play"
            onEnter={() => {
              // chunks only: a hint now would race /api/play into a second PlaybackInfo
              if (fastLoad()) preloadHls();
              nav(playPath(p, nextEp?.id));
            }}
            {...gate.props}
            testId="title-play"
            onFocused={() => {
              clearTimeout(playFocusTimer.current);
              // Play focused ≥ 600 ms = intent → pre-warm (also the next episode's season for shows)
              playFocusTimer.current = setTimeout(() => {
                if (!document.activeElement?.closest('[data-testid="title-play"]')) return;
                // a Ready title only: its head + PlaybackInfo into the BFF's RAM from the NAS's own disk, player + hls.js
                // chunks loaded (player/warmup.ts). Never a request / download (round 9).
                if (p.id !== t.id) return;
                if (!gate.label && isPlayable(t.availability) && (!nextEp || nextEp.availability.state === 'ready')) warmPlay(source, t.id, nextEp?.id);
                // not on the NAS: Play focused is intent, so the release is resolved (again, if the open was long ago); still nothing is fetched
                else if (!gate.label) resolvePlayFocus(source, t);
              }, PLAY_FOCUS_DWELL_MS);
            }}
          >
            <span className="play-main">
              {gate.label ? <span className="play-word">{comingWord}</span> : onWay ? (<><i className="onway-ring" aria-hidden="true" /> <span className="play-word">Getting ready</span></>) : (<><PlayWheel cta={cta} size={26} /> <span className="play-word">{playLabel}</span></>)}
              {/* approved variant A: "Resume · 1h 12m left" on one line inside the pill */}
              {resumable && cta.left && !gate.label && !onWay ? (
                <span className="play-progress" data-testid="play-left">
                  {' · '}
                  <span className="play-left">{cta.left}</span>
                </span>
              ) : null}
            </span>
          </Focusable></MetalPill>
          {theCut && !gate.label && <CutPicker cuts={t.cuts!} now={theCut} onPick={setCut} />}
          {resumable && !gate.label && (
            <Focusable className="btn btn-pill btn-from-start" label="Start from beginning" title="Start from beginning" focusKey="TITLE-restart" onEnter={() => nav(playPath(p, nextEp?.id, { restart: true }))} testId="title-restart">
              <Icon name="restart" size={20} />
              <span className="from-start-word">Start from beginning</span>
            </Focusable>
          )}
          {trailer && (
            <Focusable
              className="btn btn-circle"
              label="Trailer"
              title="Trailer"
              focusKey="TITLE-trailer"
              onEnter={() => (trailer.kind === 'youtube' ? setYtOpen(true) : nav(`/play/${encodeURIComponent(t.id)}?extra=trailer`))}
              testId="title-trailer"
            >
              <Icon name="trailer" size={22} />
            </Focusable>
          )}
          <Focusable className="btn btn-circle" label={listed ? 'Remove from My List' : 'Add to My List'} onEnter={toggleList} testId="title-mylist" selected={listed} title={listed ? 'In My List' : 'My List'}>
            <Icon name={listed ? 'check' : 'plus'} size={24} />
          </Focusable>
          {canDownload && t.kind === 'movie' && <DlMovieButton gate={gate} />}
          {!gate.label && (
            // a watch party on this title, on this device (a show: the episode Play would start). A TV opens its lobby (QR for phones) first
            <Focusable className="btn btn-circle" label="Watch party" focusKey="TITLE-party" onEnter={() => {
              const here = withParty(playPath(p, nextEp?.id));
              if (!isTvClient()) return nav(here);
              // (the lobby is for parties across homes: without a relay the player starts this server's own kind)
              void import('../party/session').then((m) => m.partyRelay()).then((r) => nav(r ? partyLobby(p, nextEp?.id) : here));
            }} testId="title-party" title="Watch party">
              <Icon name="people" size={22} />
            </Focusable>
          )}
          {notifier && (notifying || onWay || t.availability.state === 'requested' || t.availability.state === 'preparing') && (
            <Focusable
              className={`btn btn-circle${notifying ? ' on' : ''}`}
              label={notifying ? 'Cancel notify me' : 'Notify me when it’s ready'}
              selected={notifying}
              onEnter={toggleNotify}
              testId={notifying ? 'title-notify-cancel' : 'title-notify'}
            >
              <Icon name="bell" size={21} />
            </Focusable>
          )}
          <Focusable
            className={`btn btn-circle${actionsOpen ? ' on' : ''}`}
            focusKey="TITLE-more-actions"
            label="More options: audio, subtitles, watched, share"
            title="More"
            selected={actionsOpen}
            testId="title-actions-more"
            onEnter={() => setActionsOpen((o) => !o)}
          >
            <Icon name="more" size={22} />
          </Focusable>
          {pvPlaying && (
            <VolumeControl
              testId="title-volume"
              buttonTestId="title-sound"
              className="title-sound"
              labels={['Mute preview', 'Unmute preview']}
              value={pvSound.volume}
              muted={!pvSound.sound}
              onToggleMute={pvSound.toggle}
              onChange={pvSound.setVolume}
            />
          )}
          <TitleMenu open={actionsOpen} onClose={() => setActionsOpen(false)} anchor={menuAnchor} titleId={t.id} itemId={t.audioLangCodes ? (nextEp?.jellyfinId ?? t.jellyfinId) : undefined} canAddAudio={!!t.canAddAudio} lookup={langLookup} audioCodes={langs.audio} subtitleCodes={langs.subtitle} original={t.facts?.originalLang ?? (t.language !== 'xx' ? t.language : undefined)}>
            <Focusable className={`tmenu-row${listed ? ' on' : ''}`} label={listed ? 'Remove from My List' : 'Add to My List'} selected={listed} onEnter={toggleList} testId="menu-mylist">
              <span>{listed ? 'Remove from My List' : 'Add to My List'}</span>
              <Icon name={listed ? 'check' : 'plus'} size={20} />
            </Focusable>
            {t.audioLangCodes && <OtherCopyRow itemId={nextEp?.jellyfinId ?? t.jellyfinId} audio={t.audioLangCodes} subtitles={t.subtitleLangCodes} />}
            {notifier && (notifying || onWay || t.availability.state === 'requested' || t.availability.state === 'preparing') && (
              <Focusable className={`tmenu-row${notifying ? ' on' : ''}`} label={notifying ? 'Cancel notify me' : 'Notify me when it’s ready'} selected={notifying} onEnter={toggleNotify} testId="menu-notify">
                <span>{notifying ? 'Cancel notify me' : 'Notify me when it’s ready'}</span>
                <Icon name="bell" size={20} />
              </Focusable>
            )}
            {seasonNow && seasons.length > 1 && (
              <Focusable className={`tmenu-row${seasonWatched ? ' on' : ''}`} label={`Mark ${seasonNow.name} as ${seasonWatched ? 'unwatched' : 'watched'}`} selected={seasonWatched} testId="title-watched-season" onEnter={() => (setActionsOpen(false), void markEpisodes(seasonNow.episodes, !seasonWatched, seasonNow.name))}>
                <span>{`Mark ${seasonNow.name} as ${seasonWatched ? 'unwatched' : 'watched'}`}</span>
                <Icon name="eye" size={20} />
              </Focusable>
            )}
            <Focusable className={`tmenu-row${watched ? ' on' : ''}`} label={markLabel} selected={watched} testId="title-watched" onEnter={() => (setActionsOpen(false), void (allEps.length ? markEpisodes(allEps, !watched, 'The whole show') : markFilm(!watched)))}>
              <span>{markLabel}</span>
              <Icon name="eye" size={20} />
            </Focusable>
            <Focusable className="tmenu-row" onEnter={() => (setActionsOpen(false), share())} testId="title-share" label="Share">
              <span>Share</span>
              <Icon name="share" size={20} />
            </Focusable>
            <DlMenuRow gated={t.kind === 'show' ? isUnreleased(t) : !!gate.label} onPick={() => setActionsOpen(false)} />
            {canDrop && (
              <Focusable className="tmenu-row danger" onEnter={() => (setActionsOpen(false), setDropAsk(true))} testId="title-remove-nas" label="Offload">
                <span>Offload</span>
                <Icon name="close" size={20} />
              </Focusable>
            )}
            <FocusSection focusKey="TMENU-rate" className="tmenu-rates" row>
              <span className="tmenu-rate-h">Rate</span>
              {(['down', 'up', 'love'] as Rating[]).map((r) => (
                <Focusable key={r} className={`tmenu-rate${rating === r ? ' on' : ''}`} onEnter={() => rate(r)} selected={rating === r} testId={`rate-${r}`} label={{ down: 'Not for me', up: 'I like this', love: 'Love this!' }[r]}>
                  <Icon name={r === 'down' ? 'thumbDown' : r === 'up' ? 'thumbUp' : 'love'} size={26} />
                </Focusable>
              ))}
            </FocusSection>
          </TitleMenu>
        </FocusSection>
        <Modal open={dropAsk} onClose={() => setDropAsk(false)} title={`Offload ${t.title}?`} focusKey="TITLE-REMOVE" className="manage-confirm list-confirm">
          <p className="muted">Play it to load it again; everyone’s place is kept.</p>
          <FocusSection focusKey="TITLE-REMOVE-ACT" className="modal-actions" row>
            <Focusable className="btn btn-pill" onEnter={() => setDropAsk(false)} testId="title-remove-keep">
              Cancel
            </Focusable>
            <Focusable className="btn btn-pill btn-danger" onEnter={() => void dropFromNas()} testId="title-remove-confirm">
              {dropBusy ? 'Offloading…' : 'Offload'}
            </Focusable>
          </FocusSection>
        </Modal>
        {searchDown && (
          <p className="title-onway" role="status" data-testid="title-search-down">
            {SEARCH_DOWN}
          </p>
        )}
        {onWay && !gate.label && !searchDown && (
          <p className="title-onway" role="status" data-testid="title-onway">
            {notifying ? 'You can keep browsing. We’ll tell you when it’s ready.' : 'You can keep browsing; it keeps going.'}
          </p>
        )}
        <FocusSection focusKey="TITLE-desc" className="title-desc" row>
          <p className="title-overview">{t.overview}</p>
          <Focusable className="btn-text" onEnter={() => setSheet(true)} testId="title-more" label="More about this title">
            More
          </Focusable>
        </FocusSection>
        <p className="title-credits">
          {t.cast.length > 0 && (
            <>
              <span className="muted">Starring </span>
              {t.cast.slice(0, 3).map((c) => c.name).join(', ')}
            </>
          )}
          {directors.length > 0 && (
            <>
              <span className="muted">{t.cast.length ? '  ·  ' : ''}{t.kind === 'show' ? 'Created by' : 'Director'} </span>
              {directors.map((d) => d.name).join(', ')}
            </>
          )}
        </p>
      </section>

      <div className="title-sections">
        {t.kind === 'show' && seasons.length > 0 && (
          <TitleSection title="Episodes" id="episodes">
            <Episodes t={t} season={seasonShown} setSeason={setSeason} mark={markEpisodes} />
          </TitleSection>
        )}
        {t.collectionId && t.collection && (
          <p className="title-collection">
            <button className="link" onClick={() => nav(`/collection/${encodeURIComponent(t.collectionId!)}`)} data-testid="collection-link">
              Part of the {t.collection} collection →
            </button>
          </p>
        )}
        <VideoShelf title="Trailers & Clips" id="videos" own={ownClips} videos={shelves.clips} t={t} open={setVideo} />
        <VideoShelf title={[...ownExtras.map((x) => x.kind), ...shelves.extras.map((v) => v.type)].some((k) => /^deleted scene$/i.test(k)) ? 'Deleted Scenes & Extras' : 'Extras'} id="extras" own={ownExtras} videos={shelves.extras} t={t} open={setVideo} />
        {t.cast.length + t.crew.length > 0 && (
          <TitleSection title="Cast & Crew" id="cast">
            <CastRow cast={t.cast} crew={t.crew} kind={t.kind} />
          </TitleSection>
        )}
        <TitleSection title="You Might Also Like" id="more">
          {more.data ? more.data.length ? <Shelf items={more.data} focusKey="MORE" /> : <p className="empty">Nothing similar yet.</p> : <Spinner />}
        </TitleSection>
        {popularOn.length > 0 && (
          <TitleSection title="Popular On" id="popular-on">
            <FocusSection focusKey="POPON" className="popular-on" row testId="popular-on">
              {popularOn.map((p) => (
                <Focusable key={p.id} as="div" className="popon-chip" to={`/service/${p.id}`} onEnter={() => nav(`/service/${p.id}`)} label={`Popular on ${p.label}`}>
                  <span className="sb-mono" aria-hidden="true">{serviceById(p.id)?.mono}</span>
                  <span className="popon-text">
                    <span className="popon-label">{p.label}</span>
                    <span className="popon-rank">{p.rank ? (p.rank <= 10 ? <><Seal title="Top 10"><small>TOP</small>10</Seal> #{p.rank} this week</> : `#${p.rank} this week`) : 'Popular now'}</span>
                  </span>
                </Focusable>
              ))}
            </FocusSection>
          </TitleSection>
        )}
        <TitleSection title="Info" id="details">
          <Details t={t} profileKids={!!profile?.isKids} />
        </TitleSection>
      </div>
      {ytOpen && trailer?.kind === 'youtube' && <TrailerOverlay ytKey={trailer.key} title={t.title} onClose={() => setYtOpen(false)} />}
      {video && <TrailerOverlay ytKey={video.key} title={`${t.title} · ${video.name}`} onClose={() => setVideo(null)} />}
      <Modal open={sheet} onClose={() => setSheet(false)} title={t.title} focusKey="SHEET" className="about-modal">
        <div className="about-sheet" data-testid="about-sheet">
          <section className="as-story">
            {t.tagline && <p className="tagline">{t.tagline}</p>}
            <p className="as-overview">{t.overview}</p>
            {t.cast.length > 0 && <p className="as-cast">Starring {t.cast.slice(0, 8).map((c) => c.name).join(', ')}</p>}
          </section>
          <Focusable className="btn btn-wide as-close" focusKey="SHEET-close" onEnter={() => setSheet(false)}>
            Close
          </Focusable>
        </div>
      </Modal>
    </div>
    </DlProvider>
  );
}

/** one shelf of videos: the ones beside the library's copy (the app's player), then TMDB's (YouTube, the full-screen overlay) */
function VideoShelf({ title, id, own, videos, t, open }: { title: string; id: 'videos' | 'extras'; own: TitleExtra[]; videos: TitleVideo[]; t: TitleDetail; open: (v: { key: string; name: string }) => void }) {
  const nav = useNavigate();
  if (!own.length && !videos.length) return null;
  const fk = id === 'videos' ? 'VIDEOS' : 'EXTRAS';
  const says = (name: string, what: string) => name.toLowerCase().includes(what.toLowerCase());
  return (
    <TitleSection title={title} id={id}>
      <SlideRow className="of-land">
        <FocusSection focusKey={fk} className="row-track flat" row testId={id}>
          {own.map((x, i) => (
            <Focusable key={x.id} as="div" focusKey={`${fk}-${i}`} className="card land-card fx" onEnter={() => nav(`/play/${encodeURIComponent(t.id)}?extra=${encodeURIComponent(x.play ?? x.kind.toLowerCase())}`)} label={says(x.title, x.kind) ? x.title : `${x.kind}: ${x.title}`} testId={`extra-${x.id}`} onPointerMove={pointerTilt} onPointerLeave={pointerLeave}>
              <FxArt image={x.still ?? proc(x.id, x.title, 'still')} title={x.title} variant="land" w={400}>
                <div className="land-scrim" />
              </FxArt>
              <div className="card-meta">
                <span className="card-title">{x.title}</span>
                <span className="card-caption">{[says(x.title, x.kind) ? '' : x.kind, x.runtimeMin ? formatRuntime(x.runtimeMin) : ''].filter(Boolean).join(' · ')}</span>
              </div>
            </Focusable>
          ))}
          {videos.map((v, i) => {
            const caption = [says(v.name, v.type) ? '' : v.type, v.season === undefined || says(v.name, `season ${v.season}`) ? '' : v.season ? `Season ${v.season}` : 'Specials'].filter(Boolean).join(' · ');
            return (
              <Focusable key={v.key} as="div" focusKey={`${fk}-${own.length + i}`} className="card land-card fx video-card" onEnter={() => open({ key: v.key, name: v.name })} label={`${v.type}: ${v.name}`} testId={`video-${v.key}`} onPointerMove={pointerTilt} onPointerLeave={pointerLeave}>
                <FxArt image={{ kind: 'url', url: `https://i.ytimg.com/vi/${v.key}/hqdefault.jpg` }} title={v.name} variant="land" w={400}>
                  <div className="land-scrim" />
                  <span className="video-play" aria-hidden="true"><Icon name="play" size={22} /></span>
                </FxArt>
                <div className="card-meta">
                  <span className="card-title">{v.name}</span>
                  {caption && <span className="card-caption">{caption}</span>}
                </div>
              </Focusable>
            );
          })}
        </FocusSection>
      </SlideRow>
    </TitleSection>
  );
}

function TitleSection({ title, id, children }: { title: string; id: string; children: React.ReactNode }) {
  return (
    <section className="title-section" data-testid={`section-${id}`} aria-label={title}>
      <h2 className="section-title came">{title}</h2>
      {children}
    </section>
  );
}

/** an episode's tile with its own hold-OK menu (Play, Mark as watched), a component so each tile has one */
function EpHold({ ctx, name, children }: { ctx: SubtileCtxMap['episode']; name: string; children: (hold: Record<string, string>) => React.ReactElement }) {
  return children(useSubtiles('episode', ctx, name));
}

function Episodes({ t, season, setSeason, mark }: { t: TitleDetail; season: number; setSeason: (n: number) => void; mark: (eps: Episode[], on: boolean, what: string) => Promise<void> }) {
  const hue = useArtHue(titleColourArt(t)); // episode progress in the show's own hue (cached: the page above already read it)
  const nav = useNavigate();
  const { toast, profile } = useApp();
  const seasons = pickSeasons(t);
  const s = seasons.find((x) => x.number === season) ?? seasons[0];
  const seasonCount = seasons.length;
  const seasonSeen = useRef(season);
  useEffect(() => {
    // keep the row scrolled to the start when switching seasons (not on the first render: Back restores the rail's offset)
    if (seasonSeen.current === season) return;
    seasonSeen.current = season;
    document.querySelector('.episodes-track')?.scrollTo({ left: 0 });
  }, [season]);
  return (
    <div className="episodes">
      <SeasonSelect seasons={seasons} season={season} setSeason={setSeason} more={!!t.specialsPending} />
      <SlideRow className="of-land">
      <FocusSection focusKey={`EPISODES-${season}`} className="row-track episodes-track" row>
        {s.episodes.map((e, i) => {
          // not aired yet: the server's field (with its date), else the air date alone (a stale cached page / a Jellyfin-listed episode)
          const outAt = outLabel(e.airDate);
          const notOut = isUnreleased(e) || (!e.unreleased && !e.listed && !isOut(e.airDate));
          const out = !notOut;
          const why = notOut ? (isUnreleased(e) ? comingBadge(e) : `Coming ${outAt}`) : '';
          const gated = gateProps(why, toast);
          const ecta = playCta({ progress: e.user?.progress, played: e.user?.played, runtimeSec: (e.runtimeMin ?? 0) * 60 });
          return (
            <div key={e.id} className="ep-cell">
            <EpHold name={`${t.title}, ${e.title}`} ctx={{ t, ep: e, mark: (on) => mark([e], on, `Episode ${e.number}`) }}>{(hold) => (
            <Focusable as="div" extraProps={hold} focusKey={`EP-${s.number}-${i}`} onArrow={(dir) => (dir === 'up' && seasonCount > 1 ? (setFocus('SEASONS-btn'), false) : true)} className="card episode-tile" onEnter={() => nav(playPath(t, e.id))} {...gated} testId={`episode-${e.season}-${e.number}`} label={`Episode ${e.number}, ${e.title}`}>
              <div className="card-art land">
                <Art image={e.still} />
                <div className="land-scrim" />
                {ecta.kind === 'again' && e.user?.played && <span className="watched-mark">Watched</span>}
                {ecta.kind === 'resume' && (
                  <>
                    <ProgressBar value={e.user!.progress!} className="on-art" hue={hue} />
                  </>
                )}
              </div>
              <div className="ep-meta">
                <span className="ep-num">Episode {e.number}</span>
                <span className="card-title">{e.title}</span>
                <span className="card-caption">{ecta.kind === 'resume' && ecta.left ? `Resume · ${ecta.left}` : formatRuntime(e.runtimeMin)}</span>
                <p className="ep-overview">{e.overview}</p>
                {out && e.listed && outAt && <span className="listed-day" data-testid={`episode-listed-${e.season}-${e.number}`}>Listed for {outAt}</span>}
                {!out && (
                  <span className="ep-soon" data-testid={`episode-soon-${e.season}-${e.number}`}>
                    <Icon name="clock" size={14} /> {why}
                  </span>
                )}
              </div>
            </Focusable>
            )}</EpHold>
            <span className="ep-tools">
              <DlEpisodeButton e={e} gated={notOut} />
              {/* a mouse or a finger: the mark in sight (a remote holds OK on the tile) */}
              {out && !profile?.isKids && !isTvLayout() && (
                <Focusable className={`btn btn-circle dl-ep ep-seen${e.user?.played ? ' on' : ''}`} onEnter={() => void mark([e], !e.user?.played, `Episode ${e.number}`)} selected={!!e.user?.played} testId={`ep-watched-${e.season}-${e.number}`} label={`Mark episode ${e.number} as ${e.user?.played ? 'unwatched' : 'watched'}`} title={`Mark as ${e.user?.played ? 'unwatched' : 'watched'}`}>
                  <Icon name="eye" size={20} />
                </Focusable>
              )}
            </span>
            </div>
          );
        })}
      </FocusSection>
      </SlideRow>
    </div>
  );
}

/** Cast, Directed by, Written by, Music by ...: ONE row at a time, picked from a strip of tabs (Cast is first), so the page stays short; a tap opens the person's page on the matching role chip (?role=directing) */
function CastRow({ cast, crew, kind }: { cast: Credit[]; crew: Credit[]; kind: 'movie' | 'show' }) {
  const nav = useNavigate();
  const groups = groupTitleCredits(cast, crew, kind);
  const [pick, setPick] = useState(groups[0]?.key ?? '');
  const g = groups.find((x) => x.key === pick) ?? groups[0];
  if (!g) return null;
  return (
    <div className="cast-groups" data-testid="cast-groups">
      {groups.length > 1 && (
        <FocusSection focusKey="CAST_TABS" className="cast-tabs" row testId="cast-tabs">
          {groups.map((x) => (
            <Focusable key={x.key} focusKey={`CAST_TAB_${x.key}`} className={`rail-chip${x.key === g.key ? ' is-selected' : ''}`} selected={x.key === g.key} onEnter={() => fadeSwap(() => setPick(x.key))} testId={`cast-tab-${x.key}`}>
              {x.heading} <span className="count">{x.items.length}</span>
            </Focusable>
          ))}
        </FocusSection>
      )}
      <div key={g.key} className="cast-group" data-testid={`cast-group-${g.key}`}>
        {groups.length === 1 && <h3 className="cast-group-h">{g.heading}</h3>}
        <SlideRow className="of-people">
        <FocusSection focusKey="CAST" className="row-track flat cast-track" row>
          {g.items.map((c, i) => (
            <Focusable key={c.personId + c.role} as="div" focusKey={`CAST-${i}`} className="card person-card" to={`/person/${encodeURIComponent(c.personId)}`} onEnter={() => nav(`/person/${encodeURIComponent(c.personId)}${g.chip === 'acting' ? '' : `?role=${g.chip}`}`)} testId={`person-${c.personId}`} label={`${c.name}, ${c.role}`}>
              <span className="person-photo">
                <Art image={c.photo} alt={c.name} fb="person" />
              </span>
              <span className="card-title">{c.name}</span>
              <span className="card-caption">{c.role}</span>
            </Focusable>
          ))}
        </FocusSection>
        </SlideRow>
      </div>
    </div>
  );
}

export function Shelf({ items, focusKey }: { items: TitleSummary[]; focusKey: string }) {
  return (
    <SlideRow className="of-posters">
    <FocusSection focusKey={focusKey} className="row-track flat" row>
      {items.map((x, i) => (
        <PosterCard key={x.id} t={x} focusKey={`${focusKey}-${i}`} />
      ))}
    </FocusSection>
    </SlideRow>
  );
}

/** Apple's Info block: three columns of label/value pairs, then where the file is (NAS / on demand). */
function Details({ t, profileKids }: { t: TitleDetail; profileKids: boolean }) {
  const access = (t.badges ?? []).filter((b) => b === 'CC' || b === 'SDH' || b === 'AD').map((b) => (b === 'CC' ? 'Closed Captions (CC)' : b === 'SDH' ? 'Subtitles for the Deaf and Hard of Hearing (SDH)' : 'Audio Description (AD)'));
  const cols: [string, string | undefined][][] = [
    [
      ['Released', t.year ? String(t.year) : undefined],
      ['Studio', t.studio],
      ['Rated', t.cert ? `${t.cert}${profileKids ? ' · allowed on this profile' : ''}` : 'Not rated'],
    ],
    [
      ['Runtime', t.kind === 'movie' ? (t.runtimeMin ? formatRuntime(t.runtimeMin) : undefined) : t.runtimeMin ? `${formatRuntime(t.runtimeMin)} per episode` : undefined],
      ['Languages', t.audioLanguages.join(', ') || undefined],
      ['Subtitles', t.subtitleLanguages.join(', ') || undefined],
    ],
    [
      ['Picture and sound', titleTags(t.badges).filter((b) => !['CC', 'SDH', 'AD'].includes(b)).join(', ') || undefined],
      ['Accessibility', access.join(', ') || undefined],
      ['Collection', t.collection],
      ['Genres', t.genres.join(', ') || undefined],
    ],
  ];
  return (
    <FocusSection focusKey="DETAILS" className="details-grid info-grid" row>
      {cols.map((c, i) => (c.some(([, v]) => v) ? (
        <Focusable key={i} as="div" className="details-col" focusKey={`DETAILS-${i}`}>
          {c.filter(([, v]) => v).map(([k, v]) => (
            <div key={k} className="info-pair">
              <h3>{k}</h3>
              <p>{v}</p>
            </div>
          ))}
        </Focusable>
      ) : null))}
      {t.facts && <Facts t={t} />}
      <Focusable as="div" className="details-col mono source-col" focusKey="DETAILS-3">
        <h3>File</h3>
        {t.source ? (
          <>
            <p>{t.source.container}</p>
            <p>{t.source.video}</p>
            <p>{t.source.audio}</p>
            {t.source.sizeGb ? <p>{t.source.sizeGb} GB · {t.source.bitrateMbps} Mb/s</p> : null}
            {t.source.path && <p className="path">{t.source.path}</p>}
          </>
        ) : (
          <p>{isUnreleased(t) ? 'It can’t be downloaded or played until it’s out.' : 'Not in your library yet. Pressing Play requests it and streams as soon as it lands.'}</p>
        )}
        {!isUnreleased(t) && (
          <p>
            <AvailabilityMark a={shownAvailability(t)} />
          </p>
        )}
      </Focusable>
    </FocusSection>
  );
}

/** TMDB facts: status, where it was made and by whom, money, keywords (each searches the catalog), links out (not on the TV) */
function Facts({ t }: { t: TitleDetail }) {
  const f = t.facts!;
  const nav = useNavigate();
  const tv = document.documentElement.classList.contains('layout-tv');
  const rows: [string, string | undefined][] = [
    ['Status', f.status],
    ['Original title', f.originalTitle && f.originalTitle !== t.title ? f.originalTitle : undefined],
    ['Original language', f.originalLanguage],
    ['Made in', f.countries.join(', ') || undefined],
    [t.kind === 'show' ? 'Networks' : 'Studios', (t.kind === 'show' && f.networks.length ? f.networks : f.companies).map((c) => c.name).join(', ') || undefined],
    ['Budget', f.budget ? money(f.budget) : undefined],
    ['Box office', f.revenue ? money(f.revenue) : undefined],
    ['TMDB rating', f.score ? `${f.score.toFixed(1)} / 10${f.votes ? ` · ${f.votes.toLocaleString('en-US')} votes` : ''}` : undefined],
    ['Seasons', f.seasonCount ? `${f.seasonCount}${f.episodeCount ? ` · ${f.episodeCount} episodes` : ''}` : undefined],
  ];
  const shown = rows.filter(([, v]) => v);
  return (
    <>
      {shown.length > 0 && (
        <Focusable as="div" className="details-col facts-col" focusKey="DETAILS-facts" testId="title-facts">
          {shown.map(([k, v]) => (
            <div key={k} className="info-pair">
              <h3>{k}</h3>
              <p>{v}</p>
            </div>
          ))}
        </Focusable>
      )}
      {(f.keywords.length > 0 || (!tv && (f.imdbId || f.homepage))) && (
        <FocusSection focusKey="DETAILS-tags" className="facts-tags" row testId="title-keywords">
          {f.keywords.map((k, i) => (
            <Focusable key={k} focusKey={`DETAILS-kw-${i}`} className="chip" onEnter={() => nav(`/search?q=${encodeURIComponent(k)}`)} label={`Search ${k}`}>
              {k}
            </Focusable>
          ))}
          {!tv && f.imdbId && (
            <a className="chip chip-link" href={`https://www.imdb.com/title/${f.imdbId}/`} target="_blank" rel="noreferrer" data-testid="link-imdb">
              IMDb ↗
            </a>
          )}
          {!tv && f.homepage && (
            <a className="chip chip-link" href={f.homepage} target="_blank" rel="noreferrer" data-testid="link-homepage">
              Official site ↗
            </a>
          )}
        </FocusSection>
      )}
    </>
  );
}

/** "Season 2 ▾": one glass button that opens a menu of seasons (a row of chips ran off the screen for long shows) */
function SeasonSelect({ seasons, season, setSeason, more }: { seasons: NonNullable<TitleDetail['seasons']>; season: number; setSeason: (n: number) => void; /** specials may join: the button's room is kept */ more?: boolean }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const cur = seasons.find((x) => x.number === season) ?? seasons[0]!;
  useBackHandler(() => (setOpen(false), setFocus('SEASONS-btn'), true), open);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  const pick = (n: number) => {
    fadeSwap(() => {
      setSeason(n);
      setOpen(false);
    });
    setTimeout(() => setFocus('SEASONS-btn'), 0);
  };
  if (seasons.length < 2) return <div className={`season-picker${more ? ' may-grow' : ''}`}><span className="season-single" data-testid="season-single">{cur.name}</span><DlShowMenu /></div>;
  return (
    <div className="season-picker" ref={wrap}>
      <FocusSection focusKey="SEASONS" className="season-select" row>
        <Focusable
          className={`btn btn-pill season-btn${open ? ' open' : ''}`}
          focusKey="SEASONS-btn"
          onEnter={() => {
            setOpen((o) => !o);
            setTimeout(() => setFocus(`SEASONMENU-${season}`), 30);
          }}
          onArrow={(dir) => {
            if (dir === 'down' && !open) {
              setFocus(`EP-${season}-0`);
              return false;
            }
            if (dir === 'down' && open) {
              setFocus(`SEASONMENU-${season}`);
              return false;
            }
            return true;
          }}
          testId="season-select"
          label={`${cur.name}, choose season`}
        >
          {cur.name}
          <Icon name="chevronDown" size={18} />
        </Focusable>
      </FocusSection>
      {open && (
        <FocusSection focusKey="SEASONMENU" className="season-menu glass" testId="season-menu" boundary>
          {seasons.map((x) => (
            <Focusable
              key={x.number}
              focusKey={`SEASONMENU-${x.number}`}
              className={`season-opt${x.number === season ? ' on' : ''}`}
              onEnter={() => pick(x.number)}
              testId={`season-${x.number}`}
              selected={x.number === season}
            >
              <span>{x.name}</span>
              {x.availability.state !== 'ready' ? <AvailabilityMark a={x.availability} compact /> : x.number === season ? <Icon name="check" size={16} /> : null}
            </Focusable>
          ))}
        </FocusSection>
      )}
      <DlShowMenu />
    </div>
  );
}
