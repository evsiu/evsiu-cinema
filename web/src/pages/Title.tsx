import { toggleMyList, useListed } from '../data/myList';
import { hueVars, titleColourArt, useArtHue } from '../fx/titleHue';
import { leavesPhrase } from '../../../shared/janitor-policy';
import { ArtWash } from '../components/ArtWash';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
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
import { menuLangs } from '../components/titleMenuLogic';
import { originalOf } from '../../../shared/title-prefs';
import { isOut, outLabel } from '../../../shared/release';
import { comingBadge, isUnreleased } from '../../../shared/release-gate';
import { gateProps, UnreleasedNote, useGate } from '../components/UnreleasedNote';
import { comingLine, money } from '../../../shared/facts';
import { groupTitleCredits } from '../../../shared/people';
import '../styles/people.css';
import { useNavigate, useParams } from 'react-router-dom';
import { isPlayable } from '../../../shared/availability';
import { formatRuntime, playCta } from '../../../shared/resume';
import { ctaLabel, PlayWheel, useCta } from '../components/PlayCta';
import type { Credit, Rating, TitleDetail, TitleKind, TitleSummary } from '../../../shared/types';
import { useApp, useData } from '../app/context';
import { proc } from '../art/procedural';
import { FxArt, PosterCard, playPath } from '../components/cards';
/** the same play page, opening with a watch party across homes (Player: wp=1) */
const withParty = (p: string) => `${p}${p.includes('?') ? '&' : '?'}wp=1`;
/** a TV hosts from its lobby (pages/PartyTv.tsx): the QR for phones shows there, before the picture takes the screen */
const partyLobby = (t: TitleDetail, epId?: string) => {
  const ep = epId ? t.seasons?.flatMap((x) => x.episodes).find((e) => e.id === epId) : undefined;
  const q = new URLSearchParams({ play: playPath(t, epId), k: t.kind, id: t.id, n: t.title });
  if (ep) (q.set('s', String(ep.season)), q.set('e', String(ep.number)));
  return `/together/host?${q}`;
};
import { supportsDownloads } from '../downloads';
import { canDownloadProfile } from '../downloads/plan';
import { DlEpisodeButton, DlMovieButton, DlProvider, DlShowMenu } from '../downloads/TitleDownloads';
import '../styles/download.css';
import '../styles/action-row.css';
import { serviceById } from '../../../shared/catalog/services';
import { pointerLeave, pointerTilt } from '../nav/focusfx';
import { Icon } from '../components/Icon';
import { isTvClient } from '../art/loader';
import { artRaw, shownArt } from '../components/art';
import { Art, AvailabilityMark, Badge, ErrorNote, ProgressBar, Seal, Spinner } from '../components/ui';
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

export function TitlePage() {
  const { type, id } = useParams();
  const kind = (type === 'show' ? 'show' : 'movie') as TitleKind;
  const { source } = useApp();
  const { data, error, reload } = useData(() => getTitleCached(source, kind, id!), [kind, id], pageKeys.title(kind, id!));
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
  // while the title is actually being fetched (requested / preparing — never just On demand), keep the availability
  // mark live: this title only (the rest of the title cache stays), backing off 3 s → 30 s, paused while the page is
  // hidden, stopped on unmount
  const state = data?.availability.state;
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
  return <TitleView t={data} key={data.id} enter={!peek.current.t || !!peek.current.unseen} />;
}

/** the backdrop the peek showed for a title (its raw art URL): the full page keeps that picture underneath until its own has loaded — no blank flash between the two */
const peekedBackdrop = new Map<string, string>();

/** The title page's hero from a TitleSummary (backdrop, logo/name, meta, badges, overview) with inert action shapes. */
function TitlePeek({ t }: { t: TitleSummary }) {
  const badges = (t.badges ?? []).map((b) => (b === 'Atmos' ? 'Dolby Atmos' : b));
  const metaBits = [t.year ? String(t.year) : '', t.genres.slice(0, 2).join(', '), t.kind === 'movie' && t.runtimeMin ? formatRuntime(t.runtimeMin) : ''].filter(Boolean);
  const playable = isPlayable(t.availability);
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
        <div className="title-meta">
          <AvailabilityMark a={t.availability} long unreleased={t.unreleased} />
          {metaBits.map((m) => (
            <span key={m} className="tm-bit">
              {m}
            </span>
          ))}
          {t.cert && <Badge>{t.cert}</Badge>}
          {badges.map((b) => (
            <Badge key={b}>{b}</Badge>
          ))}
        </div>
        <div className="title-actions peek-actions" aria-hidden="true">
          <span className={`btn btn-capsule btn-play-wide${isUnreleased(t) ? ' is-unavailable' : ''}`}>
            <span className="play-main">
              <Icon name="play" size={22} /> Play
            </span>
            {!playable && t.availability.state === 'preparing' && <span className="btn-sub">Getting ready</span>}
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

function TitleView({ t, enter = true }: { t: TitleDetail; enter?: boolean }) {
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
  const [season, setSeason] = usePageState('season', 0, true);
  const seasonShown = t.seasons?.some((s) => s.number === season) ? season : (t.seasons?.flatMap((s) => s.episodes).find((e) => e.id === t.nextEpisodeId)?.season ?? 1);
  const more = useData(() => source.getMoreLikeThis(t.kind, t.id), [t.id], `more:${t.kind}:${t.id}`);

  const nextEp = t.seasons?.flatMap((s) => s.episodes).find((e) => e.id === t.nextEpisodeId);
  // "..." menu > More languages: what copies of this title carry (a film by name + year; a show by its name)
  const langLookup = useMemo(() => (t.kind === 'movie' ? { query: `${t.title} ${t.year ?? ''}`.trim(), kind: 'movie' as const, ...(t.year ? { year: t.year } : {}) } : { query: t.title, kind: 'tv' as const }), [t.kind, t.title, t.year]);
  // resolve-ahead: opening a title that is not on the NAS finds and verifies its release now (nothing is fetched); Play then grabs it at once
  useEffect(() => { resolveTitleAhead(source, t); }, [t.id, t.nextEpisodeId, t.availability.state]); // eslint-disable-line react-hooks/exhaustive-deps
  // Edison (11 Dec 2026): visiting a page never fetches a film (no clutter on the NAS); only Play / Get does
  const progress = nextEp?.user?.progress ?? (t.kind === 'movie' ? t.user?.progress : undefined);
  const playable = isPlayable(t.availability) && (!nextEp || nextEp.availability.state === 'ready');
  // not out yet (the title, or the episode Play would start): Play / Get / Download / versions are greyed with the reason, never a silent no-op
  const gate = useGate(isUnreleased(nextEp) ? nextEp : t);
  const runtimeSec = (nextEp?.runtimeMin ?? t.runtimeMin ?? 0) * 60;
  // Play / Resume / Watch again: the label, wheel and time left come from one rule (shared/resume.ts playCta)
  const cta = useCta({ progress, played: nextEp ? nextEp.user?.played : t.kind === 'movie' ? t.user?.played : undefined, runtimeSec });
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
  const [watched, setWatched] = useState(!!t.user?.played);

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
  // a teaser / clip / featurette from the videos shelf (YouTube key)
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
  const badges = (t.badges ?? []).map((b) => (b === 'Atmos' ? 'Dolby Atmos' : b));
  const metaBits = [t.year ? String(t.year) : '', t.genres.slice(0, 2).join(', '), t.kind === 'movie' && t.runtimeMin ? formatRuntime(t.runtimeMin) : t.kind === 'show' && t.seasons?.length ? `${t.seasons.length} Season${t.seasons.length > 1 ? 's' : ''}` : ''].filter(Boolean);
  const coming = comingLine(t.kind, t.facts);
  const popularOn = (t.providers ?? []).map((id) => ({ id, label: serviceById(id)?.label ?? id, rank: t.official?.[id] }));
  return (
    <DlProvider t={t} enabled={canDownload} season={seasonShown}>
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
        <div className="title-meta">
          <AvailabilityMark a={t.availability} long unreleased={t.unreleased} />
          {metaBits.map((m) => (
            <span key={m} className="tm-bit">
              {m}
            </span>
          ))}
          {t.cert && <Badge>{t.cert}</Badge>}
          {t.facts?.score ? (
            <span className="tm-score" data-testid="title-score" title={`TMDB · ${t.facts.votes?.toLocaleString('en-US') ?? ''} votes`}>
              <i aria-hidden="true">★</i>
              {t.facts.score.toFixed(1)}
            </span>
          ) : null}
          {badges.map((b) => (
            <Badge key={b}>{b}</Badge>
          ))}
          {langBadge(t.facts?.spokenLanguages) && <span className="badge outline" data-testid="title-langs" title={t.facts?.spokenLanguages.join(', ')}>{langBadge(t.facts?.spokenLanguages)}</span>}
        </div>
        {/* availability on its own line under the facts, never run on after the badges */}
        {(t.nasLeaves || t.leavingOn) && (
          <div className="leaving-line">
            {t.nasLeaves && (
              <span className="leaving" data-testid="title-nas-leaves" title={t.nasLeaves.why}>
                {t.nasLeaves.episode ? `${t.nasLeaves.episode} leaves` : 'Leaves'} {leavesPhrase(Date.parse(t.nasLeaves.at), Date.now())}
              </span>
            )}
            {t.leavingOn && <span className="leaving">Leaving {new Date(t.leavingOn).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</span>}
          </div>
        )}
        {coming && (
          <p className="title-coming" data-testid="title-coming">
            {coming}
          </p>
        )}
        <FocusSection focusKey="TITLE-actions" className={`title-actions${resumable && !gate.label ? ' has-restart' : ''}`} row top>
          <MetalPill><Focusable
            className="btn btn-capsule btn-play-wide"
            focusKey="TITLE-play"
            onEnter={() => {
              // chunks only: a hint now would race /api/play into a second PlaybackInfo
              if (fastLoad()) preloadHls();
              nav(playPath(t, nextEp?.id));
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
                if (!gate.label && isPlayable(t.availability) && (!nextEp || nextEp.availability.state === 'ready')) warmPlay(source, t.id, nextEp?.id);
                // not on the NAS: Play focused is intent, so the release is resolved (again, if the open was long ago); still nothing is fetched
                else if (!gate.label) resolvePlayFocus(source, t);
              }, PLAY_FOCUS_DWELL_MS);
            }}
          >
            <span className="play-main">
              {gate.label ? comingBadge(isUnreleased(nextEp) ? nextEp : t) || 'Coming soon' : (<><PlayWheel cta={cta} size={26} /> <span className="play-word">{playLabel}</span></>)}
              {/* approved variant A: "Resume · 1h 12m left" on one line inside the pill */}
              {resumable && cta.left && !gate.label ? (
                <span className="play-progress" data-testid="play-left">
                  {' · '}
                  <span className="play-left">{cta.left}</span>
                </span>
              ) : null}
            </span>
            {!(resumable && cta.left) && !playable && !gate.label && t.availability.state === 'preparing' && <span className="btn-sub">Getting ready</span>}
          </Focusable></MetalPill>
          <UnreleasedNote label={gate.label} testId="title-unreleased" />
          {resumable && !gate.label && (
            <Focusable className="btn btn-pill btn-from-start" label="Start from beginning" title="Start from beginning" focusKey="TITLE-restart" onEnter={() => nav(playPath(t, nextEp?.id, { restart: true }))} testId="title-restart">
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
            <Focusable className="btn btn-circle" label="Watch party" focusKey="TITLE-party" onEnter={() => nav(isTvClient() ? partyLobby(t, nextEp?.id) : withParty(playPath(t, nextEp?.id)))} testId="title-party" title="Watch party">
              <Icon name="people" size={22} />
            </Focusable>
          )}
          {notifier && (notifying || t.availability.state === 'requested' || t.availability.state === 'preparing') && (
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
            {notifier && (notifying || t.availability.state === 'requested' || t.availability.state === 'preparing') && (
              <Focusable className={`tmenu-row${notifying ? ' on' : ''}`} label={notifying ? 'Cancel notify me' : 'Notify me when it’s ready'} selected={notifying} onEnter={toggleNotify} testId="menu-notify">
                <span>{notifying ? 'Cancel notify me' : 'Notify me when it’s ready'}</span>
                <Icon name="bell" size={20} />
              </Focusable>
            )}
            <Focusable
              className={`tmenu-row${watched ? ' on' : ''}`}
              label={watched ? 'Mark as unwatched' : 'Mark as watched'}
              selected={watched}
              testId="title-watched"
              onEnter={async () => {
                try {
                  await source.markWatched(t, !watched);
                } catch (e) {
                  return failed('mark it')(e);
                }
                setWatched(!watched);
                invalidateTitles();
                toast(watched ? 'Marked as unwatched' : 'Marked as watched', 'ok');
              }}
            >
              <span>{watched ? 'Mark as unwatched' : 'Mark as watched'}</span>
              <Icon name="eye" size={20} />
            </Focusable>
            <Focusable className="tmenu-row" onEnter={() => (setActionsOpen(false), share())} testId="title-share" label="Share">
              <span>Share</span>
              <Icon name="share" size={20} />
            </Focusable>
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
        {t.kind === 'show' && t.seasons && t.seasons.length > 0 && (
          <TitleSection title="Episodes" id="episodes">
            <Episodes t={t} season={seasonShown} setSeason={setSeason} />
          </TitleSection>
        )}
        {t.collectionId && t.collection && (
          <p className="title-collection">
            <button className="link" onClick={() => nav(`/collection/${encodeURIComponent(t.collectionId!)}`)} data-testid="collection-link">
              Part of the {t.collection} collection →
            </button>
          </p>
        )}
        {t.extras.length > 0 && (
          <TitleSection title="Trailers & Extras" id="extras">
            <FocusSection focusKey="EXTRAS" className="row-track flat" row>
              {t.extras.map((x, i) => (
                <Focusable key={x.id} as="div" focusKey={`EXTRAS-${i}`} className="card land-card fx" onEnter={() => nav(`/play/${encodeURIComponent(t.id)}?extra=${encodeURIComponent(x.kind.toLowerCase())}`)} onPointerMove={pointerTilt} onPointerLeave={pointerLeave}>
                  <FxArt image={proc(x.id, x.title, 'still')} title={x.title} variant="land" w={400}>
                    <div className="land-scrim" />
                  </FxArt>
                  <div className="card-meta">
                    <span className="card-title">{x.title}</span>
                    <span className="card-caption">
                      {x.kind}
                      {x.runtimeMin ? ` · ${formatRuntime(x.runtimeMin)}` : ''}
                    </span>
                  </div>
                </Focusable>
              ))}
            </FocusSection>
          </TitleSection>
        )}
        {t.videos && t.videos.length > 0 && (
          <TitleSection title="Teasers, Clips & More" id="videos">
            <FocusSection focusKey="VIDEOS" className="row-track flat" row testId="videos">
              {t.videos.map((v, i) => (
                <Focusable key={v.key} as="div" focusKey={`VIDEOS-${i}`} className="card land-card fx video-card" onEnter={() => setVideo({ key: v.key, name: v.name })} label={`${v.type}: ${v.name}`} testId={`video-${v.key}`} onPointerMove={pointerTilt} onPointerLeave={pointerLeave}>
                  <FxArt image={{ kind: 'url', url: `https://i.ytimg.com/vi/${v.key}/hqdefault.jpg` }} title={v.name} variant="land" w={400}>
                    <div className="land-scrim" />
                    <span className="video-play" aria-hidden="true"><Icon name="play" size={22} /></span>
                  </FxArt>
                  <div className="card-meta">
                    <span className="card-title">{v.name}</span>
                    <span className="card-caption">{v.type}</span>
                  </div>
                </Focusable>
              ))}
            </FocusSection>
          </TitleSection>
        )}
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
                <Focusable key={p.id} as="div" className="popon-chip" onEnter={() => nav(`/service/${p.id}`)} label={`Popular on ${p.label}`}>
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

function TitleSection({ title, id, children }: { title: string; id: string; children: React.ReactNode }) {
  return (
    <section className="title-section" data-testid={`section-${id}`} aria-label={title}>
      <h2 className="section-title came">{title}</h2>
      {children}
    </section>
  );
}

function Episodes({ t, season, setSeason }: { t: TitleDetail; season: number; setSeason: (n: number) => void }) {
  const hue = useArtHue(titleColourArt(t)); // episode progress in the show's own hue (cached: the page above already read it)
  const nav = useNavigate();
  const { toast } = useApp();
  const s = t.seasons!.find((x) => x.number === season) ?? t.seasons![0];
  const seasonCount = t.seasons!.length;
  const seasonSeen = useRef(season);
  useEffect(() => {
    // keep the row scrolled to the start when switching seasons (not on the first render: Back restores the rail's offset)
    if (seasonSeen.current === season) return;
    seasonSeen.current = season;
    document.querySelector('.episodes-track')?.scrollTo({ left: 0 });
  }, [season]);
  return (
    <div className="episodes">
      <SeasonSelect seasons={t.seasons!} season={season} setSeason={setSeason} />
      <FocusSection focusKey={`EPISODES-${season}`} className="row-track episodes-track" row>
        {s.episodes.map((e, i) => {
          // not aired yet: the server's field (with its date), else the air date alone (a stale cached page / a Jellyfin-listed episode)
          const outAt = outLabel(e.airDate);
          const notOut = isUnreleased(e) || (!e.unreleased && !isOut(e.airDate));
          const out = !notOut;
          const why = notOut ? (isUnreleased(e) ? e.unreleased!.label : `Not released yet — ${outAt}`) : '';
          const gated = gateProps(why, toast);
          const ecta = playCta({ progress: e.user?.progress, played: e.user?.played, runtimeSec: (e.runtimeMin ?? 0) * 60 });
          return (
            <div key={e.id} className="ep-cell">
            <Focusable as="div" focusKey={`EP-${s.number}-${i}`} onArrow={(dir) => (dir === 'up' && seasonCount > 1 ? (setFocus('SEASONS-btn'), false) : true)} className="card episode-tile" onEnter={() => nav(playPath(t, e.id))} {...gated} testId={`episode-${e.season}-${e.number}`} label={`Episode ${e.number}, ${e.title}`}>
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
                {!out && (
                  <span className="ep-soon" data-testid={`episode-soon-${e.season}-${e.number}`}>
                    <Icon name="clock" size={14} /> {why}
                  </span>
                )}
              </div>
            </Focusable>
            <DlEpisodeButton e={e} gated={notOut} />
            </div>
          );
        })}
      </FocusSection>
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
        <FocusSection focusKey="CAST" className="row-track flat cast-track" row>
          {g.items.map((c, i) => (
            <Focusable key={c.personId + c.role} as="div" focusKey={`CAST-${i}`} className="card person-card" onEnter={() => nav(`/person/${encodeURIComponent(c.personId)}${g.chip === 'acting' ? '' : `?role=${g.chip}`}`)} testId={`person-${c.personId}`} label={`${c.name}, ${c.role}`}>
              <span className="person-photo">
                <Art image={c.photo} alt={c.name} fb="person" />
              </span>
              <span className="card-title">{c.name}</span>
              <span className="card-caption">{c.role}</span>
            </Focusable>
          ))}
        </FocusSection>
      </div>
    </div>
  );
}

export function Shelf({ items, focusKey }: { items: TitleSummary[]; focusKey: string }) {
  return (
    <FocusSection focusKey={focusKey} className="row-track flat" row>
      {items.map((x, i) => (
        <PosterCard key={x.id} t={x} focusKey={`${focusKey}-${i}`} />
      ))}
    </FocusSection>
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
          <p>{isUnreleased(t) ? `${t.unreleased!.label}. It can’t be downloaded or played until it’s out.` : 'Not in your library yet. Pressing Play requests it and streams as soon as it lands.'}</p>
        )}
        <p>
          <AvailabilityMark a={t.availability} long unreleased={t.unreleased} />
        </p>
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
function SeasonSelect({ seasons, season, setSeason }: { seasons: NonNullable<TitleDetail['seasons']>; season: number; setSeason: (n: number) => void }) {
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
  if (seasons.length < 2) return <div className="season-picker"><span className="season-single" data-testid="season-single">{cur.name}</span><DlShowMenu /></div>;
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
