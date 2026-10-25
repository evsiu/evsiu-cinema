import { leavesPhrase } from '../../../shared/janitor-policy';
import { useEffect, useRef, useState } from 'react';
import { getTitleCached, invalidateTitle, invalidateTitles } from '../data/prefetch';
import { titlePollActive, titlePollDelayMs } from '../../../shared/prepare-budget';
import { TrailerOverlay } from '../components/TrailerOverlay';
import { titleTrailer } from '../../../shared/links';
import { PLAY_FOCUS_DWELL_MS } from '../../../shared/prewarm';
import { fastLoad, preloadHls, warmPlay } from '../player/warmup';
import { Modal } from '../components/ui';
import { useNavigate, useParams } from 'react-router-dom';
import { isPlayable } from '../../../shared/availability';
import { formatRuntime, remainingLabel } from '../../../shared/resume';
import type { Credit, Episode, PrepareEvent, Rating, TitleDetail, TitleKind, TitleSummary } from '../../../shared/types';
import { useApp, useData } from '../app/context';
import { proc } from '../art/procedural';
import { FxArt, PosterCard, playPath } from '../components/cards';
import { providerBadge } from '../../../shared/catalog/merge';
import { serviceById } from '../../../shared/catalog/services';
import { pointerLeave, pointerTilt } from '../nav/focusfx';
import { Icon } from '../components/Icon';
import { Art, AvailabilityMark, Badge, ErrorNote, ProgressBar, Seal, Spinner } from '../components/ui';
import { Focusable, FocusSection, setFocus, useBackHandler, useInitialFocus } from '../nav/spatial';
import { prefetchPreview, previewPosition, previewsAllowed, TITLE_DELAY_MS, TrailerPreview, useFocusDwell, usePreviewSound } from '../components/Preview';
import { VolumeControl } from '../components/Volume';
import { pageKeys, peekTitle } from '../data/pages';


export function TitlePage() {
  const { type, id } = useParams();
  const kind = (type === 'show' ? 'show' : 'movie') as TitleKind;
  const { source } = useApp();
  const { data, error, reload } = useData(() => getTitleCached(source, kind, id!), [kind, id], pageKeys.title(kind, id!));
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
  const peek = useRef<{ k: string; t?: TitleSummary }>({ k: '' });
  if (peek.current.k !== k) peek.current = { k, t: data ? undefined : peekTitle(kind, id!) };
  if (error) return <ErrorNote error={error} retry={reload} />;
  if (!data) return peek.current.t ? <TitlePeek t={peek.current.t} /> : <Spinner />;
  return <TitleView t={data} key={data.id} enter={!peek.current.t} />;
}

/** The title page's hero from a TitleSummary (backdrop, logo/name, meta, badges, overview) with inert action shapes. */
function TitlePeek({ t }: { t: TitleSummary }) {
  const chip = providerBadge(t, (id) => serviceById(id)?.label ?? id);
  const badges = (t.badges ?? []).map((b) => (b === 'Atmos' ? 'Dolby Atmos' : b));
  const metaBits = [t.year ? String(t.year) : '', t.genres.slice(0, 2).join(', '), t.kind === 'movie' && t.runtimeMin ? formatRuntime(t.runtimeMin) : ''].filter(Boolean);
  const playable = isPlayable(t.availability);
  return (
    <div className="page title-page title-peek" data-testid="title-page-peek" aria-busy="true">
      <div className="title-backdrop" aria-hidden="true">
        <Art image={t.backdrop} eager fb="backdrop" />
        <div className="scrim-left" />
        <div className="scrim-bottom" />
      </div>
      <section className="title-hero">
        {chip && <span className="hero-chip">{chip}</span>}
        {t.logo ? (
          <h1 className="title-logo">
            <Art image={t.logo} alt={t.title} eager w={600} fb="text" />
          </h1>
        ) : (
          <h1 className="title-name">{t.title}</h1>
        )}
        <div className="title-meta">
          <AvailabilityMark a={t.availability} long />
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
          <span className="btn btn-capsule btn-play-wide">
            <span className="play-main">
              <Icon name="play" size={22} /> Play
            </span>
            {!playable && <span className="btn-sub">{t.availability.state === 'preparing' ? 'Preparing' : 'On demand · plays in about a minute'}</span>}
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
  const nav = useNavigate();
  const { source, toast, profile, bump, settings, setSettings } = useApp();
  const [sheet, setSheet] = useState(false);
  const [listed, setListed] = useState(!!t.user?.inMyList);
  const [rating, setRating] = useState<Rating | undefined>(t.user?.rating);
  const [season, setSeason] = useState(() => {
    const ep = t.seasons?.flatMap((s) => s.episodes).find((e) => e.id === t.nextEpisodeId);
    return ep?.season ?? 1;
  });
  const more = useData(() => source.getMoreLikeThis(t.kind, t.id), [t.id], `more:${t.kind}:${t.id}`);

  const nextEp = t.seasons?.flatMap((s) => s.episodes).find((e) => e.id === t.nextEpisodeId);
  const progress = nextEp?.user?.progress ?? (t.kind === 'movie' ? t.user?.progress : undefined);
  const resumable = !!progress && progress > 0.02 && progress < 0.95;
  const playable = isPlayable(t.availability) && (!nextEp || nextEp.availability.state === 'ready');
  let playLabel = resumable ? 'Resume' : 'Play';
  if (t.kind === 'show' && nextEp) playLabel += ` S${nextEp.season} E${nextEp.number}`;
  const runtimeSec = (nextEp?.runtimeMin ?? t.runtimeMin ?? 0) * 60;

  // Round 9 (Edison): opening or focusing a title never requests anything. Titles not on the NAS offer an explicit
  // "Get" (the film / this episode; "Get season" for shows); Play on them asks once in the player ("Get and play now?").
  const getTarget = t.kind === 'show' ? nextEp ?? t.seasons?.find((x) => x.number > 0)?.episodes[0] : undefined;
  const needsGet = (getTarget?.availability ?? t.availability).state === 'ondemand';
  useInitialFocus(needsGet ? 'TITLE-get' : 'TITLE-play', [t.id]);
  // round 11: the trailer crossfades into the backdrop after 1 s with focus (or the pointer) in the hero — at once,
  // continuing from the same moment, when the page was opened from a playing preview (Netflix); leaves with focus
  const heroRef = useRef<HTMLElement>(null);
  const handoff = useRef<{ id: string; on: boolean }>({ id: '', on: false });
  if (handoff.current.id !== t.id) handoff.current = { id: t.id, on: previewPosition(t.id, 5000) !== undefined };
  const pvAllowed = previewsAllowed(settings.autoplayPreviews);
  const pvOn = useFocusDwell(heroRef, handoff.current.on ? 0 : TITLE_DELAY_MS, pvAllowed);
  // the decision and the server's pre-buffer while the 1 s runs
  useEffect(() => void (pvAllowed && prefetchPreview(source, t, true)), [t.id, pvAllowed]); // eslint-disable-line react-hooks/exhaustive-deps
  const [pvStarted, setPvStarted] = useState(false);
  useEffect(() => void (pvOn && setPvStarted(true)), [pvOn]);
  const [pvPlaying, setPvPlaying] = useState(false);
  const pvSound = usePreviewSound(t.id);
  const [getting, setGetting] = useState<{ what: 'item' | 'season'; e?: PrepareEvent } | null>(null);
  const cancelGet = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelGet.current?.(), []);
  const get = (what: 'item' | 'season') => {
    if (getting) return;
    setGetting({ what });
    cancelGet.current = source.prepare(
      t,
      (e) => {
        setGetting({ what, e });
        if (e.step === 'ready') {
          invalidateTitles();
          toast(`${t.title} is ready to play`, 'ok');
          bump();
        }
        // cancelled / unmonitored / failed: say so and offer Get again (no reload needed)
        if (e.step === 'failed') {
          toast(e.message, 'err');
          setGetting(null);
          invalidateTitles();
        }
      },
      what === 'season' ? { season: getTarget?.season ?? 1, lane: 'now' } : { episodeId: getTarget?.id, season: getTarget?.season, lane: 'now' },
    );
  };
  const playFocusTimer = useRef<ReturnType<typeof setTimeout>>();
  const [watched, setWatched] = useState(!!t.user?.played);
  const [bestInfo, setBestInfo] = useState(false);
  const caps = source.caps();

  // round 10 (flow audit): a failed write says so instead of an unhandled rejection with nothing on screen
  const failed = (what: string) => (e: unknown) => toast(`Couldn’t ${what} — ${(e as Error).message || 'try again'}`, 'err');
  const toggleList = async () => {
    try {
      await source.setMyList(t, !listed);
    } catch (e) {
      return failed(listed ? 'remove it from My List' : 'add it to My List')(e);
    }
    setListed(!listed);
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
  // the secondary actions (restart, rating, watched, share, offline) live in one "⋯" menu: the row keeps Play / Get, My List and Trailer
  const [actionsOpen, setActionsOpen] = useState(false);
  useBackHandler(() => (setActionsOpen(false), setFocus('TITLE-more-actions'), true), actionsOpen);
  useEffect(() => {
    if (!actionsOpen) return;
    const away = (e: PointerEvent) => !(e.target as Element).closest?.('.actions-menu, [data-testid="title-actions-more"]') && setActionsOpen(false);
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [actionsOpen]);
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
        const how = await notifier.notifyWhenReady!(t, { lane: 'now' });
        setNotifying(true);
        toast(how === 'push' ? `We’ll notify this device when ${t.title} is ready` : `We’ll let you know in the app when ${t.title} is ready`, 'ok');
      }
      invalidateTitle(t.kind, t.id);
    } catch (e) {
      failed(notifying ? 'cancel the reminder' : 'set the reminder')(e);
    }
  };

  const directors = t.crew.filter((c) => c.department === 'Directing');
  const chip = providerBadge(t, (id) => serviceById(id)?.label ?? id);
  const badges = (t.badges ?? []).map((b) => (b === 'Atmos' ? 'Dolby Atmos' : b));
  const metaBits = [t.year ? String(t.year) : '', t.genres.slice(0, 2).join(', '), t.kind === 'movie' && t.runtimeMin ? formatRuntime(t.runtimeMin) : t.kind === 'show' && t.seasons?.length ? `${t.seasons.length} Season${t.seasons.length > 1 ? 's' : ''}` : ''].filter(Boolean);
  const popularOn = (t.providers ?? []).map((id) => ({ id, label: serviceById(id)?.label ?? id, rank: t.official?.[id] }));
  return (
    <div className={`page title-page${enter ? '' : ' no-enter'}`} data-testid="title-page" data-title-id={t.id}>
      <div className="title-backdrop" aria-hidden="true">
        <Art image={t.backdrop} eager fb="backdrop" />
        {pvStarted && <TrailerPreview key={t.id} t={t} active={pvOn} sound={pvSound.sound} volume={pvSound.volume} onSoundBlocked={pvSound.onBlocked} onPlaying={setPvPlaying} className="title-preview" testId="title-preview" />}
        <div className="scrim-left" />
        <div className="scrim-bottom" />
      </div>
      <section className="title-hero" data-row="" data-top="" ref={heroRef}>
        {chip && <span className="hero-chip">{chip}</span>}
        {t.logo ? (
          <h1 className="title-logo">
            <Art image={t.logo} alt={t.title} eager w={600} fb="text" />
          </h1>
        ) : (
          <h1 className="title-name">{t.title}</h1>
        )}
        <div className="title-meta">
          <AvailabilityMark a={t.availability} long />
          {metaBits.map((m) => (
            <span key={m} className="tm-bit">
              {m}
            </span>
          ))}
          {t.cert && <Badge>{t.cert}</Badge>}
          {badges.map((b) => (
            <Badge key={b}>{b}</Badge>
          ))}
          {t.nasLeaves && (
            <span className="leaving" data-testid="title-nas-leaves" title={t.nasLeaves.why}>
              {t.nasLeaves.episode ? `${t.nasLeaves.episode} leaves` : 'Leaves'} the NAS {leavesPhrase(Date.parse(t.nasLeaves.at), Date.now())}
            </span>
          )}
          {t.leavingOn && <span className="leaving">Leaving {new Date(t.leavingOn).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</span>}
        </div>
        <FocusSection focusKey="TITLE-actions" className="title-actions" row top>
          {needsGet && (
            <Focusable className="btn btn-capsule btn-play-wide btn-get" focusKey="TITLE-get" onEnter={() => get('item')} testId="title-get" label={getting ? 'Getting' : 'Get'}>
              <span className="play-main">
                <Icon name="download" size={22} /> {getting ? (getting.e?.step === 'ready' ? 'Ready' : 'Getting…') : t.kind === 'show' && getTarget ? `Get S${getTarget.season} E${getTarget.number}` : 'Get'}
              </span>
              <span className="btn-sub" data-testid="title-get-status">
                {getting?.e ? `${getting.e.message}${getting.e.progress > 0 && getting.e.progress < 1 ? ` · ${Math.round(getting.e.progress * 100)}%` : ''}` : getting ? 'Asking your indexers…' : 'Downloads it to your NAS · about a minute'}
              </span>
            </Focusable>
          )}
          {needsGet && t.kind === 'show' && !getting && (
            <Focusable className="btn btn-pill" focusKey="TITLE-getseason" onEnter={() => get('season')} testId="title-get-season">
              Get season {getTarget?.season ?? 1}
            </Focusable>
          )}
          <Focusable
            className={`btn ${needsGet ? 'btn-capsule' : 'btn-capsule btn-play-wide'}`}
            focusKey="TITLE-play"
            onEnter={() => {
              // chunks only: a hint now would race /api/play into a second PlaybackInfo
              if (fastLoad()) preloadHls();
              nav(playPath(t, nextEp?.id));
            }}
            testId="title-play"
            onFocused={() => {
              clearTimeout(playFocusTimer.current);
              // Play focused ≥ 600 ms = intent → pre-warm (also the next episode's season for shows)
              playFocusTimer.current = setTimeout(() => {
                if (!document.activeElement?.closest('[data-testid="title-play"]')) return;
                // a Ready title only: its head + PlaybackInfo into the BFF's RAM from the NAS's own disk, player + hls.js
                // chunks loaded (player/warmup.ts). Never a request / download (round 9).
                if (isPlayable(t.availability) && (!nextEp || nextEp.availability.state === 'ready')) warmPlay(source, t.id, nextEp?.id);
              }, PLAY_FOCUS_DWELL_MS);
            }}
          >
            <span className="play-main">
              <Icon name="play" size={22} /> {playLabel}
            </span>
            {resumable ? (
              <span className="play-progress">
                <ProgressBar value={progress!} />
                <span>{remainingLabel(progress! * runtimeSec, runtimeSec)}</span>
              </span>
            ) : (
              !playable && <span className="btn-sub">{t.availability.state === 'preparing' ? 'Preparing' : 'On demand · plays in about a minute'}</span>
            )}
          </Focusable>
          <Focusable className="btn btn-circle" label={listed ? 'Remove from My List' : 'Add to My List'} onEnter={toggleList} testId="title-mylist" selected={listed}>
            <Icon name={listed ? 'check' : 'plus'} size={24} />
          </Focusable>
          {trailer && (
            <Focusable
              className="btn btn-circle"
              label="Trailer"
              focusKey="TITLE-trailer"
              onEnter={() => (trailer.kind === 'youtube' ? setYtOpen(true) : nav(`/play/${encodeURIComponent(t.id)}?extra=trailer`))}
              testId="title-trailer"
            >
              <Icon name="trailer" size={22} />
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
            label="More actions: rate, mark watched, share"
            selected={actionsOpen}
            testId="title-actions-more"
            onEnter={() => {
              setActionsOpen((o) => !o);
              setTimeout(() => setFocus('ACTIONS-first'), 30);
            }}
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
          {actionsOpen && (
            <FocusSection focusKey="ACTIONS" className="actions-menu glass" testId="actions-menu" boundary>
              {resumable && (
                <Focusable className="season-opt" focusKey="ACTIONS-first" onEnter={() => (setActionsOpen(false), nav(playPath(t, nextEp?.id, { restart: true })))} testId="title-restart">
                  <span>Play from beginning</span>
                  <Icon name="restart" size={18} />
                </Focusable>
              )}
              {(['up', 'love', 'down'] as Rating[]).map((r, k) => (
                <Focusable key={r} focusKey={!resumable && k === 0 ? 'ACTIONS-first' : undefined} className={`season-opt rate${rating === r ? ' on' : ''}`} onEnter={() => rate(r)} selected={rating === r} testId={`rate-${r}`} label={{ down: 'Not for me', up: 'I like this', love: 'Love this!' }[r]}>
                  <span>{{ down: 'Not for me', up: 'I like this', love: 'Love this!' }[r]}</span>
                  <Icon name={r === 'down' ? 'thumbDown' : r === 'up' ? 'thumbUp' : 'love'} size={18} />
                </Focusable>
              ))}
              <Focusable
                className={`season-opt${watched ? ' on' : ''}`}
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
                <Icon name="eye" size={18} />
              </Focusable>
              <Focusable className="season-opt" onEnter={() => (setActionsOpen(false), share())} testId="title-share" label="Share">
                <span>Share</span>
                <Icon name="share" size={18} />
              </Focusable>
              {t.kind === 'movie' && isPlayable(t.availability) && source.mode === 'mock' && (
                <Focusable
                  className="season-opt only-touch"
                  testId="title-download"
                  label="Download"
                  onEnter={() => {
                    setActionsOpen(false);
                    source.queueDownload({ titleId: t.id, label: t.title, sizeMb: Math.round((t.source?.sizeGb ?? 4) * 120) });
                    toast('Downloading for offline', 'ok');
                  }}
                >
                  <span>Download for offline</span>
                  <Icon name="download" size={18} />
                </Focusable>
              )}
            </FocusSection>
          )}
        </FocusSection>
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
            <Episodes t={t} season={season} setSeason={setSeason} />
          </TitleSection>
        )}
        {t.lanes && (
          <TitleSection title="How to Watch" id="lanes">
            <FocusSection focusKey="TITLE-lanes" className="lanes" row testId="lanes">
              {t.lanes.map((l) => (
                <Focusable
                  key={l.lane}
                  as="div"
                  className={`lane lane-${l.lane}`}
                  testId={`lane-${l.lane}`}
                  label={`${l.label}: ${l.video}, ${l.audio}`}
                  onEnter={() => {
                    if (l.lane === 'best' && l.lossless && !caps.losslessBitstream) setBestInfo(true);
                    else nav(playPath(t, undefined, { lane: l.lane }));
                  }}
                >
                  <span className="lane-head">
                    <span className="lane-label">{l.label}</span>
                    <AvailabilityMark a={l.availability} compact />
                  </span>
                  <span className="lane-spec">{l.video}</span>
                  <span className="lane-spec">{l.audio}</span>
                  <span className="lane-meta mono">
                    {[l.container, l.sizeGb ? `${l.sizeGb} GB` : '', l.bitrateMbps ? `~${l.bitrateMbps} Mb/s avg${l.peakMbps ? ` · peaks ${l.peakMbps}` : ''}` : ''].filter(Boolean).join(' · ')}
                  </span>
                  {l.lane === 'best' && l.lossless && !caps.losslessBitstream && <span className="lane-note">Lossless audio needs a player like a Shield</span>}
                </Focusable>
              ))}
            </FocusSection>
            <FocusSection focusKey="TITLE-quality" className="quality-chips" row testId="quality-chips">
              <span className="muted">Quality</span>
              {(['auto', '1080p', '720p', 'original'] as const).map((q) => {
                const on = (settings.quality ?? 'auto') === q;
                return (
                  <Focusable key={q} className={`chip${on ? ' on' : ''}`} selected={on} label={`Streaming quality: ${q}`} onEnter={() => setSettings({ ...settings, quality: q })} testId={`title-quality-${q}`}>
                    {q === 'auto' ? 'Auto' : q === 'original' ? 'Original' : q}
                  </Focusable>
                );
              })}
            </FocusSection>
            {t.collectionId && t.collection && (
              <p className="title-collection">
                <button className="link" onClick={() => nav(`/collection/${encodeURIComponent(t.collectionId!)}`)} data-testid="collection-link">
                  Part of the {t.collection} collection →
                </button>
              </p>
            )}
          </TitleSection>
        )}
        {t.extras.length > 0 && (
          <TitleSection title="Trailers & Extras" id="extras">
            <FocusSection focusKey="EXTRAS" className="row-track flat" row>
              {t.extras.map((x, i) => (
                <Focusable key={x.id} as="div" focusKey={`EXTRAS-${i}`} className="card land-card fx" onEnter={() => nav(`/play/${encodeURIComponent(t.id)}?extra=${encodeURIComponent(x.kind.toLowerCase())}`)} onPointerMove={pointerTilt} onPointerLeave={pointerLeave}>
                  <FxArt image={proc(x.id, x.title, 'still')} title={x.title} variant="land" w={400}>
                    <div className="land-scrim" />
                    <span className="land-title">{x.title}</span>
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
        {t.cast.length + t.crew.length > 0 && (
          <TitleSection title="Cast & Crew" id="cast">
            <CastRow credits={[...t.cast, ...t.crew]} />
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
      <BestQualityExplainer open={bestInfo} onClose={() => setBestInfo(false)} t={t} />
      {ytOpen && trailer?.kind === 'youtube' && <TrailerOverlay ytKey={trailer.key} title={t.title} onClose={() => setYtOpen(false)} />}
      <Modal open={sheet} onClose={() => setSheet(false)} title={t.title} focusKey="SHEET">
        <div className="about-sheet" data-testid="about-sheet">
          {t.tagline && <p className="tagline">{t.tagline}</p>}
          <p>{t.overview}</p>
          {t.cast.length > 0 && <p className="muted small">Starring {t.cast.slice(0, 8).map((c) => c.name).join(', ')}</p>}
          <Focusable className="btn btn-wide" focusKey="SHEET-close" onEnter={() => setSheet(false)}>
            Close
          </Focusable>
        </div>
      </Modal>
    </div>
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
  const nav = useNavigate();
  const { source, toast, bump } = useApp();
  const s = t.seasons!.find((x) => x.number === season) ?? t.seasons![0];
  const seasonCount = t.seasons!.length;
  useEffect(() => {
    // keep the row scrolled to the start when switching seasons
    document.querySelector('.episodes-track')?.scrollTo({ left: 0 });
  }, [season]);
  // round 10: per-episode Get — an On-demand episode opens a small sheet: Play (asks once in the player), Get this
  // episode, Get the whole season. Each Get shows its own progress on the tile.
  const [sheetFor, setSheetFor] = useState<Episode | null>(null);
  const [gets, setGets] = useState<Record<string, PrepareEvent | null>>({});
  const cancels = useRef<(() => void)[]>([]);
  useEffect(() => () => cancels.current.forEach((c) => c()), []);
  const getEpisodes = (eps: Episode[], opts: { episodeId?: string; season: number }) => {
    setGets((g) => ({ ...g, ...Object.fromEntries(eps.map((e) => [e.id, null])) }));
    cancels.current.push(
      source.prepare(
        t,
        (ev) => {
          setGets((g) => ({ ...g, ...Object.fromEntries(eps.map((e) => [e.id, ev])) }));
          if (ev.step === 'ready') {
            invalidateTitles();
            toast(opts.episodeId ? `S${eps[0].season} E${eps[0].number} is ready to play` : `Season ${opts.season} is ready`, 'ok');
            bump();
          }
          if (ev.step === 'failed') {
            toast(ev.message, 'err');
            setGets((g) => {
              const n = { ...g };
              for (const e of eps) delete n[e.id];
              return n;
            });
          }
        },
        { ...opts, lane: 'now' },
      ),
    );
  };
  const status = (e: Episode): string | null => {
    if (!(e.id in gets)) return null;
    const ev = gets[e.id];
    if (!ev) return 'Asking your indexers…';
    if (ev.step === 'ready') return 'Ready';
    return `${ev.message}${ev.progress > 0 && ev.progress < 1 ? ` · ${Math.round(ev.progress * 100)}%` : ''}`;
  };
  const onDemand = (e: Episode) => e.availability.state === 'ondemand' && !(e.id in gets);
  return (
    <div className="episodes">
      <SeasonSelect seasons={t.seasons!} season={season} setSeason={setSeason} />
      <FocusSection focusKey={`EPISODES-${season}`} className="row-track episodes-track" row>
        {s.episodes.map((e, i) => {
          const st = status(e);
          return (
            <Focusable key={e.id} as="div" focusKey={`EP-${s.number}-${i}`} onArrow={(dir) => (dir === 'up' && seasonCount > 1 ? (setFocus('SEASONS-btn'), false) : true)} className="card episode-tile" onEnter={() => (onDemand(e) ? setSheetFor(e) : nav(playPath(t, e.id)))} testId={`episode-${e.season}-${e.number}`} label={`Episode ${e.number}, ${e.title}${onDemand(e) ? ', on demand' : ''}`}>
              <div className="card-art land">
                <Art image={e.still} />
                <div className="land-scrim" />
                {e.user?.played && <span className="watched-mark">Watched</span>}
                {e.user?.progress ? <ProgressBar value={e.user.progress} className="on-art" /> : null}
              </div>
              <div className="ep-meta">
                <span className="ep-num">Episode {e.number}</span>
                <span className="card-title">{e.title}</span>
                <span className="card-caption">{formatRuntime(e.runtimeMin)}</span>
                <p className="ep-overview">{e.overview}</p>
                {st ? (
                  <span className="ep-status" data-testid={`episode-status-${e.season}-${e.number}`} role="status">
                    <span className="avail-mark mark-wait" aria-hidden="true" /> {st}
                  </span>
                ) : e.availability.state !== 'ready' ? (
                  <AvailabilityMark a={e.availability} compact />
                ) : source.mode !== 'mock' ? null : (
                  <button
                    className="ep-download only-touch"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      source.queueDownload({ titleId: t.id, episodeId: e.id, label: `${t.title} S${e.season}E${e.number}`, sizeMb: 900 });
                      toast(`Downloading S${e.season}E${e.number}`, 'ok');
                    }}
                  >
                    <Icon name="download" size={16} /> Download
                  </button>
                )}
              </div>
            </Focusable>
          );
        })}
      </FocusSection>
      <Modal open={!!sheetFor} onClose={() => setSheetFor(null)} title={sheetFor ? `S${sheetFor.season} E${sheetFor.number} · ${sheetFor.title}` : ''} focusKey="EPSHEET">
        {sheetFor && (
          <div className="ep-sheet" data-testid="episode-sheet">
            <p className="muted">Not on your NAS yet. Get it now (about a minute), or play and it’s fetched first.</p>
            <FocusSection focusKey="EPSHEET-actions" className="ep-sheet-actions">
              <Focusable className="btn btn-capsule" focusKey="EPSHEET-get" onEnter={() => (getEpisodes([sheetFor], { episodeId: sheetFor.id, season: sheetFor.season }), setSheetFor(null))} testId="episode-get">
                <Icon name="download" size={20} /> Get this episode
              </Focusable>
              <Focusable className="btn btn-pill" onEnter={() => (setSheetFor(null), nav(playPath(t, sheetFor.id)))} testId="episode-play">
                <Icon name="play" size={20} /> Get and play
              </Focusable>
              <Focusable className="btn btn-pill" onEnter={() => (getEpisodes(s.episodes.filter(onDemand), { season: sheetFor.season }), setSheetFor(null))} testId="episode-get-season">
                Get season {sheetFor.season}
              </Focusable>
              <Focusable className="btn-text" onEnter={() => setSheetFor(null)} testId="episode-cancel">
                Cancel
              </Focusable>
            </FocusSection>
          </div>
        )}
      </Modal>
      <EpSheetFocus open={!!sheetFor} />
    </div>
  );
}

function EpSheetFocus({ open }: { open: boolean }) {
  useInitialFocus(open ? 'EPSHEET-get' : null, [open]);
  return null;
}

function CastRow({ credits }: { credits: Credit[] }) {
  const nav = useNavigate();
  return (
    <FocusSection focusKey="CAST" className="row-track flat cast-track" row>
      {credits.map((c, i) => (
        <Focusable key={c.personId + c.role} as="div" focusKey={`CAST-${i}`} className="card person-card" onEnter={() => nav(`/person/${encodeURIComponent(c.personId)}`)} testId={`person-${c.personId}`} label={`${c.name}, ${c.role}`}>
          <span className="person-photo">
            <Art image={c.photo} alt={c.name} fb="person" />
          </span>
          <span className="card-title">{c.name}</span>
          <span className="card-caption">{c.role}</span>
        </Focusable>
      ))}
    </FocusSection>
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
      {cols.map((c, i) => (
        <Focusable key={i} as="div" className="details-col" focusKey={`DETAILS-${i}`}>
          {c.filter(([, v]) => v).map(([k, v]) => (
            <div key={k} className="info-pair">
              <h3>{k}</h3>
              <p>{v}</p>
            </div>
          ))}
        </Focusable>
      ))}
      <Focusable as="div" className="details-col mono source-col" focusKey="DETAILS-3">
        <h3>On your NAS</h3>
        {t.source ? (
          <>
            <p>{t.source.container}</p>
            <p>{t.source.video}</p>
            <p>{t.source.audio}</p>
            {t.source.sizeGb ? <p>{t.source.sizeGb} GB · {t.source.bitrateMbps} Mb/s</p> : null}
            {t.source.path && <p className="path">{t.source.path}</p>}
          </>
        ) : (
          <p>Not on the NAS yet. Pressing Play requests it and streams as soon as it lands.</p>
        )}
        <p>
          <AvailabilityMark a={t.availability} long />
        </p>
      </Focusable>
    </FocusSection>
  );
}

/** Best quality on a device that can't bitstream lossless audio: explain, offer handoff to a lossless-capable player. */
function BestQualityExplainer({ open, onClose, t }: { open: boolean; onClose: () => void; t: TitleDetail }) {
  const { source, toast } = useApp();
  const nav = useNavigate();
  const [devices, setDevices] = useState<import('../../../shared/types').RemoteDevice[]>([]);
  useEffect(() => {
    if (open) void source.remoteDevices().then(setDevices).catch(() => setDevices([]));
  }, [open, source]);
  const shield = devices.find((d) => d.lossless && !d.isSelf);
  const caps = source.caps();
  const where = caps.cls === 'tizen' ? 'this TV' : 'this browser';
  return (
    <Modal open={open} onClose={onClose} title="Best quality" focusKey="BEST">
      <div className="explainer" data-testid="best-explainer">
        <p>
          Lossless audio (TrueHD Atmos, DTS-HD MA) needs a player like a Shield; on {where} you'll get{' '}
          <strong>{caps.audio.eac3 ? 'E-AC-3 Atmos' : 'AAC 5.1'}</strong>
          {caps.audio.eac3 ? ' (the Play-now version already has it)' : ''}.
        </p>
        <p className="muted small">
          {caps.cls === 'tizen'
            ? 'Samsung TV apps can’t bitstream TrueHD and Samsung has no DTS, so Jellyfin would convert the remux’s audio to E-AC-3 5.1 (no Atmos objects). The 4K picture stays untouched.'
            : 'Browsers can’t bitstream lossless audio to a receiver, so Jellyfin converts it.'}
        </p>
        <div className="menu-list">
          {shield && (
            <Focusable
              className="btn btn-primary btn-wide"
              focusKey="BEST-send"
              testId="send-to-shield"
              onEnter={async () => {
                try {
                  await source.handoff(shield.id, t.id, { lane: 'best', startSec: t.user?.positionSec });
                } catch (e) {
                  // the sheet stays open: Play here / Play now are still one press away
                  toast(`Couldn’t send it to ${shield.name} — ${(e as Error).message || 'try again'}`, 'err');
                  return;
                }
                toast(`Playing on ${shield.name}`, 'ok');
                onClose();
              }}
            >
              <Icon name="share" size={18} /> Send to {shield.name}
            </Focusable>
          )}
          <Focusable className="btn btn-wide" onEnter={() => (onClose(), nav(playPath(t, undefined, { lane: 'best' })))} testId="best-play-here">
            <Icon name="play" size={18} /> Play here anyway
          </Focusable>
          <Focusable className="btn btn-wide" onEnter={() => (onClose(), nav(playPath(t)))}>
            Play now version (E-AC-3 Atmos)
          </Focusable>
        </div>
      </div>
      <BestFocus open={open} hasShield={!!shield} />
    </Modal>
  );
}

function BestFocus({ open, hasShield }: { open: boolean; hasShield: boolean }) {
  useInitialFocus(open ? (hasShield ? 'BEST-send' : 'BEST') : null, [open, hasShield]);
  return null;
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
    setSeason(n);
    setOpen(false);
    setTimeout(() => setFocus('SEASONS-btn'), 0);
  };
  if (seasons.length < 2) return <div className="season-picker"><span className="season-single" data-testid="season-single">{cur.name}</span></div>;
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
    </div>
  );
}
