import { disablePlatformAudio } from '../quality/detect';
import { noteFileDirect } from '../quality/fileDirect';
import { clockMarks, clockRenders } from './clockTick';
import { useMediaSession } from './mediaSession';
import { AdBreak } from './AdBreak';
import { adsPerBreak, pickFit, playableAds } from './ads';
import { bestAudio, type AudioRendition } from './audioPick';
import { AdSampler, loadGeo, saveGeo, type AdGeo } from './adCover';
import { AdMemory, breakTick, planBreaks, suggestEveryMin } from '../../../shared/ad-breaks';
import { adSpans, spanAt, type AdSpan } from '../../../shared/ad-spans';
import { isSportsLive } from '../../../shared/sports-ads';
import { AIM_REST_MS, AIM_STEP_SEC, aimNeeded, aimUrl } from '../../../shared/seek-aim';
import { inYourOrder } from '../../../shared/track-order';
import { SubtitleColumn } from './SubtitleColumn';
import { languageNotes } from '../../../shared/subs/language-notes';
import { effectivePrefs, subtitleMode, withTitlePref, yourLanguage } from '../../../shared/title-prefs';
import { startSubtitleTrack, subtitleLangFor } from '../../../shared/subtitle-pick';
import { lang2, lang3 } from '../../../shared/quality/audio';
import { langName } from '../../../shared/lang-names';
import { audioWarmUrls } from '../../../shared/audio-warm';
import { enableNativeAudio, hlsJsAudioOrdinal, nativeAudioOrdinal, nativeHlsAudioOrdinal, type NativeAudioTrack } from './nativeAudio';
import { readVolume } from './watchControls';
import type Hls from 'hls.js';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { canFloat, usePlayRoute } from './PlayDock';
import { isPlayable } from '../../../shared/availability';
import { isUnreleased } from '../../../shared/release-gate';
import { audioEffectsAvailable, QUALITY_STEPS, qualityLabel, stepsForScreen, type StreamingQuality } from '../../../shared/quality/caps';

import { activeSegment, formatClock, progressReportDue, trickplayTile } from '../../../shared/resume';
import { positionTrusted } from '../../../shared/resume-guard';
import { everyEpisode, pickSeasons, withSpecials } from '../data/specials';
import type { CinemaSource, AdInfo, Episode, LiveChannel, LiveProgram, MediaSegment, PlaybackSession, PrepareEvent, RemoteDevice, Settings, TitleDetail, TitleSummary, WarmInfo, WatchGroup } from '../../../shared/types';
import { attachAss, attachCueWindows, attachPgs, attachPgsWindows, attachCueOverlay, attachVttOverlay, cueTrackFor, setCueLift, type Dispose, type SubsWait } from './subs';
import { guardTextTracks } from './trackGuard';
import { useApp } from '../app/context';
import { Icon } from '../components/Icon';
import { Art, GlassLoader, Modal } from '../components/ui';
import { artRaw, shownArt } from '../components/art';
import type { ImageRef } from '../../../shared/types';
import '../styles/player-stage.css';
import { getTitleCached, invalidateTitles } from '../data/prefetch';
import { classifyKey, decideKey } from './playerKeys';
import { isTypingKey, readKeyEnv } from './playerFocus';
import { doesFocusableExist, Focusable, FocusSection, getCurrentFocusKey, setFocus, useBackHandler, useInitialFocus } from '../nav/spatial';
import { takeFocusWhenQuiet } from '../nav/okPress';
import { applyAudioFx, releaseAudioFx } from './audioFx';
import { bufferedTo, sitting, SkipJoiner, SKIP_JOIN_MS, StepLander, STEP_REST_MS, type Sleep } from './sitting';
import { PrepareView } from './PrepareView';
import { BASE_FX, FINISH_LOOK_MS, FINISH_PLAIN_MS, FINISH_SAFETY_MS, swarmStill, tickTooSlow } from '../fx/prepareFx';
import { isNoRelease, isNotReleased } from '../../../shared/prepare-stage';
import type { Stamped } from '../../../shared/prepare-budget';
import { LiveBar, liveLineup, useZap } from './LiveBar';
import { fastLoad, preloadHls } from './warmup';
import { resolveEpisodeAhead, resolveItemAhead } from '../data/resolve';
import { currentLinkMbps, liveHlsConfig, progressiveOffForEncrypted } from './liveStart';
import { linkSampler } from '../data/link';
import { framesDecoded, soundDecoded } from './engineFacts';
import { attachStream, forceHlsJs, needsHlsJs, setAdsNeedHlsJs } from './hls';
import { longPartyLink, partyHub, partyRelay, shortPartyLink, usePartyShareLink } from '../party/session';
import { isTvClient } from '../art/loader';
import { quietPictures } from '../art/quiet';
import { usePartyView } from '../party/usePartyView';
import { PartyBubble, PartyNotes, PartyPanel, PartyQr, savedPanelW } from '../party/PartyPanel';
import type { PartyTitle } from '../../../shared/party';
import { diagnoseStream } from './diagnose';
import { liveAdsActive, liveNativeBlock } from '../native/liveGate';
import { hasNativeAds, hasNativeLive, hasNativePlayer, hasNativeVodAds, leaveLinkedVisit } from '../native/bridge';
import { dropNativePlay, handOffToNative, leavePlay, vodAdsActive, type NativeHandoffOpts } from '../native/handoff';
import { backoffMs, clockRan, DEFAULT_RECOVERY, faultFromMediaError, faultFromStatus, healthyFrom, loadedAhead, RecoveryPolicy, shouldSeekAgain, shouldUnstick, type RecoveryAction, type RecoveryOptions } from '../../../shared/player-recovery';
import { AvPlayElement, avplayAvailable, preferAvPlay, setPreferAvPlay } from './avplay';
import { castAvailable, castSession } from './cast';
import { initTizenVoice, setVoicePlayer } from '../native/voice';
import { rampVolume, VolumeControl, volumeSliderAllowed } from '../components/Volume';
import { playerGain } from '../components/previewGain';
import { save } from '../data/store';
import { reauth } from '../app/reauth';
import { crumb, sendClientLog } from '../app/crumbs';
import { creditsStart, endOfPlay, inCredits } from '../../../shared/up-next-rules';
import { behindLabel, liveResumeTarget, liveSpan as liveSpanOf, liveTolerance, mergeProgrammes, pauseNote, pauseTimeLeft, programmeOnScreen, startOverTarget, timeOfPosition, LiveWindowSmoother, type ClockedPiece } from './liveTimeshift';
import { QualityGovernor, levelLabel } from './qualityGovernor';
import { fetchEpisodeId, nextPrewarmDue } from '../../../shared/prewarm';
import { PlayerVenue } from './PlayerVenue';
import { hoverNone, pictureClick, canFullscreen, isFullscreen, toggleFullscreen } from './pictureClick';
import { KEY_LIST, letterAct, type LetterAct } from './letterKeys';
import { mainSubtitles } from '../../../shared/subtitle-list';
import { isPhone, isTvLayout } from '../app/layout';
import '../styles/player-mid.css';
import '../styles/player-freeze.css';
import '../styles/player-browser.css';
import '../styles/party.css';
import { useTitleLoaderPalette } from '../fx/useTitleLoaderPalette';
import { behindOf, type Behind } from '../fx/loaderPalette';
import type { FxInput } from '../fx/swarmFx';
import { MetalPill } from '../fx/Libs';
import { engineOf, watchPlay } from './playReport';

// consecutive autoplayed episodes, for "Still watching?"
let autoplayStreak = 0;

type Phase = 'loading' | 'preparing' | 'smart' | 'buffering' | 'resume' | 'playing' | 'error';

const w = window as unknown as Record<string, unknown>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** a converted film above this (Mbps) starts only once the line is measured: ≤ 1 s, and nothing when the title page did it */
const PROBE_CONVERT_MBPS = 8;
/** the NAS head start cached nothing new for this long: start anyway (the player buffers on its own) */
const STALL_START_MS = 12_000;

/** the line measured with nothing else on it (≤ 1.5 s); null = it gave no answer */
async function measureQuietly(source: CinemaSource): Promise<number | null> {
  const resume = quietPictures();
  try {
    return await Promise.race([source.clientLinkMbps({ probe: true, force: true }).catch(() => null), sleep(1500).then(() => null)]);
  } finally {
    resume();
  }
}

/** best-effort breadcrumb to the BFF log (why a player is reconnecting): never throws, never blocks playback */
/** a live session's programmes as the play answer knows them (now / next; the guide adds the rest) */
function liveSeed(s: PlaybackSession): LiveProgram[] {
  return s.live ? [s.live.now, s.live.next].filter((p): p is LiveProgram => !!p) : [];
}

function breadcrumb(what: string, detail: Record<string, unknown>): void {
  crumb('p:' + what, detail.details ?? detail.code ?? detail.t); // ring entry + the post carries the recent trail (app/crumbs.ts)
  sendClientLog(what, detail);
}

type LiveDetails = { fragments?: unknown[]; targetduration?: number };

export default function PlayerPage() {
  // inside the dock the route comes from its context (so the player outlives the page); standalone it is the router's
  const dock = usePlayRoute();
  const rp = useParams();
  const [rqs] = useSearchParams();
  const rnav = useNavigate();
  const id = dock ? dock.id : rp.id;
  const qs = dock ? dock.qs : rqs;
  const episodeId = qs.get('episode') ?? undefined;
  const restart = qs.get('restart') === '1';
  /** arrived by Next episode / autoplay: carries on by itself (from where that episode was left, if it was), no "Resume?" question */
  const flow = qs.get('flow') === '1';
  // a play that did not arrive by Next / autoplay starts the "Still watching?" count afresh (the counter outlives the player, and a
  // streak left over from last night used to ask after one episode today)
  useEffect(() => {
    if (!flow) autoplayStreak = 0;
  }, [id, episodeId, flow]);
  const extra = qs.get('extra') ?? (qs.get('event') ? 'event' : qs.get('channel') ? 'live' : undefined);
  const { source, settings, setSettings, toast, bump } = useApp();
  const bumpRef = useRef(bump);
  bumpRef.current = bump;
  const outerSettings = useRef(settings);
  outerSettings.current = settings;
  const nav = dock ? dock.nav : rnav;
  const [phase, setPhase] = useState<Phase>('loading');
  const [title, setTitle] = useState<TitleDetail | null>(null);
  const [session, setSession] = useState<PlaybackSession | null>(null);
  const sessionRef = useRef<PlaybackSession | null>(null);
  sessionRef.current = session;
  const [error, setError] = useState('');
  // the phone has no console: when playback gives up, tell the server what happened (device, address, recovery steps)
  useEffect(() => {
    if (phase !== 'error' || !error) return;
    const t = setTimeout(() => {
      const rec = ((w.__evsiuRecovery as { log?: RecoveryLogEntry[] } | undefined)?.log ?? []).slice(-20);
      const v = document.querySelector('video');
      sendClientLog('player-gave-up', { error, id, page: location.host, online: navigator.onLine, mediaError: v?.error ? { code: v.error.code, message: v.error.message } : null, rec });
    }, 1500); // after the "why" sentence (diagnoseStream) has been appended
    return () => clearTimeout(t);
  }, [phase, error]); // eslint-disable-line react-hooks/exhaustive-deps
  const [events, setEvents] = useState<PrepareEvent[]>([]);
  const [stamps, setStamps] = useState<Stamped[]>([]);
  const [warm, setWarm] = useState<WarmInfo | null>(null);
  /** bumped by "Search again" on the not-available state: re-runs the prepare effect (a fresh EpisodeSearch) */
  const [retryN, setRetryN] = useState(0);
  /** set when the preparing screen reached "ready": the swarm calls it once its tick has formed and handed off (PrepareView onFinished) */
  const finishRef = useRef<(() => void) | null>(null);
  const [bufferLeft, setBufferLeft] = useState(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      // Back while the native player was still opening (a next episode or a zap stays on /play)
      if (!location.pathname.startsWith('/play')) dropNativePlay();
    };
  }, []);
  // the dock keeps the ads already shown across its players (one per target, PlayDock playTargetKey); standalone, this player's own
  const adMem = useRef(dock?.adMem ?? new AdMemory());
  // ---- recovery (shared/player-recovery.ts): one policy per play, surviving the re-created sessions ----
  const [reconnecting, setReconnecting] = useState<string | null>(null);
  const [, setRetryAt] = useState<number | null>(null);
  const [signInAgain, setSignInAgain] = useState(false);
  const policy = useRef<RecoveryPolicy | null>(null);
  const resessioning = useRef(false);
  /** the last picture of a session being replaced by a recovery restart; read once by the next VideoPlayer as it mounts */
  const carryStill = useRef<Still | null>(null);
  /** the replaced session was paused (an audio switch while paused): the next VideoPlayer opens paused on that frame */
  const carryPaused = useRef(false);
  // the new VideoPlayer has read it while rendering: the next session (an audio or quality switch) starts without it
  useEffect(() => void ((carryStill.current = null), (carryPaused.current = false)), [session?.playSessionId]);
  const avcOnly = useRef(false);
  /** this title's file did not play as it is on this TV: every later session of this play is repackaged */
  const remuxOnly = useRef(false);
  const policyFor = (protocol: 'hls' | 'direct'): RecoveryPolicy => {
    const opts: RecoveryOptions = { ...DEFAULT_RECOVERY, ...((w.__evsiuRecoveryOpts as Partial<RecoveryOptions> | undefined) ?? {}) };
    if (!policy.current || policy.current.protocol !== protocol) policy.current = new RecoveryPolicy(protocol, opts, policy.current?.resessionCount ?? 0);
    return policy.current;
  };

  /** the native player gave up on a session (past its own retries): resession() below carries on from `pos` */
  const nativeFault = useRef<NativeHandoffOpts['onFault']>(undefined);
  /** leaves the player the right way (set below, once the title is known) */
  const backRef = useRef<() => void>(() => leavePlay(navRef.current));
  /** a language picked in the native player: remembered for this title like a pick in the web player */
  const rememberAudio = useRef((s: PlaybackSession, index: number) => {
    const t = s.audioTracks.find((a) => a.index === index);
    if (t?.language && lang3(t.language) !== 'und') setSettings(withTitlePref(outerSettings.current, s.titleId, { audioLang: lang2(t.language) }));
  });
  const rememberSub = useRef((s: PlaybackSession, index: number) => {
    const t = s.subtitleTracks.find((x) => x.index === index);
    if (index === -1 || t) setSettings(withTitlePref(outerSettings.current, s.titleId, { subtitleLang: t ? lang2(t.language) : 'off' }));
  });
  const nativeSetting = useRef((key: string, value: string) => {
    if (!['subtitleMode', 'subtitleSize', 'subtitleStyle'].includes(key)) return;
    const next = { ...outerSettings.current, [key]: value } as Settings;
    setSettings(next);
    // a session recovered later in this play is handed over with the new choice
    if (nativeOpts.current) nativeOpts.current = { ...nativeOpts.current, settings: next, subtitleMode: subtitleMode(next) };
  });
  /** what the last native hand-off was told, so a recovered session is handed over the same way */
  const nativeOpts = useRef<NativeHandoffOpts | null>(null);
  const navRef = useRef(nav);
  navRef.current = nav;
  /** a play the server started (its transcode may be running) that is still waiting on the smart-start card: ended if the
   *  person leaves before it reaches the player, so its ffmpeg doesn't keep reading the file */
  const unclaimed = useRef<PlaybackSession | null>(null);
  /** the play asked for the moment Preparing said "ready", while the loader is still drawing its tick: begin() takes it, or it is ended */
  const early = useRef<Promise<PlaybackSession | null> | null>(null);
  /** the server's first answer on "can it start now?" for that early play, asked right behind it */
  const earlyPlan = useRef<Promise<WarmInfo | null> | null>(null);
  /** burned-in subtitles the person asked for stay in the picture through a reconnect */
  const burned = (): { subtitleIndex?: number; burnInSubtitles?: boolean } => {
    const i = sessionRef.current ? sitting.burnFor(sessionRef.current.itemId) : null;
    return i === null ? {} : { subtitleIndex: i, burnInSubtitles: true };
  };
  const afterStart = useCallback((s: PlaybackSession) => {
    // left (Back) while the server was still answering: the play ends here. It used to open the native player anyway, over whatever
    // page was on screen by then, and closing that player went back once too often
    if (!alive.current) return void source.reportPlayback(s, s.startSec, 'stop').catch(() => {});
    unclaimed.current = null;
    // Android TV / Fire TV shell: the native Media3 player takes the session (passthrough, HDR/frame-rate switching)
    const opts: NativeHandoffOpts = {
      askResume: !restart && !flow && !joinedParty() && (settings.askResume || !!w.__evsiuAskResume),
      flow,
      settings,
      audioLang: effectivePrefs(settings, s.titleId).audioLang,
      yourLang: yourLanguage(settings),
      subtitleIndex: (x) => {
        const heard = x.audioTracks.find((a) => a.index === (x.audioIndex ?? x.audioChoice?.index)) ?? x.audioTracks.find((a) => a.isDefault) ?? x.audioTracks[0];
        const spoken = heard?.variant ?? heard?.language;
        const st = source.getSettings();
        return startSubtitleTrack(x.subtitleTracks, subtitleLangFor(effectivePrefs(st, x.titleId), st, spoken, x.originalLanguage), spoken);
      },
      onFault: (f) => nativeFault.current?.(f),
      onLiveChange: () => bumpRef.current(),
      onExit: () => (alive.current ? backRef.current() : location.pathname.startsWith('/play') ? leavePlay(navRef.current) : undefined),
      onAudio: (i) => rememberAudio.current(s, i),
      onSubtitle: (i) => rememberSub.current(s, i),
      onSetting: (k, v) => nativeSetting.current(k, v),
      subtitleMode: subtitleMode(settings),
      endCard: s.live || extra ? undefined : { film: !/^S\d+ · E\d+/.test(s.subtitle ?? '') },
    };
    nativeOpts.current = opts;
    // a live channel: the native player takes it when the app advertises live:1 and the channel needs neither your ads (unless the app
    // advertises ads:1: it plays them itself) nor the venue overlay (native/liveGate.ts); it needs the zapping lineup (and the ad
    // folder) first, which never holds the start back for more than a moment
    if (s.live && hasNativeLive() && !liveNativeBlock(s, settings, true, Date.now(), hasNativeAds())) {
      setPhase('loading');
      const timeout = new Promise<LiveChannel[]>((r) => setTimeout(() => r([]), 1500));
      const adsTimeout = new Promise<AdInfo[]>((r) => setTimeout(() => r([]), 2500));
      const wantAds = hasNativeAds() && liveAdsActive(settings);
      const adFolder: Promise<AdInfo[]> = wantAds ? Promise.race([source.getAds().catch(() => [] as AdInfo[]), adsTimeout]) : Promise.resolve([]);
      void Promise.all([Promise.race([liveLineup(() => source.getLiveGuide({ hours: 3 })), timeout]), adFolder]).then(([lineup, ads]) => {
        if (!alive.current) return void source.reportPlayback(s, 0, 'stop').catch(() => {});
        opts.lineup = lineup;
        if (ads.length) opts.ads = ads;
        if (handOffToNative(s, source, navRef.current, opts)) return;
        setSession(s);
        setPhase('playing');
      });
      return;
    }
    // a film or episode with ads on: the native player (an app that advertises adsvod:1) plays the ad before it and the mid-roll ads itself,
    // so the ad folder goes with the hand-off (never holding the start back for more than a moment)
    if (!s.live && !s.ephemeral && hasNativePlayer() && hasNativeVodAds() && vodAdsActive(settings)) {
      setPhase('loading');
      const adsTimeout = new Promise<AdInfo[]>((r) => setTimeout(() => r([]), 2500));
      void Promise.race([source.getAds().catch(() => [] as AdInfo[]), adsTimeout]).then((ads) => {
        if (!alive.current) return void source.reportPlayback(s, 0, 'stop').catch(() => {});
        if (ads.length) opts.ads = ads;
        if (handOffToNative(s, source, navRef.current, opts)) return;
        setSession(s);
        setPhase(s.startSec > 5 && !restart && !flow && !joinedParty() && (settings.askResume || !!w.__evsiuAskResume) ? 'resume' : 'playing');
      });
      return;
    }
    if (handOffToNative(s, source, nav, opts)) return setPhase('loading');
    setSession(s);
    // a started title just carries on from where you were (Start over is in the player's More row); the question is opt-in
    setPhase(s.startSec > 5 && !restart && !flow && !joinedParty() && !s.ephemeral && (settings.askResume || !!w.__evsiuAskResume) ? 'resume' : 'playing');
  }, [restart, flow, source, nav, settings]);

  /**
   * A new session at `pos`: POST /api/play again (fresh play token, fresh Jellyfin PlaybackInfo/transcode). Used when
   * the stream link expired (401), Jellyfin restarted (404), the proxy dropped, or after a long pause.
   */
  const resession = useCallback(
    async (pos: number, reason: string, giveUp = false, played = true, toNative = false, noDirect = false, audioIndex?: number) => {
      // (the VideoPlayer already logged the decision; this logs the outcome: new-session / error)
      if (giveUp) {
        setReconnecting(null);
        // nothing played yet: Try again starts over (with the resume prompt); else it carries on from `pos`
        setRetryAt(played ? pos : null);
        const off = /channel unavailable/i.test(reason);
        const base = off ? 'This channel is unavailable right now. Its stream is down at the source. Try another channel, or try again in a few minutes.' : 'Lost the connection to the server. Check the network, then try again.';
        setError(base);
        setPhase('error');
        // the <video> element never says why; ask the stream URL once and show the real reason under the message
        const cur = sessionRef.current;
        if (cur && !off) void diagnoseStream(cur.url, cur.protocol === 'hls' ? 'hls' : 'direct').then((why) => alive.current && why && setError(`${base} ${why}`));
        return;
      }
      if (resessioning.current) return;
      resessioning.current = true;
      // the picture on screen stays (dimmed, under the loader) until the new session plays: a recovery never goes black
      carryStill.current = stillOf(document.querySelector<HTMLVideoElement>('[data-testid="player"] video'));
      setReconnecting(reason);
      try {
        for (let attempt = 0; ; attempt++) {
          if (!alive.current) return;
          try {
            // a refusal or decode error means this device can't take what it was sent: next session is H.264-only, and stays so
            // (not for a native session: the native player decodes what the web player's engine can't)
            // (nor when it was the film's file the TV's own player would not play: the same picture, repackaged, comes first)
            if (!toNative && noDirect) remuxOnly.current = true;
            else if (!toNative && /refused|decode|unsupported/i.test(reason)) (avcOnly.current = true, forceHlsJs());
            // inside the TV app, a session this page will play itself must fit the web view's own engine (no DD+, no MKV, stereo AAC),
            // not the native player's abilities; a damaged spot in a direct-played file goes back to the native player as a remux
            const webEngine = !toNative && hasNativePlayer();
            const s = await source.startPlayback(id!, { episodeId, startSec: pos, extra: extra === 'event' || extra === 'live' ? undefined : extra, avc: avcOnly.current || undefined, noDirect: noDirect || remuxOnly.current || undefined, webEngine: webEngine || undefined, audioIndex, ...burned() });
            if (!alive.current) return;
            recoveryLog({ step: 'new-session', reason, pos });
            // the native player asked for it: hand the fresh session back to it (no Resume? question, it carries on at `pos`)
            if (toNative && nativeOpts.current && handOffToNative({ ...s, startSec: pos }, source, navRef.current, { ...nativeOpts.current, askResume: false, flow: true })) {
              setReconnecting(null);
              setPhase('loading');
              return;
            }
            setSession({ ...s, startSec: pos });
            // still at the resume prompt (the link failed before Play): keep asking; otherwise play on
            setPhase((p) => (p === 'resume' ? 'resume' : 'playing'));
            return;
          } catch (e) {
            const status = (e as { status?: number }).status;
            // the BFF session itself expired (LiveSource signed out): only signing in again helps
            if (status === 401) {
              setReconnecting(null);
              setSignInAgain(true);
              setError('Your sign-in expired while this was paused. Sign in again to carry on from where you were.');
              setRetryAt(pos);
              setPhase('error');
              return;
            }
            // a real answer (403 tunnel, 404/409 not on the NAS any more, 429 stream limit): show it
            if (status && status !== 429 && status < 500) {
              setReconnecting(null);
              setError((e as Error).message);
              setRetryAt(pos);
              setPhase('error');
              return;
            }
            if (attempt >= 5) {
              setReconnecting(null);
              setRetryAt(pos);
              setError(`Couldn’t reach the server (${(e as Error).message}). Try again in a moment.`);
              setPhase('error');
              return;
            }
            await waitOnline(backoffMs(attempt + 1));
          }
        }
      } finally {
        resessioning.current = false;
      }
    },
    [source, id, episodeId, extra],
  );
  nativeFault.current = (f) => {
    // a language picked in the native player on a single-audio stream: remembered for this title like a pick in the web player
    if (f.audioIndex !== undefined) {
      const t = sessionRef.current?.audioTracks.find((a) => a.index === f.audioIndex);
      if (t?.language && lang3(t.language) !== 'und' && sessionRef.current) setSettings(withTitlePref(outerSettings.current, sessionRef.current.titleId, { audioLang: lang2(t.language) }));
    }
    void resession(f.pos, `native: ${f.reason}`, false, true, f.recover !== 'web', f.recover === 'remux', f.audioIndex);
  };

  /**
   * Start a play. Big files wait for the server's measurement of how fast the file is arriving (warming through the
   * NAS cache, answered in milliseconds) under the player's normal loader, at most 3 s. Then: play now, offer a head start (the
   * countdown follows bytes actually cached on the NAS), or offer the choice between waiting and lower quality.
   */
  /** the playhead of the title that was on screen when this effect re-ran for the SAME title (route refresh): the new play carries on from it instead of the last progress report */
  const carry = useRef<{ key: string; pos: number } | null>(null);
  const takeCarry = () => {
    const c = carry.current;
    carry.current = null;
    return c && c.key === `${id}|${episodeId ?? ''}` ? c.pos : undefined;
  };
  const askPlay = useCallback(
    (rClient: number | null, maxBitrateMbps?: number) => source.startPlayback(id!, { episodeId, startSec: restart ? 0 : takeCarry(), extra: extra === 'event' || extra === 'live' ? undefined : extra, maxBitrateMbps, rClientMbps: rClient ?? undefined, avc: avcOnly.current || undefined }),
    [source, id, episodeId, restart, extra],
  );
  const beginEarly = useCallback(() => {
    if (fastLoad()) preloadHls();
    earlyPlan.current = null;
    early.current = source.clientLinkMbps().catch(() => null).then(async (r) => {
      const s = await askPlay(r);
      if (!s.ephemeral && s.warm && !(fastLoad() && s.warm.local)) earlyPlan.current = source.warmStatus(s.warm.id, r ?? undefined).catch(() => null);
      return s;
    }).catch(() => null);
  }, [source, askPlay]);
  const begin = useCallback(
    async (opts: { maxBitrateMbps?: number; skipSmart?: boolean } = {}) => {
      try {
        const fast = fastLoad();
        // hls.js (Chrome/Edge only) loads while /api/play runs, not after it
        if (fast) preloadHls();
        const line = await source.clientLinkMbps({ measured: true }).catch(() => null);
        const rClient = line ?? (await source.clientLinkMbps().catch(() => null));
        const asked = early.current;
        early.current = null;
        // (an early ask that failed is simply asked again)
        const s = (await asked) ?? (await askPlay(rClient, opts.maxBitrateMbps));
        const planned = asked ? earlyPlan.current : null;
        earlyPlan.current = null;
        // a file that is local to the NAS (or a play already capped below the line) has nothing to plan
        if (s.ephemeral || !s.warm || opts.skipSmart || (fast && s.warm.local)) return afterStart(s);
        unclaimed.current = s;
        setSession(s);
        let rc = rClient;
        // a big file and no idea of this device's link: one small probe (≤ 1 s), in parallel with the server measuring
        // (a converted film waits for it: started on a line that can't carry it, its first picture takes many times that long)
        const needMbps = s.convert?.mbps ?? s.bitrateMbps ?? 0;
        // the title page measures beside its own pictures and trailer: what it found can be too low, never too high. Enough for this
        // film = settled; anything less is measured again here, with the line to itself, before it lowers a picture
        let measured = false;
        let verified = line !== null && line >= needMbps * 1.5;
        // what the page's own traffic suggests is not enough: pictures out of the cache look like a very fast line
        if (!verified && !s.convert?.fixed && (s.convert?.mbps ?? 0) > PROBE_CONVERT_MBPS) {
          const v = await measureQuietly(source);
          if (v !== null) rc = v;
          measured = verified = v !== null;
        } else if (rc === null && needMbps > 25) void source.clientLinkMbps({ probe: true }).then((v) => (rc = v)).catch(() => null);
        // only a yes is taken from the early answer (the file only gets fuller), and none that was given before the line was measured;
        // anything else is asked again now
        const first = measured ? null : await planned;
        if (!alive.current) return;
        if (first && (first.ready || first.plan?.mode === 'now')) {
          w.__evsiuWarm = first;
          if (first.plan) w.__evsiuSmart = first.plan;
          return afterStart(s);
        }
        const t0 = Date.now();
        for (;;) {
          if (!alive.current) return;
          const st = await source.warmStatus(s.warm.id, rc ?? undefined);
          w.__evsiuWarm = st;
          // a slow-link verdict from passive samples (posters) is a guess: confirm it with one real probe before gating
          if (st.plan && st.plan.bottleneck === 'client' && st.plan.mode !== 'now' && !verified) {
            verified = true;
            const v = await measureQuietly(source);
            if (v !== null) {
              rc = v;
              continue;
            }
            // no measurement: a guess never lowers the picture
            if (s.convert) return afterStart(s);
          }
          // a converted film on a link that can't carry it: it is being re-made for this device anyway, so it starts at a rate that fits
          // instead of asking first (it asks only when Original was picked)
          if (st.plan && s.convert && !s.convert.fixed && st.plan.bottleneck === 'client' && st.plan.mode !== 'now') {
            w.__evsiuSmart = st.plan;
            unclaimed.current = null;
            void source.reportPlayback(s, s.startSec, 'stop').catch(() => {});
            return void (await begin({ maxBitrateMbps: st.plan.fallbackMbps, skipSmart: true }));
          }
          // nothing measured yet, and the link carries the converted picture: play, the converter reads the film as it goes
          if (!st.plan && s.convert) return afterStart(s);
          if (st.plan) {
            w.__evsiuSmart = st.plan;
            if (st.plan.mode === 'now' || st.ready) return afterStart(s);
            setWarm(st);
            // a short head start at full quality is not a question: it just starts (with "Start now anyway" on screen);
            // only a real trade-off (a long wait, or more than the cache can hold) asks
            if (st.plan.mode === 'prebuffer' && st.plan.bottleneck === 'ingest') {
              setBufferLeft(st.etaSec ?? st.plan.waitSec);
              setPhase('buffering');
            } else setPhase('smart');
            return;
          }
          // the player's own loader stays up while this runs (the NAS answers in milliseconds: no separate "Checking" screen);
          // no plan after 3 s (an upstream slow to respond): play; the NAS keeps warming in the background
          if (Date.now() - t0 > 3000) return afterStart(s);
          // 4 polls a second is plenty for a measurement that takes 1-3 s (it was 10: ~70 requests per start)
          await sleep(250);
        }
      } catch (e) {
        setError((e as Error).message);
        setPhase('error');
      }
    },
    [source, askPlay, afterStart],
  );

  useEffect(() => {
    let cancel: (() => void) | undefined;
    let alive = true;
    setPhase('loading');
    setEvents([]);
    setStamps([]);
    setWarm(null);
    (async () => {
      if (extra) return begin();
      try {
        const kind = id!.startsWith('s-') || id!.includes('-tv-') ? 'show' : 'movie';
        const readyIn = (t: TitleDetail) => {
          const ep = episodeId ? everyEpisode(t).find((e) => e.id === episodeId) : t.seasons?.flatMap((s) => s.episodes).find((e) => e.id === t.nextEpisodeId);
          return { ep, ready: isPlayable(t.availability) && (!ep || ep.availability.state === 'ready') };
        };
        // the prefetched copy is good enough to start a Ready title instantly; anything else is re-read, because a
        // background pre-warm may have finished since the title page was opened
        const wanted = (e: Episode) => e.id === episodeId;
        const read = async (p: Promise<TitleDetail>) => (episodeId ? withSpecials(source, await p, wanted) : p);
        let t = await read(getTitleCached(source, kind, id!));
        if (!readyIn(t).ready) t = await read(source.getTitle(kind, id!));
        if (!alive) return;
        const { ep, ready } = readyIn(t);
        // Play on the show itself (evsiu Home, a link, a banner loaded earlier) and its next episode is not out yet: the show page says the
        // day and has every episode that is out. Never a waiting screen, never an old episode
        if (!episodeId && isUnreleased(ep)) return void rnav(`/title/show/${encodeURIComponent(t.id)}`, { replace: true });
        setTitle(t);
        if (ready) return begin();
        // not on the NAS yet: Play goes straight to the Preparing screen (load / offload — nothing is asked, nothing is "downloaded")
        setPhase('preparing');
        // one episode, never its season or the whole show: an episode not on the NAS is asked for by its TMDB id (a "ghost" Jellyfin
        // episode too); with no episode known the server picks the one this profile watches next
        const fetchId = ep ? fetchEpisodeId(t.tmdbId, ep) : undefined;
        // the item about to be prepared: its release is resolved first (a no-op when the title page already did)
        if (fetchId) resolveEpisodeAhead(source, t.id, fetchId, 'play-focus');
        else resolveItemAhead(source, t.id, 'play-focus');
        cancel = source.prepare(t, (e) => {
          if (!alive) return;
          // every poll is stamped (the time budget needs "nothing changed for N minutes"); the visible list only grows
          // when something changed (step, stage, progress or wording)
          setStamps((xs) => [...xs.slice(-200), { e, at: Date.now() }]);
          setEvents((xs) => {
            const l = xs[xs.length - 1];
            return l && l.step === e.step && l.progress === e.progress && l.message === e.message && l.stage === e.stage && l.stalled === e.stalled ? xs : [...xs.slice(-100), e];
          });
          if (e.step === 'ready') {
            invalidateTitles();
            beginEarly();
            // the swarm forms its tick, holds, and hands off (P.done) before the player starts; without motion the old 0.4 s beat; a safety timer covers a swarm that never reports
            let started = false;
            const go = () => {
              if (started || !alive) return;
              started = true;
              finishRef.current = null;
              begin();
            };
            if (swarmStill()) setTimeout(go, FINISH_PLAIN_MS);
            else {
              finishRef.current = go;
              setTimeout(go, FINISH_SAFETY_MS);
              // a device that can't draw the tick (a handful of frames in a second) starts the film instead of waiting for it
              let frames = 0;
              const count = () => {
                frames++;
                if (!started && alive) requestAnimationFrame(count);
              };
              requestAnimationFrame(count);
              setTimeout(() => tickTooSlow(frames) && document.visibilityState === 'visible' && go(), FINISH_LOOK_MS);
            }
          }
          // the arr gave up: the Preparing screen says so ("Could not finish") and offers Retry / Leave; it is not a toast and a jump back
          // (that was the rule before the screen had its own failed state, and it made Retry unreachable)
          if (e.step === 'failed') setError(e.message);
        }, { episodeId: fetchId, season: ep?.season });
      } catch (e) {
        setError((e as Error).message);
        setPhase('error');
      }
    })();
    return () => {
      alive = false;
      cancel?.();
      const e = early.current;
      early.current = null;
      void e?.then((s) => s && source.reportPlayback(s, s.startSec, 'stop')).catch(() => {});
      const u = unclaimed.current;
      unclaimed.current = null;
      if (u) void source.reportPlayback(u, u.startSec, 'stop').catch(() => {});
      const pv = (w.__evsiuPlayer as { video?: HTMLVideoElement } | undefined)?.video;
      if (pv && !restart && !extra && pv.currentTime > 5 && Number.isFinite(pv.duration) && pv.duration - pv.currentTime > 30) carry.current = { key: `${id}|${episodeId ?? ''}`, pos: pv.currentTime };
      // progress / availability changed while we were here: the title page must not show its prefetched copy
      invalidateTitles();
    };
  }, [id, episodeId, extra, retryN]); // eslint-disable-line react-hooks/exhaustive-deps

  // full-quality head start: follow the bytes the NAS has cached (ingest-limited), or wait it out on this device's own
  // buffer (client-limited) — re-planned on every poll as the measured rate and the probed VBR change
  useEffect(() => {
    if (phase !== 'buffering' || !session?.warm) return;
    let stop = false;
    const scale = (source as unknown as { timeScale?: number }).timeScale ?? 1;
    const clientWaitEnds = warm?.plan?.bottleneck === 'client' ? Date.now() + (warm.plan.waitSec * 1000) / scale : 0;
    // the head start never becomes a dead end: when the NAS stops caching (the read stalled, the warm job is gone or
    // failed) or the status can't be read, the film starts anyway and the player's own buffer takes over
    let lastBytes = -1;
    let lastMove = Date.now();
    (async () => {
      while (!stop) {
        const st = await source.warmStatus(session.warm!.id).catch(() => null);
        if (stop) return;
        if (st && st.warmedBytes !== lastBytes) {
          lastBytes = st.warmedBytes;
          lastMove = Date.now();
        }
        if (!st || st.state === 'cancelled' || st.state === 'error') {
          if (Date.now() - lastMove > 3000) return afterStart(session);
        } else if (st.plan?.bottleneck !== 'client' && Date.now() - lastMove > STALL_START_MS) return afterStart(session);
        if (st) {
          setWarm(st);
          w.__evsiuWarm = st;
          const left = st.plan?.bottleneck === 'client' ? Math.max(0, (clientWaitEnds - Date.now()) / 1000) * scale : st.etaSec ?? 0;
          setBufferLeft(left);
          if (st.ready || st.plan?.mode === 'now' || (st.plan?.bottleneck === 'client' && Date.now() >= clientWaitEnds)) return afterStart(session);
        }
        await sleep(400);
      }
    })();
    return () => void (stop = true);
  }, [phase, session?.warm?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Back leaves the player for the page it came from. Opened straight from a link (a watch-party invite in a new tab, a
  // shared link) there is no page of this app behind it: going "back" would leave the app or do nothing, and the person
  // is stuck in the player. Then it goes to the title's page instead (Home for live TV)
  const back = (failed = false) => {
    const idx = (window.history.state as { idx?: number } | null)?.idx;
    if (typeof idx === 'number' && idx > 0) return nav(-1);
    // opened from evsiu Home: back to it (a play that failed stays, so its message can be read)
    if (!failed && leaveLinkedVisit()) return;
    nav(title && !session?.live ? `/title/${title.kind}/${encodeURIComponent(title.id)}` : '/', { replace: true });
  };
  backRef.current = back;
  useBackHandler(() => back(), phase !== 'playing' && !dock?.mini);
  // while the NAS measures how fast the file arrives, the <video> element already opens the stream (header, first
  // cluster, decoder init) behind the scenes; the same element then just starts playing (not under the native shell:
  // its own player opens the stream)
  const loaderPal = usePlayerLoaderPalette(title, null);
  /** a party that will show its panel: the page's own loaders sit where the picture will be, so Loading and Starting stay one bubble in one place */
  const partyAhead = !dock && !isTvClient() && (qs.get('wp') === '1' || (partyHub.current.status !== 'off' && !partyHub.current.remote));
  const prebufferEarly = fastLoad() && !hasNativePlayer() && session?.protocol === 'direct';
  // a playback error is a small notice, not a screen: say it, and go back to where Play was pressed (the title page keeps Play)
  useEffect(() => {
    if (phase !== 'error') return;
    toast(error || 'Couldn’t play this right now', 'err');
    if (signInAgain) nav('/profiles', { replace: true });
    else back(true);
  }, [phase]); // eslint-disable-line react-hooks/exhaustive-deps

  const playLower = (): void => {
    if (!session || !warm?.plan) return;
    void source.reportPlayback(session, session.startSec, 'stop').catch(() => {});
    unclaimed.current = null;
    const fb = warm.plan.fallbackMbps;
    setWarm(null);
    setPhase('loading');
    void begin({ maxBitrateMbps: fb, skipSmart: true });
  };

  return (
    <div className="player-page" data-testid="player" data-phase={phase} data-party-ahead={partyAhead ? '' : undefined} style={partyAhead ? ({ '--party-w': `${savedPanelW()}px` } as CSSProperties) : undefined}>
      {phase === 'loading' && title?.backdrop && <LoadingBackdrop image={title.backdrop} />}
      {phase === 'loading' && (
        <div className="player-center">
          <LoaderStage label="Loading" palette={loaderPal} />
        </div>
      )}
      {phase === 'preparing' && title && (
        <PrepareView
          title={title}
          episodeLabel={(() => {
            const ep = episodeId ? everyEpisode(title).find((e) => e.id === episodeId) : undefined;
            return ep ? `S${ep.season} · E${ep.number}${ep.title ? `  ${ep.title}` : ''}` : undefined;
          })()}
          events={events}
          stamps={stamps}
          onLeave={back}
          onFinished={() => finishRef.current?.()}
          onRetry={() => setRetryN((n) => n + 1)}
          onCancel={
            'cancelPrepare' in source
              ? async () => {
                  try {
                    const r = await (source as unknown as { cancelPrepare: (t: TitleDetail, o: { episodeId?: string }) => Promise<{ kept: boolean; fileDeleted: boolean; keptInLibrary?: number }> }).cancelPrepare(title, { episodeId });
                    toast(r.kept ? `${title.title} is already in your library, so it was kept` : r.keptInLibrary ? `Cancelled. The ${r.keptInLibrary} episode${r.keptInLibrary === 1 ? '' : 's'} already in your library stayed.` : 'Cancelled. Nothing was kept.', 'ok');
                    back();
                  } catch (e) {
                    toast(`Couldn’t cancel: ${(e as Error).message}`);
                  }
                }
              : undefined
          }
          onNotify={
            'notifyWhenReady' in source
              ? () => {
                  const ep = episodeId ? everyEpisode(title).find((e) => e.id === episodeId) : undefined;
                  void (source as unknown as { notifyWhenReady: (t: TitleDetail, o: { season?: number; episodeId?: string }) => Promise<'push' | 'in-app'> })
                    .notifyWhenReady(title, { season: ep?.season, episodeId })
                    .then((how) => toast(how === 'push' ? `We’ll notify this device when ${title.title} is ready` : `We’ll let you know in the app when ${title.title} is ready`, 'ok'))
                    .catch((e: Error) => toast(`Couldn’t set the reminder: ${e.message}`));
                  back();
                }
              : undefined
          }
        />
      )}
      {(phase === 'smart' || phase === 'buffering') && warm?.plan && session && (
        <div className="player-center smart-start" data-testid="smart-start" data-mode={warm.plan.mode} data-bottleneck={warm.plan.bottleneck}>
          {title?.backdrop && <Art image={title.backdrop} className="smart-bg" w={960} />}
          <div className="smart-card glass glass-dark">
            <span className="kicker">
              {session.bitrateMbps} Mbps average
              {warm.plan.probedShare > 0 ? ` · bitrate of the next ${Math.round(warm.plan.probedShare * 100)} % measured` : ''}
            </span>
            <h2>{phase === 'buffering' ? 'Starting at full quality' : warm.plan.bottleneck === 'client' ? 'This device’s connection is slower than the film’s busiest scenes' : 'The film is still arriving'}</h2>
            <p className="smart-sub" data-testid="smart-detail">
              {warm.plan.bottleneck === 'ingest'
                ? `Arriving from Usenet at ${Math.round(warm.ingestMbps ?? warm.plan.R)} Mbps. ${phase === 'buffering' ? `${Math.round(warm.warmedBytes / 1e6)} of ${Math.round(warm.plan.headBytes / 1e6)} MB cached.` : 'A head start keeps it from pausing later.'}`
                : `Measured ${Math.round(warm.plan.R)} Mbps to this device.`}
              {warm.plan.reason && warm.plan.bottleneck !== 'client' ? ` ${warm.plan.reason}` : ''}
            </p>
            {phase === 'smart' ? (
              <FocusSection focusKey="SMART" className="smart-actions" row>
                {warm.plan.bottleneck === 'client' ? (
                  <>
                    <Focusable className="btn btn-primary" focusKey="SMART-full" testId="smart-lower" onEnter={playLower}>
                      <Icon name="play" size={18} /> <span className="btn-label">Play now · {warm.plan.fallbackMbps} Mbps</span>
                    </Focusable>
                    <Focusable className="btn" testId="smart-full" onEnter={() => afterStart(session)}>
                      <span className="btn-label">Play at full quality anyway</span>
                    </Focusable>
                  </>
                ) : (
                  <>
                    <Focusable className="btn btn-primary" focusKey="SMART-full" testId="smart-full" onEnter={() => (setBufferLeft(warm.etaSec ?? warm.plan!.waitSec), setPhase('buffering'))}>
                      <Icon name="play" size={18} /> <span className="btn-label">Wait for full quality</span>
                    </Focusable>
                    <Focusable className="btn" testId="smart-lower" onEnter={playLower}>
                      <span className="btn-label">Play now at lower quality ({warm.plan.fallbackMbps} Mbps)</span>
                    </Focusable>
                  </>
                )}
                <SmartFocus />
              </FocusSection>
            ) : (
              <FocusSection focusKey="SMART" className="smart-actions" row>
                <GlassLoader progress={warm.plan.headBytes ? Math.min(1, warm.warmedBytes / warm.plan.headBytes) : 1 - bufferLeft / Math.max(1, warm.plan.waitSec)} size={48} label="Buffering" />
                <Focusable className="btn" focusKey="SMART-full" testId="smart-now-anyway" onEnter={() => afterStart(session)}>
                  Start now anyway
                </Focusable>
                <SmartFocus />
              </FocusSection>
            )}
          </div>
        </div>
      )}
      {(phase === 'resume' || phase === 'playing' || phase === 'buffering' || (prebufferEarly && phase === 'loading')) && session && (
        <div className={phase === 'resume' || phase === 'playing' ? 'vp-wrap' : 'vp-prebuffer'}>
          <VideoPlayer
            key={session.playSessionId}
            initialStill={carryStill.current}
            startPaused={carryPaused.current}
            playPath={partyPath(id ?? '', qs)}
            partyId={qs.get('party')}
            hostParty={qs.get('wp') === '1'}
            adMem={adMem.current}
            session={session}
            title={title}
            paused={phase !== 'playing'}
            onExit={back}
            onSession={(s, still, paused) => {
              // an audio / quality / subtitle switch: the new player opens on the paused picture of this one (never black)
              carryStill.current = still ?? null;
              carryPaused.current = !!paused;
              setSession(s);
            }}
            policy={policyFor(session.protocol === 'hls' ? 'hls' : 'direct')}
            onFault={(pos, reason, giveUp, played, repack) => void resession(pos, reason, giveUp, played, false, repack)}
            onReconnecting={(reason) => (recoveryLog({ step: 'reconnecting', reason, pos: -1 }), setReconnecting(reason))}
            onRecovered={() => setReconnecting(null)}
            reconnecting={phase === 'playing' || phase === 'resume' ? reconnecting : null}
            resumePrompt={
              phase === 'resume'
                ? {
                    at: session.startSec,
                    resume: () => setPhase('playing'),
                    restart: () => {
                      setSession({ ...session, startSec: 0 });
                      setPhase('playing');
                    },
                  }
                : undefined
            }
          />
        </div>
      )}
    </div>
  );
}

/** in a party someone else started: where to begin is the party's to say, so nobody is asked about their own place */
const joinedParty = (): boolean => partyHub.current.status !== 'off' && !partyHub.current.remote && !partyHub.current.host;

/** the play page a watch-party link opens: the same title / episode / channel, never this device's resume choice */
function partyPath(id: string, qs: URLSearchParams): string {
  const keep = new URLSearchParams();
  for (const k of ['episode', 'channel', 'event', 'extra']) {
    const v = qs.get(k);
    if (v) keep.set(k, v);
  }
  const q = keep.toString();
  return `/play/${encodeURIComponent(id)}${q ? `?${q}` : ''}`;
}

/** the paused picture a switch or a recovery keeps on screen, and what the loader's bubbles land on in it */
interface Still {
  url: string;
  behind: Behind;
}
/** how long a film that has played may stand still before the loader shows over its picture */
const DRY_LOADER_MS = 700;

/** The dimmed picture behind the loader. The copy the title page already showed is used as it is: measured anew, a phone on its side asked for
 *  one ten times as large (650 KB) while the film itself waited for the line, and again at every stop (30 Dec 2026). */
function LoadingBackdrop({ image }: { image: ImageRef }): ReactNode {
  const [have] = useState(() => {
    const url = shownArt.get(artRaw(image) ?? '');
    return Number(/[?&]w=(\d+)/.exec(url ?? '')?.[1]) >= 960 ? url : undefined;
  });
  return have ? <img className="art player-loading-bg" src={have} alt="" decoding="async" draggable={false} /> : <Art image={image} className="player-loading-bg" w={1280} />;
}

/** the paused frame's dim (.vp-freeze::after veil) times the loader's own soft shadow (.meta-loader::before) where it is lightest
 *  under the bubbles (0.3 black at its middle ring; 0.55 at the centre): the contrast check takes the weaker of the two */
const FREEZE_DIM = (1 - 0.28) * (1 - 0.3);
/** the player's loaders: the swarm's livelier look, coloured by the content (no Preparing-stage colours: there are no stages here) */
const PLAYER_FX: FxInput = { ...BASE_FX, stageColor: undefined };

/** #rrggbb -> rgba() (the glow fades the title colour without color-mix, which Chromium 85 lacks) */
function rgba(hex: string | undefined, a: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? '');
  const n = m ? parseInt(m[1]!, 16) : 0xb478ff;
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
/** The player's loader: the swarm over a breathing glow in the title's colour. Only the bubbles show progress: no light bar
 *  under them (Edison, 10 Dec: "we only need the blobs").
 *  One component for loading, starting and reconnecting, so the stage never jumps between them. */
function LoaderStage({ palette, label }: { palette: string[]; label: string }) {
  const c = palette[0];
  const style = { '--ls-g1': rgba(c, 0.3), '--ls-g2': rgba(c, 0.1) } as CSSProperties;
  return (
    <div className="ls" style={style}>
      <span className="ls-glow" aria-hidden="true" />
      <GlassLoader size={72} label={label} palette={palette} fx={PLAYER_FX} />
    </div>
  );
}

/** a still of the picture on screen (JPEG data URL + the patch under the loader), or null when there is none or the frame is cross-origin (tainted) */
function stillOf(v: HTMLVideoElement | null | undefined): Still | null {
  try {
    if (!v || !v.videoWidth || v.readyState < 2) return null;
    const c = document.createElement('canvas');
    c.width = Math.min(1280, v.videoWidth);
    c.height = Math.round((c.width * v.videoHeight) / v.videoWidth);
    c.getContext('2d')!.drawImage(v, 0, 0, c.width, c.height);
    const url = c.toDataURL('image/jpeg', 0.7);
    const sw = 48;
    const sh = Math.max(1, Math.round((sw * c.height) / c.width));
    const t = document.createElement('canvas');
    t.width = sw;
    t.height = sh;
    const x = t.getContext('2d')!;
    x.drawImage(c, 0, 0, sw, sh);
    const px = x.getImageData(0, 0, sw, sh).data;
    // all black: a TV's engine doesn't give the page its picture. The title's own art is better than a black still
    if (px.every((n, i) => i % 4 === 3 || n < 4)) return null;
    return { url, behind: behindOf(px, sw, sh, FREEZE_DIM) };
  } catch {
    return null;
  }
}

/** The player loader's colours: the title's own hue, made light (or dark) enough to clear 3:1 against what is really behind the bubbles
 *  (the paused frame's bright end, or black). Live channels without art take the frame's hue. */
function usePlayerLoaderPalette(title: TitleDetail | null | undefined, behind: Behind | null): string[] {
  return useTitleLoaderPalette(title, behind);
}

/** titles that already got their one silent-audio retry on this page load */
const silentRetried = new Set<string>();
/** seconds the clock may run on one unchanged decoded-frame count before the picture counts as frozen (no real video holds one frame that long) */
const FROZEN_PICTURE_SEC = 2.5;

type RecoveryLogEntry = { step: string; reason: string; pos: number; at?: number };
/** what the recovery did, for the e2e fault-injection tests and for "Stream info" */
function recoveryLog(e: RecoveryLogEntry) {
  const r = ((w.__evsiuRecovery as { log: RecoveryLogEntry[] } | undefined) ??= { log: [] }) as { log: RecoveryLogEntry[] };
  r.log.push({ ...e, at: Date.now() });
  if (r.log.length > 50) r.log.shift();
}

/** wait `ms`, or less if the device comes back online meanwhile */
function waitOnline(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(t);
      window.removeEventListener('online', done);
      resolve();
    };
    const t = setTimeout(done, ms);
    window.addEventListener('online', done);
  });
}
function SmartFocus() {
  useInitialFocus('SMART-full', []);
  return null;
}

/** Auto is the best this device can play; the fixed steps are only offered where the screen can show them (shared/quality/caps.ts) */
const qualityOptions = (maxWidth: number, current?: StreamingQuality): StreamingQuality[] => {
  const steps = stepsForScreen(maxWidth);
  // a step saved elsewhere (a 4K TV's choice, seen on a 1080p laptop) still shows as the one that is on
  return ['auto', 'original', ...QUALITY_STEPS.filter((q) => steps.includes(q) || q === current)];
};
/** live: inside what is kept, never past the live edge */
const liveSkip = (v: HTMLVideoElement, sec: number) => {
  if (v.seekable.length) v.currentTime = Math.max(v.seekable.start(0), Math.min(v.seekable.end(v.seekable.length - 1) - 1, v.currentTime + sec));
};
type Panel = 'quality' | 'tracks' | 'subs' | 'audio' | 'episodes' | 'speed' | 'info' | 'audiofx' | 'sleep' | 'cast' | 'chapters' | 'send' | 'together';

/** Apple's player tab strip (swipe / press Down): each tab opens its panel below the strip */
const STRIP: { id: string; label: string; panel: Panel }[] = [
  { id: 'info', label: 'Info', panel: 'info' },
  { id: 'insight', label: 'Actors', panel: 'cast' },
  { id: 'episodes', label: 'Episodes', panel: 'episodes' },
  { id: 'subs', label: 'Subtitles', panel: 'subs' },
  { id: 'audio', label: 'Audio', panel: 'audio' },
];

interface VPProps {
  /** what the ads already did for this item; lives in the page, because every new playback session makes a new VideoPlayer */
  adMem: AdMemory;
  session: PlaybackSession;
  title: TitleDetail | null;
  paused: boolean;
  onExit: () => void;
  /** a new session at the same spot (an audio / quality / subtitle switch); `still` = this player's last picture, shown by the next one until it plays */
  /** paused: the switch happened while paused, so the new session must stay paused at the same frame */
  onSession: (s: PlaybackSession, still?: Still | null, paused?: boolean) => void;
  startPaused?: boolean;
  resumePrompt?: { at: number; resume: () => void; restart: () => void };
  /** recovery policy for this play (owned by the page so it survives re-created sessions) */
  policy: RecoveryPolicy;
  /** a new session is needed at `pos` (or, with giveUp, recovery is exhausted) */
  onFault: (pos: number, reason: string, giveUp?: boolean, played?: boolean, /** the file itself would not play here: repackage it */ repack?: boolean) => void;
  onReconnecting: (reason: string) => void;
  onRecovered: () => void;
  /** a recovery is under way (why): the player's one loader is up, whatever its picture does */
  reconnecting: string | null;
  /** the last picture of the session this one replaces (a recovery restart): shown dimmed under the loader until this one plays */
  initialStill?: Still | null;
  /** this play's page (/play/<title>?episode=…): what a watch-party link opens */
  playPath: string;
  /** arrived from a watch-party link: the group to join */
  partyId?: string | null;
  /** opened from a title's Watch party button: start a party across homes for this title */
  hostParty?: boolean;
}

function VideoPlayer({ adMem, session, title, paused: holdPaused, onExit, onSession, resumePrompt, policy, onFault, onReconnecting, onRecovered, reconnecting, initialStill, playPath, partyId, hostParty, startPaused }: VPProps) {
  const { source, settings, setSettings, toast, profile } = useApp();
  const profileName = () => profile?.name ?? 'Guest';
  const dockCtx = usePlayRoute();
  const rnav = useNavigate();
  const nav = dockCtx ? dockCtx.nav : rnav;
  const mini = !!dockCtx?.mini;
  /** the media element: the page's <video>, or on a Samsung TV (opted in) the AVPlay shim with the same surface */
  const video = useRef<HTMLVideoElement | null>(null);
  const avObject = useRef<HTMLObjectElement>(null);
  const [useAvPlay] = useState(() => !session.live && !session.ephemeral && avplayAvailable() && preferAvPlay());
  const hls = useRef<Hls | null>(null);
  const lastReport = useRef<number | null>(null);
  const started = useRef(false);
  const [t, setT] = useState(session.startSec);
  const [dur, setDur] = useState(session.durationSec);
  // a title (or a fresh session after a reconnect) that starts by itself shows Pause from the first frame: no Play flash between sessions
  const [playing, setPlaying] = useState(() => !holdPaused && !startPaused);
  /** opened paused by an audio switch made while paused: the first play effect must not start it */
  const openPaused = useRef(!!startPaused);
  const playingRef = useRef(false);
  playingRef.current = playing;
  const adBreakRef = useRef(false);
  // seek bar: how far ahead is buffered (fractions of the bar), the pointer's hover position, and the live channel's seekable window
  const [buf, setBuf] = useState<{ a: number; b: number }[]>([]);
  const [hoverAt, setHoverAt] = useState<number | null>(null);
  // trickplay sheets that have finished loading (never draw a box for one that hasn't, or that failed)
  const [sheetsLoaded, setSheetsLoaded] = useState<Set<string>>(() => new Set());
  const sheetsAsked = useRef(new Set<string>());
  const loadSheet = (url: string) => {
    if (sheetsAsked.current.has(url)) return;
    sheetsAsked.current.add(url);
    const im = new Image();
    im.onload = () => setSheetsLoaded((p) => new Set(p).add(url));
    im.src = url;
  };
  const [win, setWin] = useState<{ a: number; b: number } | null>(null);
  // the window as drawn: eased across its segment steps (the raw one made the playhead saw back and forth); seeks use `win`
  const [shownWin, setShownWin] = useState<{ a: number; b: number } | null>(null);
  const winSmooth = useRef(new LiveWindowSmoother());
  /** behind live by less than this is live (a piece and a bit: see liveTolerance) */
  const [liveTol, setLiveTol] = useState(8);
  /**
   * The live window read fresh from the player (not the last timeupdate's copy: during a stall none come, and Watch live landed on a
   * stale "live" 20 s short), with the pieces' own clocks for Start from beginning (liveTimeshift.ts liveSpan / startOverTarget).
   */
  const liveNow = (): { win: { a: number; b: number } | null; td: number | null; pieces: ClockedPiece[]; startDateMs: number | null } => {
    const v = video.current;
    if (!v || !v.seekable.length) return { win: null, td: null, pieces: [], startDateMs: null };
    const h = hls.current as unknown as { latestLevelDetails?: LiveDetails | null; levels?: { details?: LiveDetails }[]; currentLevel?: number; liveSyncPosition?: number | null } | null;
    const det = h ? (h.latestLevelDetails ?? h.levels?.[Math.max(0, h.currentLevel ?? 0)]?.details ?? null) : null;
    const pieces = (det?.fragments ?? []) as ClockedPiece[];
    const sd = !h ? (v as HTMLVideoElement & { getStartDate?: () => Date }).getStartDate?.().getTime() : NaN;
    const win = liveSpanOf({ a: v.seekable.start(0), b: v.seekable.end(v.seekable.length - 1) }, pieces[0]?.start ?? null, h ? h.liveSyncPosition : null);
    return { win, td: det?.targetduration ?? null, pieces, startDateMs: sd !== undefined && Number.isFinite(sd) ? sd : null };
  };
  // The channel's programmes around what is on screen: the play answer's now / next, then the guide's listing for the channel (asked again
  // once the picture passes the last programme known, at most every 30 s), so the bar and Start from beginning follow the show on screen
  // across a programme change (15 Dec: both stayed on the show the channel was opened on; Start from beginning went away at 10:30).
  const [livePrograms, setLivePrograms] = useState<LiveProgram[]>(() => liveSeed(session));
  const liveAsked = useRef(0);
  useEffect(() => {
    setLivePrograms(liveSeed(session));
    liveAsked.current = 0;
  }, [session]);
  const askLiveGuide = (pictureMs: number) => {
    const lv = session.live;
    if (!lv || Date.now() - liveAsked.current < 30_000) return;
    const last = livePrograms.length ? Math.max(...livePrograms.map((p) => Date.parse(p.end))) : NaN;
    const known = livePrograms.some((p) => Date.parse(p.start) <= pictureMs && pictureMs < Date.parse(p.end));
    if (known && Number.isFinite(last) && last - pictureMs > 60_000) return;
    liveAsked.current = Date.now();
    // (the zapping lineup: cached 5 minutes, 3 hours of programmes, so this is mostly no request at all)
    void liveLineup(() => source.getLiveGuide({ hours: 3 })).then((lineup) => {
      const ch = lineup.find((c) => c.id === lv.channelId || !!c.altIds?.includes(lv.channelId));
      if (ch?.programs.length) setLivePrograms((had) => mergeProgrammes(had, ch.programs, Date.now()));
    });
  };
  // the loading orbs stay up until a picture is actually moving (not just until the session exists), and return on a stall
  const [shown, setShown] = useState(false);
  /** the film ran dry after it had played: its last picture is still on the element, so the loader goes over that, not over the backdrop */
  const [dry, setDry] = useState(false);
  const [controls, setControls] = useState(true);
  // Back put the bar away while paused: the paused picture stays clean until a key, a tap or play brings the bar back
  const [pauseQuiet, setPauseQuiet] = useState(false);
  useEffect(() => { if (playing) setPauseQuiet(false); }, [playing]);
  const [panel, setPanel] = useState<null | Panel>(null);
  const [strip, setStrip] = useState(false);
  const [more, setMore] = useState(false);
  const rootEl = useRef<HTMLDivElement>(null);
  // the Skip / Next cards sit just above the control panel whatever its height (More row, phone wrap)
  useEffect(() => {
    const root = rootEl.current;
    const bar = root?.querySelector('.vp-bottom');
    if (!root || !bar || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      root.style.setProperty('--vp-bh', `${(bar as HTMLElement).offsetHeight}px`);
      // how far the bar reaches above its scrub line: the scrub preview stands clear of the whole bar, title included
      const track = bar.querySelector('.vp-track');
      if (track) root.style.setProperty('--vp-lift', `${Math.round(track.getBoundingClientRect().bottom - bar.getBoundingClientRect().top)}px`);
    });
    ro.observe(bar);
    return () => ro.disconnect();
  }, []);
  const [scrub, setScrub] = useState<number | null>(null);
  // this title's own choices (set on its page), else the profile's defaults: audio English, subtitles Off, quality Auto
  const prefs = effectivePrefs(settings, session.titleId);
  // the track the BFF chose (best this device plays, in the profile's language) — Jellyfin's default track otherwise
  const [audio, setAudio] = useState<number>(session.audioIndex ?? session.audioChoice?.index ?? session.audioTracks.find((a) => lang3(a.language) === lang3(prefs.audioLang))?.index ?? session.audioTracks.find((a) => a.isDefault)?.index ?? session.audioTracks[0]?.index ?? 0);
  // subtitles follow the audio that actually plays: in your language only when that audio isn't (a release without the original track: none)
  const [sub, setSub] = useState<number>(() => {
    const burned = sitting.burnFor(session.itemId);
    if (burned !== null) return burned; // painted into the picture: the list shows it, and no second track goes over it
    const heard = session.audioTracks.find((a) => a.index === audio);
    return startSubtitleTrack(session.subtitleTracks, subtitleLangFor(prefs, settings, heard?.variant ?? heard?.language, session.originalLanguage), heard?.variant ?? heard?.language);
  });
  // the speed, the sound effects and the sleep timer outlive this player (an audio / quality switch, a reconnect, the next episode): sitting.ts
  const [rate, setRateState] = useState(() => sitting.rateFor(session));
  const setRate = (r: number) => (sitting.setRate(session, r), setRateState(r));
  const [countdown, setCountdown] = useState<number | null>(null);
  const [stillWatching, setStillWatching] = useState(false);
  /** the picked subtitles' first cues are still on their way (a cold stretch of the file): a small "Subtitles loading" note */
  const [subsWaiting, setSubsWaiting] = useState<SubsWait>(false);
  /** the translated track whose failure was already said out loud (once per pick, then the pill alone) */
  const saidUntranslated = useRef(-1);
  /** the last episode (or the last aired one) ended: a card says so and offers something else, instead of the player just closing */
  const [finale, setFinale] = useState(false);
  const isEpisode = !session.live && !session.preview && /^S\d+ · E\d+/.test(session.subtitle ?? '');
  const isFilm = !session.live && !session.preview && title?.kind === 'movie' && !dockCtx?.qs.get('extra');
  /** leave with nothing kept in the corner: the title is over, or the person said so */
  const leaveForGood = () => (dockCtx?.report(false), onExit());
  const [suggest, setSuggest] = useState<TitleSummary | null>(null);
  useEffect(() => {
    if (!finale || !title) return;
    let on = true;
    void source.getMoreLikeThis(title.kind, title.id).then((l) => on && setSuggest(l.find((x) => x.id !== title.id) ?? null)).catch(() => undefined);
    return () => void (on = false);
  }, [finale]); // eslint-disable-line react-hooks/exhaustive-deps
  const [why, setWhy] = useState(false);
  const [fx, setFxState] = useState(() => sitting.fxNow());
  const setFx = (f: { dialogue: boolean; night: boolean }) => (sitting.setFx(f), setFxState(f));
  const [sleep, setSleepState] = useState<Sleep>(() => sitting.sleepFor(session));
  const setSleep = useCallback((z: Sleep) => (sitting.setSleep(z), setSleepState(z)), []);
  const [devices, setDevices] = useState<RemoteDevice[] | null>(null);
  const [groups, setGroups] = useState<WatchGroup[] | null>(null);
  // the shared Watch Together session keeps its group across players (the next episode stays in the party)
  const [group, setGroup] = useState<WatchGroup | null>(() => source.watchTogether().current?.() ?? null);
  /** the watch-party link handed out from this player (shown in the panel: a TV or plain-http page can't copy) */
  const [partyUrl, setPartyUrl] = useState<string | null>(null);
  // arrived from a watch-party link (/party/…): join that group once (security/guest.ts lets this session in)
  useEffect(() => {
    if (!partyId || group?.id === partyId) return;
    const wt = source.watchTogether();
    void wt
      .join(partyId)
      .then((g) => (setGroup(g), toast(`Joined ${g.name}`)))
      .catch((e: Error) => toast(`Couldn’t join the watch party — ${e.message || 'ask for a new link'}`, 'err'));
  }, [partyId]); // eslint-disable-line react-hooks/exhaustive-deps
  // ---- watch party across homes (party/*): this player is the party's player while it is open ----
  const party = usePartyView();
  const [partyCode, setPartyCode] = useState<string | null>(null);
  const shareLink = usePartyShareLink(party.code ?? partyCode);
  // the party screen: a side panel (computers, tablets) or the lower half (phones); TVs keep the overlay chat
  const [partyPanelHidden, setPartyPanelHidden] = useState(false);
  const [partyFocus, setPartyFocus] = useState(0);
  const [partyInviteFirst, setPartyInviteFirst] = useState(false);
  const [partyW, setPartyW] = useState(savedPanelW);
  const [partyPopped, setPartyPopped] = useState(false);
  /** a watch party is about a film or an episode: Live TV, sports and trailers never show any of it (Edison, 11 Dec) */
  const partyOk = !session.live && !session.ephemeral;
  const partyOn = partyOk && party.status !== 'off';
  const partyPanel = partyOn && !party.remote && !isTvClient() && !mini && !partyPanelHidden;
  /** the picture makes room for the panel (not when it has popped out into its own window) */
  const partySide = partyPanel && !partyPopped;
  useEffect(() => {
    const page = rootEl.current?.closest<HTMLElement>('.player-page');
    if (!page) return;
    page.setAttribute('data-party-side', partySide ? '1' : '0');
    if (partySide) page.style.setProperty('--party-w', `${partyW}px`);
    return () => page.removeAttribute('data-party-side');
  }, [partySide, partyW]);
  const partyTitle = (): PartyTitle => {
    const epId = new URLSearchParams(playPath.split('?')[1] ?? '').get('episode');
    const ep = epId && title ? everyEpisode(title).find((e) => e.id === epId || e.jellyfinId === epId) : undefined;
    return {
      kind: title?.kind === 'show' || ep ? 'show' : 'movie',
      id: session.titleId,
      name: title?.title ?? session.title,
      ...(ep ? { season: ep.season, episode: ep.number } : {}),
      ...(session.durationSec ? { durationSec: Math.round(session.durationSec) } : {}),
    };
  };
  const partyStall = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** the play / pause the party applied here: its media event must not be sent back as this home's own press */
  const partyApplied = useRef<{ kind: 'pause' | 'unpause'; at: number } | null>(null);
  const partyStalled = useRef(false);
  /** this stream has started once: the start itself is no press (a film that has loaded joins the party where it is) */
  const partyStarted = useRef(false);
  const partySession = useRef('');
  useEffect(() => {
    // (this runs again when the title's details come in: the same stream, which may have started and been paused by then)
    if (partySession.current !== session.playSessionId) partyStarted.current = !!video.current && !video.current.paused;
    partySession.current = session.playSessionId;
    if (partyHub.notice) toast(partyHub.notice, 'err');
    partyHub.notice = null;
    if (session.live || session.ephemeral) {
      // Live TV / a trailer is not part of a party: going there ends the one this device was in (a trailer is a short detour)
      if (session.live && partyHub.current.status !== 'off' && !partyHub.current.remote) partyHub.leave();
      return;
    }
    // back after a reload: rejoin the party this browser was in, when it is about this title
    const saved = partyHub.current.status === 'off' ? partyHub.saved() : null;
    if (saved && saved.t.id === session.titleId) void partyHub.join(saved, profileName(), { host: partyHub.savedHost() }).catch(() => undefined);
    partyHub.attach({
      pos: () => video.current?.currentTime ?? 0,
      playing: () => !!video.current && !video.current.paused,
      play: () => {
        if (video.current && !video.current.paused) return;
        partyApplied.current = { kind: 'unpause', at: Date.now() };
        playNow(true);
      },
      pause: () => {
        // (standing still but about to play, once a jump has landed: that play is called off too, or the pause was lost here)
        // (a film that has not started yet still has to: that is what brings it to the party's spot, where it is paused)
        if (video.current?.paused) return void (started.current && (wantPlay.current = false));
        partyApplied.current = { kind: 'pause', at: Date.now() };
        pauseNow(true);
      },
      seek: (sec) => {
        const v = video.current;
        if (!v) return;
        reachedStart.current = true; // the party's spot is this viewer's place now: saved as it is
        v.currentTime = sec;
        setT(sec);
      },
      // a small drift is closed by playing a touch faster / slower (the browser keeps the pitch), not by a jump
      rate: (r) => {
        const v = video.current;
        if (v) v.playbackRate = r;
      },
      title: partyTitle,
    });
    const v = video.current;
    // a stall longer than a moment makes the other homes wait for this one
    const waiting = () => {
      clearTimeout(partyStall.current);
      partyStall.current = setTimeout(() => {
        partyStalled.current = true;
        partyHub.playing?.localStall();
      }, 1200);
    };
    // (sought again with the picture up: a jump asked for before the film had loaded is lost)
    let caughtUp = false;
    const landed = () => {
      if (!caughtUp) partyHub.playing?.catchUp();
      caughtUp = true;
    };
    const resumed = () => {
      clearTimeout(partyStall.current);
      if (partyStalled.current) partyHub.playing?.localReady();
      partyStalled.current = false;
    };
    // the picture started (or stopped) by itself: a controller tells the party now, not at the next press
    const flipped = () => partyHub.playing?.restate();
    v?.addEventListener('waiting', waiting);
    v?.addEventListener('playing', resumed);
    v?.addEventListener('playing', landed);
    v?.addEventListener('canplay', resumed);
    v?.addEventListener('play', flipped);
    v?.addEventListener('pause', flipped);
    const unsub = partyHub.subscribe((_pv, e) => {
      // (who paused / played / skipped: PartyNotes, a glass note in the picture's corner)
      if (e?.type === 'ended') toast(`${e.by} ended the party`, 'info');
      if (e?.type === 'full') (toast(partyHub.notice ?? '', 'err'), (partyHub.notice = null));
      if (e?.type === 'navigate') {
        const at = (x: Episode) => x.season === e.title.season && x.number === e.title.episode;
        if (title) void withSpecials(source, title, at).then((t) => {
          const ep = everyEpisode(t).find(at);
          if (ep) nav(`/play/${encodeURIComponent(session.titleId)}?episode=${encodeURIComponent(ep.id)}&flow=1`, { replace: true });
        });
      }
    });
    return () => {
      clearTimeout(partyStall.current);
      v?.removeEventListener('waiting', waiting);
      v?.removeEventListener('playing', resumed);
      v?.removeEventListener('playing', landed);
      v?.removeEventListener('canplay', resumed);
      v?.removeEventListener('play', flipped);
      v?.removeEventListener('pause', flipped);
      unsub();
      partyHub.attach(null);
    };
  }, [session.playSessionId, title?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const hostedOnce = useRef(false);
  useEffect(() => {
    if (!hostParty || hostedOnce.current || session.live || session.ephemeral) return;
    hostedOnce.current = true;
    // a reload of this page rejoins the party it started (the attach effect above) instead of starting another
    const saved = partyHub.saved();
    if (partyHub.current.remote) partyHub.leave(); // (this phone was a TV's remote: a party asked for here is a new one)
    if (partyHub.current.status !== 'off' || (saved && saved.t.id === session.titleId)) return;
    void partyRelay().then((relay) => {
      if (relay) return (setPartyInviteFirst(true), void startHomeParty(true));
      // no parties across homes on this server: the party button starts the kind it does have, and shows its invite before the film
      pauseNow();
      setPanel('together');
      void joinGroup(null).then((g) => g && void shareParty(g));
    });
  }, [hostParty, session.playSessionId]); // eslint-disable-line react-hooks/exhaustive-deps
  const startHomeParty = async (quiet = false) => {
    try {
      const code = await partyHub.host(partyTitle(), profileName(), { profileId: profile?.id });
      setPartyCode(code);
      setPartyPanelHidden(false);
      if (quiet && !isTvClient()) return; // the panel opens on its invite sheet
      if (isTvClient()) return void setPanel('together'); // the TV shows its QR code there
      // the short link a friend opens without signing in here (the long one if the relay can't take it)
      const link = (await shortPartyLink(code)) ?? longPartyLink(code);
      try {
        if (!navigator.clipboard) throw new Error('no clipboard');
        await navigator.clipboard.writeText(link);
        toast('Party link copied: send it to the other home');
      } catch {
        toast('The party link is shown in the panel', 'info');
      }
    } catch (e) {
      toast((e as Error).message || 'Couldn’t start the party', 'err');
    }
  };
  const [wdts, setWdts] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);
  /** the subtitles C turns back on */
  const lastSub = useRef(-1);
  const [full, setFull] = useState(isFullscreen);
  useEffect(() => {
    const read = () => setFull(isFullscreen());
    document.addEventListener('fullscreenchange', read);
    document.addEventListener('webkitfullscreenchange', read);
    return () => (document.removeEventListener('fullscreenchange', read), document.removeEventListener('webkitfullscreenchange', read));
  }, []);
  const [burnAsk, setBurnAsk] = useState<number | null>(null);
  // ---- volume (web / desktop slider; phones and TVs keep the hardware / remote volume and only get Mute) ----
  // this device's last level (localStorage) first, else the profile setting
  // every play starts with sound (the level is kept; a mute lasts for the play it was pressed in): readVolume, shared with the Watch stage
  const [vol, setVol] = useState<{ v: number; muted: boolean }>(() => readVolume(settings));
  const volRef = useRef(vol);
  volRef.current = vol;
  /** the browser would only start the picture silent (autoplay policy: Safari / iPad when no tap started the play): a "Sound on" pill
   *  shows, and the first touch or key anywhere gives the sound back (a tap counts as the permission the browser wants) */
  const [soundPrompt, setSoundPrompt] = useState(false);
  /** muted by the browser's policy, not by the person: nothing may unmute it but a touch / key (an unmute without one makes Safari pause) */
  const policyMuted = useRef(false);
  const soundOnNextTouch = (el: HTMLVideoElement) => {
    if (policyMuted.current) return;
    policyMuted.current = true;
    setSoundPrompt(true);
    const unmute = () => {
      window.removeEventListener('pointerdown', unmute);
      window.removeEventListener('keydown', unmute);
      policyMuted.current = false;
      if (!volRef.current.muted) el.muted = false;
      setSoundPrompt(false);
    };
    window.addEventListener('pointerdown', unmute);
    window.addEventListener('keydown', unmute);
  };
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  // this device only (watchControls.readVolume): a level set here never turns another device down, so nothing goes to the profile
  const changeVolume = useCallback((next: { v: number; muted: boolean }) => {
    setVol(next);
    save('player.volume', next);
  }, []);
  // round 10: while the film is on screen, background requests never open the sign-in sheet (app/reauth.ts)
  useEffect(() => {
    reauth.playerOpen(true);
    return () => reauth.playerOpen(false);
  }, []);
  const hideTimer = useRef<ReturnType<typeof setTimeout>>();
  const dismissedNext = useRef(false);
  const remoteEcho = useRef(0);
  const caps = source.caps();
  const decision = session.qualityPath?.decision ?? (session.protocol === 'hls' ? 'transcode' : 'direct');
  const fxAvail = useAvPlay
    ? { ok: false, reason: 'Samsung AVPlay sends the sound straight to the TV or soundbar; switch to the web player for these effects.' }
    : audioEffectsAvailable(caps, session.audioOut?.codec ?? session.audioTracks.find((a) => a.index === audio)?.codec, decision);

  // ---- recovery: what went wrong → what to do (shared/player-recovery.ts) ----
  const lastPos = useRef(session.startSec);
  const pending = useRef<{ t: ReturnType<typeof setTimeout>; run: () => void } | null>(null);
  const schedule = (run: () => void, ms: number) => {
    if (pending.current) clearTimeout(pending.current.t);
    const p = { run, t: setTimeout(() => ((pending.current = null), run()), ms) };
    pending.current = p;
  };
  /** position when an in-place reconnect (startLoad) began: cleared by the next loaded fragment or 10 s of playback */
  const reconnectFrom = useRef<number | null>(null);
  const reconnected = () => {
    if (reconnectFrom.current === null) return;
    reconnectFrom.current = null;
    recoveryLog({ step: 'reconnected', reason: 'loading again', pos: video.current?.currentTime ?? 0 });
    onRecovered();
  };
  const act = useRef<(a: RecoveryAction) => void>(() => undefined);
  /** this session's clock has run: its picture and sound did start */
  const ran = useRef(false);
  /** a new session is on its way (resession / give-up): the old element must not be played again meanwhile, or the picture runs on,
   *  pauses and jumps back when the new one arrives (the "play, pause, play" after resuming from a long pause) */
  const leaving = useRef(false);
  useEffect(() => {
    leaving.current = false;
  }, [session]);
  act.current = (a: RecoveryAction) => {
    const pos = video.current && video.current.currentTime > 0 ? video.current.currentTime : lastPos.current;
    recoveryLog({ step: a.step, reason: a.reason, pos });
    // tell the server (best effort): it tells file faults from slow / network ones; only the former can demote a source
    const lf = policy.lastFault;
    if (lf && a.step !== 'ignore') void source.reportFault?.(session, { kind: lf.kind, status: lf.status, detail: a.reason.slice(0, 160) }, pos)?.catch(() => undefined);
    // a TV's own player opens the film's file: it refused it, or never got it going (a line that stalls once later on is not the file's fault; one that
    // stalls again before it has played well is asked for repackaged)
    const fileRefused = !!caps.tvEngine && session.protocol === 'direct' && a.step === 'resession' && (lf?.kind === 'unsupported' || lf?.kind === 'decode' || (lf?.kind === 'stall' && (!ran.current || policy.stallsAgain)));
    if (fileRefused && !ran.current) noteFileDirect(false);
    switch (a.step) {
      case 'ignore':
        return;
      case 'startLoad':
        onReconnecting(a.reason);
        reconnectFrom.current = pos;
        schedule(() => hls.current?.startLoad(Math.max(0, pos - 1)), a.delayMs);
        return;
      case 'recoverMedia':
        hls.current?.recoverMediaError();
        return;
      case 'swapAudio':
        hls.current?.swapAudioCodec();
        hls.current?.recoverMediaError();
        return;
      case 'resession':
        leaving.current = true;
        onReconnecting(a.reason);
        schedule(() => onFault(pos, a.reason, false, true, fileRefused), a.delayMs);
        return;
      case 'give-up':
        leaving.current = true;
        onFault(pos, a.reason, true, started.current);
    }
  };
  // back online while a retry is waiting: retry now
  useEffect(() => {
    const now = () => {
      const p = pending.current;
      if (!p) return;
      clearTimeout(p.t);
      pending.current = null;
      p.run();
    };
    window.addEventListener('online', now);
    return () => {
      window.removeEventListener('online', now);
      if (pending.current) clearTimeout(pending.current.t);
    };
  }, []);

  // ---- attach media: direct play first; hls.js only when the browser can't play HLS natively ----
  useEffect(() => {
    if (useAvPlay && avObject.current) video.current = new AvPlayElement(avObject.current) as unknown as HTMLVideoElement;
    const v = video.current!;
    let destroyed = false;
    noPicture.current = false;
    ran.current = false;
    picClockFrom.current = null;
    picClockLast.current = null;
    reachedStart.current = false;
    knownPos.current = session.startSec;
    let detachHls: (() => void) | undefined;
    const start = () => {
      if (session.startSec) v.currentTime = session.startSec;
    };
    // direct play (and native HLS): the element's own error. With hls.js attached, hls.js reports media errors itself.
    const onError = () => {
      if (hls.current || destroyed) return;
      const f = faultFromMediaError(v.error?.code);
      breadcrumb('media-element-error', { code: v.error?.code, message: v.error?.message });
      if (f) act.current(policy.decide(f));
    };
    v.addEventListener('error', onError);
    if (useAvPlay) {
      // AVPlay plays the file as it is: start on the title's audio language / track (what the BFF chose), not the container's first track
      const want = session.audioTracks.find((a) => a.index === audio);
      (v as unknown as AvPlayElement).preferAudio({ lang: want?.language, ordinal: want ? session.audioTracks.indexOf(want) : undefined });
      v.src = new URL(session.url, location.href).href;
      v.addEventListener('loadedmetadata', start, { once: true });
    } else if (needsHlsJs(v, session.protocol)) {
      // Jellyfin serves a single rendition, so there is no ABR ladder to tune. Buffers are sized for what a browser
      // or TV can actually hold (MSE quota ≈ 150 MB, less on Tizen): ~60 s ahead, ≤ 120 MB (player/hls.ts). The long
      // head start for a slow line lives on the NAS (server-side warming), not here.
      detachHls = attachStream(v, coverLive ? `${session.url}${session.url.includes('?') ? '&' : '?'}ads=1` : session.url, 'hls', {
        startSec: session.startSec,
        // live channels: start on the best rendition (the LAN is far faster than hls.js's 500 kbps first guess), sit a few
        // segments behind the live edge so one slow segment doesn't empty the buffer, and give slow origins time
        ...(session.live
          ? { config: liveHlsConfig({ safeStart: session.liveSafeStart, linkMbps: currentLinkMbps(linkSampler.mbps, session.liveLinkCapMbps) }) }
          : {}),
        onHls: (h, Ctor) => {
          hls.current = h;
          // an AES-128 channel (Pluto TV) loads whole segments: hls.js decrypts progressive chunks wrongly (liveStart.ts)
          if (session.live) progressiveOffForEncrypted(h as unknown as Parameters<typeof progressiveOffForEncrypted>[0], Ctor.Events);
          // start on the best sound the channel offers and this device decodes (5.1 / Dolby Digital Plus over stereo)
          h.on(Ctor.Events.AUDIO_TRACKS_UPDATED, () => {
            if (session.audioTracks.length) return;
            const ms = (window as unknown as { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource ?? window.MediaSource;
            const i = bestAudio(h.audioTracks as unknown as AudioRendition[], prefs.audioLang, (c) => !ms?.isTypeSupported || ms.isTypeSupported(`audio/mp4;codecs="${c}"`));
            if (i >= 0 && i !== h.audioTrack) h.audioTrack = i;
          });
          // the playlist's segments with their tags: the ad-break engine below reads them (a live channel's own breaks)
          h.on(Ctor.Events.LEVEL_UPDATED, (_e, d) => { cueFrags.current = d.details.fragments as unknown as { start: number; duration: number; tagList?: string[][] }[]; });
          w.__evsiuHlsInstance = h;
          w.__evsiuHls = { maxBufferLength: h.config.maxBufferLength, maxBufferSize: h.config.maxBufferSize };
        },
        // only fatal errors need us; hls.js handles the rest (a 4xx is never retried by hls.js, so it arrives fatal)
        onFatal: (data, HlsCtor) => {
          if (destroyed) return;
          const status = data.response?.code;
          // a live channel whose every stream is down: the relay answers 503 (channel_unavailable). Say so, don't retry for minutes
          if (session.live && status === 503 && (data.details === HlsCtor.ErrorDetails.MANIFEST_LOAD_ERROR || data.details === HlsCtor.ErrorDetails.FRAG_LOAD_ERROR)) {
            breadcrumb('live-unavailable', { details: data.details });
            act.current({ step: 'give-up', delayMs: 0, reason: 'channel unavailable' });
            return;
          }
          breadcrumb('hls.js-fatal', { type: data.type, details: data.details, status, reason: String((data as { reason?: unknown }).reason ?? '').slice(0, 200) });
          const kind = data.type === HlsCtor.ErrorTypes.MEDIA_ERROR ? 'media' : data.type === HlsCtor.ErrorTypes.NETWORK_ERROR ? (navigator.onLine === false ? 'offline' : 'network') : 'media';
          act.current(policy.decide({ kind: faultFromStatus(status) ?? kind, status, fatal: true }));
        },
        onFragLoaded: () => reconnected(),
        onIdleRestart: (t, state) => breadcrumb('idle-loaders', { t, state }),
      });
    } else {
      v.src = session.url;
      v.addEventListener('loadedmetadata', start, { once: true });
    }
    w.__evsiuPlayer = { video: v, session, engine: useAvPlay ? 'avplay' : needsHlsJs(v, session.protocol) ? 'hls.js' : 'html5' };
    return () => {
      destroyed = true;
      v.removeEventListener('error', onError);
      detachHls?.();
      hls.current = null;
      if (useAvPlay) (v as unknown as AvPlayElement).destroy();
    };
  }, [session]); // eslint-disable-line react-hooks/exhaustive-deps

  // one "play-report" line in the server log per play (player/playReport.ts): decision, first frame, stalls, dropped frames
  useEffect(() => {
    const v = video.current;
    if (!v || session.ephemeral) return;
    const ua = navigator.userAgent;
    const watch = watchPlay(v, { decision, protocol: session.protocol, live: !!session.live, audioOut: session.audioOut, engine: useAvPlay ? 'avplay' : engineOf(ua) });
    return () => watch.end();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const v = video.current;
    if (!v || useAvPlay) return;
    let t0 = -1;
    let played = false;
    /** where the clock stood when the loader came over a film that ran dry: it goes once the clock has left that spot (-1 = not dry) */
    let dryAt = -1;
    const stillDry = () => dryAt >= 0 && !v.paused && Math.abs(v.currentTime - dryAt) < 0.05;
    let dryTimer: ReturnType<typeof setTimeout> | undefined;
    const frame = () => {
      if (stillDry()) return;
      played = true;
      dryAt = -1;
      setShown(true);
      setDry(false);
    };
    const onPlaying = () => {
      clearTimeout(dryTimer);
      dryTimer = undefined;
      dryAt = -1;
      const rv = v as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number };
      if (rv.requestVideoFrameCallback) rv.requestVideoFrameCallback(frame);
      else frame();
    };
    const onTime = () => {
      if (t0 < 0) t0 = v.currentTime;
      if (!v.paused && v.currentTime > t0 + 0.05 && (v.readyState >= 3 || v.currentTime > t0 + 0.4)) frame(); // the clock moving IS the picture moving: a readyState stuck at 2 must not keep the wheel up
    };
    // a film that has played keeps its last picture while it waits, and the loader comes only when the wait lasts: a gap of a moment (a slow
    // line, the phone being turned) used to put the backdrop and the bubbles up each time (30 Dec 2026, an iPhone away from home)
    const onWait = () => {
      if (v.paused || v.seeking) return;
      if (!played) return setShown(false);
      if (dryTimer) return;
      const at = v.currentTime;
      dryTimer = setTimeout(() => {
        dryTimer = undefined;
        // (the clock may still run out the last sound after the picture has stopped)
        if (v.paused || v.seeking || Math.abs(v.currentTime - at) > DRY_LOADER_MS / 2000 || v.readyState >= 3) return;
        dryAt = v.currentTime;
        setDry(v.readyState >= 2);
        setShown(false);
      }, DRY_LOADER_MS);
    };
    const onEmptied = () => setDry(false); // (a rebuilt buffer: the element holds no picture any more)
    v.addEventListener('playing', onPlaying);
    v.addEventListener('timeupdate', onTime);
    v.addEventListener('waiting', onWait);
    v.addEventListener('emptied', onEmptied);
    // the wheel never outlives the picture: a pause during a stall, a seek that landed while paused, or an autoplay that was
    // refused leaves no 'playing' event to clear it — whenever the element holds a frame it can show, the wheel goes
    const clear = setInterval(() => {
      if (v.seeking) return;
      if (v.readyState < 2 && !(!v.paused && t0 >= 0 && v.currentTime > t0 + 0.4)) return;
      if (v.paused ? true : (v.readyState >= 3 && v.currentTime > t0) || v.currentTime > t0 + 0.4) frame();
    }, 500);
    return () => {
      clearInterval(clear);
      clearTimeout(dryTimer);
      v.removeEventListener('emptied', onEmptied);
      v.removeEventListener('playing', onPlaying);
      v.removeEventListener('timeupdate', onTime);
      v.removeEventListener('waiting', onWait);
    };
  }, [session, useAvPlay]);

  // ---- live pause: timeupdate stops while paused, so the window the relay still serves is re-read every second and the viewer is told
  //      how long this spot stays resumable (honest, not a silent jump to live later) ----
  const [pauseLeft, setPauseLeft] = useState<number | null>(null);
  useEffect(() => {
    if (!session.live || playing) { setPauseLeft(null); return; }
    const id = setInterval(() => {
      const v = video.current;
      if (!v || !v.paused || !v.seekable.length) return;
      const sk = { a: v.seekable.start(0), b: v.seekable.end(v.seekable.length - 1) };
      const buf: { a: number; b: number }[] = [];
      for (let i = 0; i < v.buffered.length; i++) buf.push({ a: v.buffered.start(i), b: v.buffered.end(i) });
      setWin((p) => (p && Math.abs(p.a - sk.a) < 0.5 && Math.abs(p.b - sk.b) < 0.5 ? p : sk));
      setPauseLeft(pauseTimeLeft(v.currentTime, sk, buf));
    }, 1000);
    return () => clearInterval(id);
  }, [session.live, playing]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- live adaptive quality: hls.js ABR follows bandwidth; this follows what the viewer gets. Two rebuffers within 45 s cap the
  //      rendition one level lower (a TV that cannot decode the top one downloads fine and ABR never notices), a long clean stretch tries
  //      one level up again. Says so (toast); with a single rendition there is nothing to lower and it stays silent. ----
  useEffect(() => {
    const v = video.current;
    if (!v || !session.live || useAvPlay) return;
    const gov = new QualityGovernor();
    let waitTimer: ReturnType<typeof setTimeout> | undefined;
    const lv = () => hls.current as unknown as { levels?: { height?: number; width?: number }[]; currentLevel: number; loadLevel: number; autoLevelCapping: number; nextLevel: number } | null;
    const apply = (c: { dir: 'down' | 'up'; cap: number; level: number } | null) => {
      const h = lv();
      if (!c || !h) return;
      h.autoLevelCapping = c.cap;
      if (c.dir === 'down') h.nextLevel = c.level; // switch at the next segment, no flush
      const label = levelLabel(h.levels?.[c.level]);
      crumb('q:' + c.dir, label ?? c.level);
      toast(c.dir === 'down' ? `Picture lowered${label ? ` to ${label}` : ''} to keep the channel playing` : `Trying a sharper picture${label ? ` (${label})` : ''} again`, 'ok');
    };
    const onWaiting = () => {
      if (!started.current || v.paused || v.seeking) return;
      clearTimeout(waitTimer);
      waitTimer = setTimeout(() => {
        if (v.paused || v.seeking || v.readyState >= 3) return;
        const h = lv();
        const n = h?.levels?.length ?? 0;
        if (n < 2) { crumb('q:single-level'); return; }
        apply(gov.stall(Date.now(), h!.loadLevel >= 0 ? h!.loadLevel : h!.currentLevel, n));
      }, 1500);
    };
    const onOk = () => clearTimeout(waitTimer);
    v.addEventListener('waiting', onWaiting);
    v.addEventListener('playing', onOk);
    v.addEventListener('pause', onOk);
    const tick = setInterval(() => {
      const h = lv();
      if (!h || v.paused || v.readyState < 3 || !started.current) return;
      apply(gov.healthy(Date.now(), h.levels?.length ?? 0));
    }, 5000);
    return () => {
      clearTimeout(waitTimer);
      clearInterval(tick);
      v.removeEventListener('waiting', onWaiting);
      v.removeEventListener('playing', onOk);
      v.removeEventListener('pause', onOk);
    };
  }, [session, useAvPlay]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- stall watchdog + "healthy again": no progress for stallMs while playing → recover; healthyMs of good
  //      playback → reset the counters and drop the Reconnecting toast ----
  const progressAt = useRef(Date.now());
  /** the clock at the last check, whether it was running then (not just landed after a jump), and the unstick tries at this spot */
  const unstuck = useRef({ t: -1, ran: false, n: 0, since: 0 });
  const noPicture = useRef(false);
  const noAudio = useRef(false);
  const silentSamples = useRef(0);
  const silentSampleT = useRef(0);
  const healthySince = useRef<number | null>(null);
  const stillSince = useRef(Date.now());
  /** where the clock stood at the last 'playing' that gave the watchdog its full wait again */
  const playingAt = useRef(-1);
  /** where this session's clock stood when it first had data: the no-picture check counts its 6 s from here */
  const picClockFrom = useRef<number | null>(null);
  const picClockLast = useRef<number | null>(null);
  const frozen = useRef({ frames: -1, t: 0 });
  const frozenFixAt = useRef(0);
  const frozenFixes = useRef(0);
  useEffect(() => {
    const id = setInterval(() => {
      const v = video.current;
      if (!v || holdPaused || !started.current) return;
      const now = Date.now();
      if (v.paused || v.ended) {
        progressAt.current = unstuck.current.since = now;
        return;
      }
      // stuck = the clock was running (not just landed after a jump), then stands still while the next seconds are loaded. It has its own
      // timer: 'playing' events, which restart the watchdog's, can come over and over from an engine whose clock does not move
      const u = unstuck.current;
      const step = v.currentTime - u.t;
      const aheadSec = loadedAhead(v);
      if (step) unstuck.current = { t: v.currentTime, ran: clockRan(step, u.ran), n: 0, since: now };
      else if (v.seeking || aheadSec < 2) u.since = now;
      else if (u.ran && shouldUnstick({ stillMs: now - u.since, aheadSec, seeking: v.seeking, tries: u.n })) {
        u.n++;
        u.since = now;
        breadcrumb('unstick', { t: v.currentTime, ready: v.readyState, n: u.n, ahead: aheadSec, engine: (w.__evsiuPlayer as { engine?: string } | undefined)?.engine });
        v.currentTime = u.t;
      }
      if (now - progressAt.current > policy.opts.stallMs) {
        breadcrumb('stall', { t: v.currentTime, ready: v.readyState, paused: v.paused, buffered: v.buffered.length ? [v.buffered.start(0), v.buffered.end(v.buffered.length - 1)] : null, engine: (w.__evsiuPlayer as { engine?: string } | undefined)?.engine });
        progressAt.current = now;
        // never started although the next seconds are loaded: this device does not play what it was sent, and asking for the same again
        // showed the loader for ever. A session it surely plays comes next, as after a refusal
        const deaf = !ran.current && !v.seeking && aheadSec >= 4 && document.visibilityState === 'visible';
        act.current(policy.decide({ kind: deaf ? 'unsupported' : 'stall' }));
      }
      // sound but no picture (a black screen): the clock runs, yet the decoder has produced no frame / no video size.
      // Logged once per session with what hls.js knows, so the cause is in the server log; then one fresh session.
      // 6 s of THIS session's clock, not 6 s into the film: a resume at 43:35 used to fire on the first tick, before the first 4K frame
      // was decoded, so every new session restarted itself (play, pause, play... six times, then gave up)
      // a jump (seek, resume, recovery re-seek) starts the count again: the first frame after it may take a moment too
      const jumped = picClockLast.current !== null && Math.abs(v.currentTime - picClockLast.current) > 3;
      picClockLast.current = v.currentTime;
      if (v.seeking || jumped) picClockFrom.current = null;
      else if (picClockFrom.current === null && v.readyState >= 2) picClockFrom.current = v.currentTime;
      const ranSec = picClockFrom.current === null ? 0 : v.currentTime - picClockFrom.current;
      if (ranSec > 1) ran.current = true;
      // (a TV's own engine may never count: player/engineFacts.ts)
      const frames = framesDecoded(v);
      if (!noPicture.current && ranSec > 6 && !v.paused && (v.videoWidth === 0 || frames === 0)) {
        noPicture.current = true;
        const hh = hls.current as unknown as { levels?: { width?: number; height?: number; videoCodec?: string; audioCodec?: string }[]; currentLevel?: number } | null;
        breadcrumb('no-picture', { t: v.currentTime, w: v.videoWidth, h: v.videoHeight, frames, level: hh?.levels?.[hh.currentLevel ?? 0], engine: (w.__evsiuPlayer as { engine?: string } | undefined)?.engine });
        // straight to a new H.264-only session (a 'decode' fault would first try recoverMediaError on the same feed)
        act.current(policy.decide({ kind: 'unsupported' }));
      }
      // the picture stopped while the sound plays on (a hole in the video track: the clock keeps running on the audio and the last frame
      // stays up). The decoded-frame count stands still while the clock moves: re-seek to the playhead, which makes the engine re-sync
      // the picture at the nearest keyframe (a short wait, never a frozen picture over running sound). Three in one session = a stall.
      {
        if (frames === undefined || frames === 0 || v.readyState < 2 || v.seeking) {
          frozen.current = { frames: frames ?? -1, t: v.currentTime };
        } else if (frames !== frozen.current.frames || v.currentTime < frozen.current.t) {
          frozen.current = { frames, t: v.currentTime };
        } else if (v.currentTime - frozen.current.t >= FROZEN_PICTURE_SEC && now - frozenFixAt.current > 10_000) {
          frozenFixAt.current = now;
          frozenFixes.current++;
          breadcrumb('frozen-picture', { t: v.currentTime, since: frozen.current.t, frames, n: frozenFixes.current, engine: (w.__evsiuPlayer as { engine?: string } | undefined)?.engine });
          frozen.current = { frames, t: v.currentTime };
          if (frozenFixes.current >= 3) {
            frozenFixes.current = 0;
            act.current(policy.decide({ kind: 'stall' }));
          } else {
            const at = v.currentTime;
            v.currentTime = at;
          }
        }
      }
      if (v.muted || v.volume === 0) silentSamples.current = 0;
      // picture and clock run but the decoder has produced no audio at all (a device that claims Dolby support and plays silence):
      // once per session, remember it for this device and start a new session that carries AAC instead
      if (!noAudio.current && !silentRetried.has(session.itemId) && ranSec > 8 && !v.paused && v.readyState >= 3 && !v.muted && v.volume > 0) {
        const decoded = soundDecoded(v);
        // one 8 s sample is not proof (a seek, a slow start, an audio-track switch): need two silent checks in a row, ≥ 8 s of playback apart
        if (decoded !== 0) silentSamples.current = 0;
        else if (silentSamples.current === 0) {
          silentSamples.current = 1;
          silentSampleT.current = v.currentTime;
        } else if (v.currentTime - silentSampleT.current >= 8) {
          noAudio.current = true;
          silentRetried.add(session.itemId); // once per title per page load: the new session remounts this player, so a ref would loop forever
          breadcrumb('no-audio', { t: v.currentTime, engine: (w.__evsiuPlayer as { engine?: string } | undefined)?.engine });
          disablePlatformAudio();
          onFault(v.currentTime, 'silent audio', false, true);
        }
      }
      // good playback is a clock that runs. Counted from 'playing' alone, a film that stood still after ten seconds was "healthy" before the
      // stall check looked: every count began again and the loader stayed up for ever (LG, 29 Dec 2026)
      if (step) stillSince.current = now;
      healthySince.current = healthyFrom(healthySince.current, step, now - stillSince.current, now);
      const ranWell = policy.ran(step);
      if (ranWell || (healthySince.current !== null && now - healthySince.current > policy.opts.healthyMs)) {
        healthySince.current = null;
        policy.healthy();
        if (caps.tvEngine && session.protocol === 'direct') noteFileDirect(true);
      }
    }, 1000);
    return () => clearInterval(id);
  }, [holdPaused, policy, onFault, session.itemId]);
  const pausedAt = useRef<number | null>(null);
  // ---- ONE rule for play / pause (how hls.js apps, Shaka's UI and Plex/Jellyfin web do it): there is a desired state, "should be
  //      playing", that starts true and turns false ONLY when a person (or a deliberate feature: sleep timer, Cast, hand-off, an ad
  //      hold, a watch-party pause) pauses. Everything else — a seek anywhere on the bar, a stall, a quality or audio switch, the OS or
  //      another app blipping the element, a route change — is put right by playing again, with backoff, never a tug of war ----
  const wantPlay = useRef(true);
  /** when a pointer last touched the seek bar: the click that follows a seek is the same gesture, not a Play/Pause press */
  const barPointerAt = useRef(0);
  const intent = useRef(0);
  const markIntent = () => {
    intent.current = Date.now();
  };
  const autoResumes = useRef<number[]>([]);
  const recoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** a press goes to the watch party the moment it is made, not when the element gets round to it (its event comes later): in
   *  between, the party's own word or the film's first picture could put the player back, and the press was lost for everyone */
  const tellParty = (playing: boolean) => {
    const pe = partyHub.playing;
    if (session.live || session.ephemeral || !pe?.isNews(playing)) return;
    if (playing) return pe.localPlay();
    if (!started.current) pe.catchUp(); // (no picture yet: the party stops where it is, not where this film was going to begin)
    pe.localPause();
  };
  /** a deliberate pause: stays paused until somebody presses play */
  const pauseNow = (byParty = false) => {
    if (wantPlay.current && !byParty) tellParty(false);
    wantPlay.current = false;
    markIntent();
    video.current?.pause();
  };
  /** play now (a press of play, a seek, a switch finishing): the desired state is playing again */
  const playNow = (byParty = false) => {
    if (!wantPlay.current && !byParty) tellParty(true);
    wantPlay.current = true;
    partyStarted.current = true; // (asked for: a press, never the film's own start)
    // back after a long pause: the transcode is gone and the link may be stale, so go straight to a fresh session at this spot. The
    // old element is never played first (it used to run for a moment, pause itself and then jump: play, pause, play)
    if (resumeNeedsNewSession()) return;
    ensurePlaying('play');
  };
  /** how the last press on the player started (mouse / touch / pen): a mouse click on the picture plays / pauses, a tap shows the controls */
  const lastPointer = useRef('');
  /** Play/Pause does what the button shows: while a fresh session is fetched after a long pause the old element is paused, yet the
   *  viewer asked to play, so a press pauses (it used to "play" again and keep going) */
  const togglePlay = () => {
    const v = video.current;
    if (!v) return;
    if (!v.paused || (wantPlay.current && leaving.current)) pauseNow();
    else playNow();
  };
  const resumeNeedsNewSession = (): boolean => {
    const v = video.current;
    if (!v || session.live || pausedAt.current === null || !policy.longPause(Date.now() - pausedAt.current)) return false;
    pausedAt.current = null;
    if (partyHub.playing?.isNews(true)) partyHub.playing.localPlay(); // the press itself: the party goes on now, this player follows with its new stream
    markIntent();
    setPlaying(true); // the button shows what was asked for; the loader covers the short wait
    act.current(policy.decide({ kind: 'long-pause' }));
    return true;
  };
  const awaitingReady = useRef(false);
  const startGateAt = useRef<number | null>(null);
  const startGateTimer = useRef<ReturnType<typeof setTimeout>>();
  const holdsPlayback = () => holdPaused || adHold.current || adBreakRef.current || casting;
  /** the hold (the "Resume?" prompt, a pre-buffer) as of now, for callbacks that outlive a render (an ad's end) */
  const holdRef = useRef(holdPaused);
  holdRef.current = holdPaused;
  const ensurePlaying = (why: string) => {
    const el = video.current;
    if (!el || !wantPlay.current || !mounted.current || leaving.current || !el.paused || el.ended || holdsPlayback()) return;
    if (document.visibilityState !== 'visible' && why !== 'visible') return;
    // the start-up loop (iOS Safari / native HLS): a play() while the header is loading or a seek to the resume point is in flight
    // gets aborted by that seek ("pause"), the recovery plays again into the next seek, and so on — pause, play, pause, play at the
    // very beginning. So wait for the element to be able to play (canplay / seeked) and play ONCE, without counting it as a retry.
    if (el.seeking || el.readyState < 2) {
      if (!awaitingReady.current) {
        awaitingReady.current = true;
        const go = () => {
          if (el.seeking || el.readyState < 2) return;
          for (const n of ['canplay', 'seeked', 'loadeddata']) el.removeEventListener(n, go);
          clearTimeout(readyTimer);
          awaitingReady.current = false;
          ensureRef.current('ready');
        };
        for (const n of ['canplay', 'seeked', 'loadeddata']) el.addEventListener(n, go);
        // never wait forever: after 8 s the normal retry rules take over
        const readyTimer = setTimeout(() => {
          for (const n of ['canplay', 'seeked', 'loadeddata']) el.removeEventListener(n, go);
          awaitingReady.current = false;
        }, 8000);
      }
      return;
    }
    // First picture of a film / episode: a transcode is still warming up (its first segments arrive one by one) or a direct file's first
    // bytes are still coming from Usenet, so
    // starting on a single segment plays 3 s, runs dry, pauses, resumes, runs dry… Hold the very first play until ~6 s are
    // buffered (at most 5 s of waiting; the loading screen stays up meanwhile), then play with a cushion.
    if (!started.current && !session.live && !useAvPlay && !hasNativePlayer() && why !== 'visible') {
      const ahead = (() => {
        for (let i = 0; i < el.buffered.length; i++) if (el.buffered.start(i) <= el.currentTime + 0.5 && el.buffered.end(i) >= el.currentTime) return el.buffered.end(i) - el.currentTime;
        return 0;
      })();
      startGateAt.current ??= Date.now();
      if (ahead < 6 && Date.now() - startGateAt.current < 5000 && !(el.duration && el.duration - el.currentTime < 8)) {
        clearTimeout(startGateTimer.current);
        startGateTimer.current = setTimeout(() => ensureRef.current('start-gate'), 100);
        return;
      }
    }
    const now = Date.now();
    autoResumes.current = autoResumes.current.filter((x) => now - x < 10_000);
    // something keeps pausing it (another app owns the audio, the OS): stop fighting after a few tries and show the play button
    if (autoResumes.current.length >= 6) {
      breadcrumb('autoplay-gave-up', { t: el.currentTime, ready: el.readyState, why, trace: trace.current.slice(-10).join(' | ') });
      wantPlay.current = false;
      setPlaying(false);
      setControls(true);
      return;
    }
    autoResumes.current.push(now);
    el.play().catch((err: unknown) => {
      // autoplay policy refused sound: start muted and hand the sound back on the next touch / key
      if ((err as { name?: string })?.name === 'NotAllowedError' && !el.muted) {
        el.muted = true;
        soundOnNextTouch(el);
        el.play().catch(() => undefined);
      }
    });
  };
  const ensureRef = useRef(ensurePlaying);
  ensureRef.current = ensurePlaying;
  // the Play / Pause icon always shows what the element is really doing (events can fire before listeners attach on a fresh session)
  useEffect(() => {
    const id = setInterval(() => {
      const el = video.current;
      if (!el || !started.current) return;
      const actuallyPlaying = !el.paused && !el.ended;
      // while we are quietly resuming a pause nobody asked for, the icon stays on Pause
      setPlaying(actuallyPlaying || (wantPlay.current && leaving.current) || (wantPlay.current && !holdPaused && el.paused && !el.ended && (awaitingReady.current || Date.now() - (autoResumes.current[autoResumes.current.length - 1] ?? 0) < 2500)));
    }, 400);
    return () => clearInterval(id);
  }, [session, holdPaused]);
  // a safety net behind the events: still paused although it should be playing → play (rate limited inside ensurePlaying)
  useEffect(() => {
    const id = setInterval(() => ensureRef.current('tick'), 1000);
    const vis = () => ensureRef.current('visible');
    document.addEventListener('visibilitychange', vis);
    return () => {
      clearInterval(id);
      clearTimeout(recoverTimer.current);
      document.removeEventListener('visibilitychange', vis);
    };
  }, []);
  // a jump whose spot is loaded and yet never lands: Safari's engine now and then loses a seek that comes while a piece is being added
  // (WebKit on Linux after a long pause, 1 time in 5; 24 Dec 2026), and then waits for ever, paused or not. Seeking again, there or anywhere
  // else, does not free it; a new buffer from hls.js does
  const lostSeek = useRef({ t: -1, since: 0, n: 0 });
  useEffect(() => {
    const id = setInterval(() => {
      const v = video.current;
      const s = lostSeek.current;
      if (!v || !v.seeking) {
        s.t = -1;
        return;
      }
      const now = Date.now();
      if (Math.abs(v.currentTime - s.t) > 0.5) lostSeek.current = { t: v.currentTime, since: now, n: 0 };
      else {
        const aheadSec = loadedAhead(v);
        if (aheadSec < 2) s.since = now;
        else if (shouldSeekAgain({ waitedMs: now - s.since, tries: s.n })) {
          s.n++;
          s.since = now;
          breadcrumb('seek-again', { t: s.t, ready: v.readyState, n: s.n, ahead: aheadSec, engine: (w.__evsiuPlayer as { engine?: string } | undefined)?.engine });
          if (hls.current) hls.current.recoverMediaError();
          else v.currentTime = s.t;
        }
      }
    }, 500);
    return () => clearInterval(id);
  }, []);
  // after any seek or a fresh buffer the element plays on by itself
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    const go = () => ensureRef.current('media-event');
    for (const n of ['seeked', 'canplay', 'loadeddata'] as const) v.addEventListener(n, go);
    return () => {
      for (const n of ['seeked', 'canplay', 'loadeddata'] as const) v.removeEventListener(n, go);
    };
  }, [session]); // eslint-disable-line react-hooks/exhaustive-deps
  const media = useRef({
    timeupdate: (_v: HTMLVideoElement) => undefined as void,
    durationchange: (_v: HTMLVideoElement) => undefined as void,
    progress: (_v: HTMLVideoElement) => undefined as void,
    play: (_v: HTMLVideoElement) => undefined as void,
    playing: (_v: HTMLVideoElement) => undefined as void,
    pause: (_v: HTMLVideoElement) => undefined as void,
    ended: (_v: HTMLVideoElement) => undefined as void,
  });
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    const names = Object.keys(media.current) as (keyof typeof media.current)[];
    const fns = names.map((n) => [n, () => media.current[n](v)] as const);
    for (const [n, f] of fns) v.addEventListener(n, f);
    return () => {
      for (const [n, f] of fns) v.removeEventListener(n, f);
    };
  }, [session]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- media event trace: what the element did just before a pause, so a pause nobody asked for can be told from a stall ----
  const trace = useRef<string[]>([]);
  const lastStall = useRef(0);
  const sessionAt = useRef(Date.now());
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    sessionAt.current = Date.now();
    const t0 = Date.now();
    const names = ['loadstart', 'loadedmetadata', 'canplay', 'playing', 'waiting', 'stalled', 'seeking', 'seeked', 'pause', 'play', 'ratechange', 'emptied', 'suspend', 'error'];
    // a jump: tell the NAS right away where playback is now (not at the next 10 s report), so its read-ahead moves there
    let seekTimer: ReturnType<typeof setTimeout> | undefined;
    const on = (e: Event) => {
      if (e.type === 'seeked' && started.current) {
        clearTimeout(seekTimer);
        seekTimer = setTimeout(() => report('progress'), 700);
      }
      if (e.type === 'waiting' || e.type === 'stalled' || e.type === 'seeking' || e.type === 'seeked' || e.type === 'emptied' || e.type === 'loadstart') lastStall.current = Date.now();
      trace.current.push(`${((Date.now() - t0) / 1000).toFixed(1)} ${e.type} t=${v.currentTime.toFixed(1)} rs=${v.readyState}${v.paused ? ' P' : ''}`);
      if (trace.current.length > 24) trace.current.shift();
    };
    for (const n of names) v.addEventListener(n, on);
    return () => {
      clearTimeout(seekTimer);
      for (const n of names) v.removeEventListener(n, on);
    };
  }, [session]);

  // ---- play / hold for resume prompt or pre-buffer ----
  useEffect(() => {
    const v = video.current!;
    if (holdPaused) v.pause();
    else if (openPaused.current) {
      // an audio switch made while paused: the new stream waits on the same frame until the viewer presses play
      openPaused.current = false;
      wantPlay.current = false;
      v.pause();
      setPlaying(false);
    } else {
      wantPlay.current = true; // a title (or a resumed one) starts by itself
      if (adHold.current || adBreakRef.current) return; // an ad is up: the picture starts when it ends (resumeMain)
      v.play().catch((err: unknown) => {
        // the browser refused to start with sound (autoplay policy, e.g. after a navigation without a fresh tap): start muted and
        // give the sound back on the next touch / key, so a title still starts by itself like before
        if ((err as { name?: string })?.name === 'NotAllowedError' && !v.muted) {
          v.muted = true;
          soundOnNextTouch(v);
          v.play().catch(() => setPlaying(false));
        } else if ((err as { name?: string })?.name === 'AbortError') ensureRef.current('start'); // Safari drops a play() that meets the load or seek of a fresh stream: asked again when it is ready, and the button stays on Pause
        else setPlaying(false);
      });
    }
  }, [holdPaused]);

  // ---- subtitles: WebVTT as <track>; ASS/SSA via libass (wasm); PGS on a canvas — never burned in unless chosen ----
  // only the picked track may show, also when the browser or hls.js switches one on later (subs.ts guardTextTracks)
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    const cues = session.subtitleTracks.find((x) => x.index === sub)?.cues;
    return guardTextTracks(v, (tt) => tt.id === `sub-${sub}` || (!!cues && tt === cueTrackFor(v, cues)));
  }, [sub, session]);
  useEffect(() => {
    const v = video.current!;
    const t = session.subtitleTracks.find((x) => x.index === sub);
    // a text track the server reads window by window from the file: shown at once (no wait for a whole-film extraction)
    if (t?.cues && !useAvPlay && (t.format ?? 'vtt') === 'vtt') {
      const dispose = attachCueWindows(v, t.cues, { label: t.label, lang: t.language, online: t.online, onWaiting: setSubsWaiting });
      return () => dispose();
    }
    // Samsung's own player draws under the page: text and picture subtitles are drawn over it; styled ones come as plain text
    const host = useAvPlay ? avObject.current?.parentElement ?? undefined : undefined;
    if (t?.cues && host && t.format !== 'pgs') return attachCueOverlay(v, host, t.cues, { label: t.label, lang: t.language, online: t.online, onWaiting: setSubsWaiting });
    if (t?.cues && t.format === 'pgs') return attachPgsWindows(v, t.cues, { host, onWaiting: setSubsWaiting });
    if (!t?.url || (!useAvPlay && t.format !== 'pgs' && t.format !== 'ass')) return;
    let dispose: Dispose | undefined;
    let stop = false;
    // styled subtitles need the whole track, which the server reads out of the film first: their plain lines show until it is here
    const lines = () => (t.cues && t.format === 'ass' ? attachCueWindows(v, t.cues, { label: t.label, lang: t.language, onWaiting: setSubsWaiting }) : undefined);
    let plain = lines();
    let again: ReturnType<typeof setTimeout> | undefined;
    // the drawing of styled ones can break (its worker did not load, or ran out of memory) and then takes itself off the screen without a
    // word: the plain lines come back at once, and it gets one more try
    const broke = (why: string) => {
      if (stop) return;
      breadcrumb('styled-subs', { why, again: !again });
      dispose = undefined;
      plain ??= lines();
      if (!again) again = setTimeout(draw, 1000);
      else if (!plain) toast('Couldn’t show these subtitles');
    };
    const draw = () => void (t.format === 'pgs' ? attachPgs(v, t.url!, host) : host ? attachVttOverlay(v, host, t.url!.replace(/\/Stream\.(ass|ssa)(?=$|\?)/i, '/Stream.vtt')) : attachAss(v, t.url!, broke))
      .then((d) => { if (stop) return d(); dispose = d; plain?.(); plain = undefined; })
      .catch((e: Error) => { if (!stop && !plain) toast(`Couldn’t show these subtitles: ${e.message}`); });
    draw();
    return () => {
      stop = true;
      clearTimeout(again);
      plain?.();
      dispose?.();
    };
  }, [sub, session]); // eslint-disable-line react-hooks/exhaustive-deps

  // subtitles move up above the control bar while it shows, and back down when it hides (a <track>'s cues once loaded, too)
  const barUp = controls || !playing || !!panel || strip;
  useEffect(() => {
    const v = video.current;
    setCueLift(v, barUp);
    if (!v) return;
    const again = () => setCueLift(v, barUp);
    // cues that load later (a <track> file, a new window) take the same line
    v.textTracks.addEventListener?.('change', again);
    const tracks = Array.from(v.textTracks);
    tracks.forEach((tt) => tt.addEventListener('cuechange', again));
    return () => {
      v.textTracks.removeEventListener?.('change', again);
      tracks.forEach((tt) => tt.removeEventListener('cuechange', again));
    };
  }, [barUp, sub, session]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    // a live channel is always at 1×: there is nothing ahead of the live edge to catch up to. A watch party too: everyone
    // watches at the same speed (the party nudges this player a few % itself to stay in step)
    const v = video.current;
    if (!v) return;
    const r = session.live || partyOn ? 1 : rate;
    // (a source that loads after this puts playbackRate back to defaultPlaybackRate: both are set)
    v.defaultPlaybackRate = r;
    v.playbackRate = r;
  }, [rate, session.live, partyOn]);
  useEffect(() => {
    const v = video.current;
    if (!v || !session.live) return;
    const lock = () => { if (v.playbackRate !== 1) v.playbackRate = 1; }; // PiP / media-key / extension speed changes
    v.addEventListener('ratechange', lock);
    return () => v.removeEventListener('ratechange', lock);
  }, [session]);

  // ---- Enhance Dialogue / Reduce Loud Sounds ----
  useEffect(() => {
    if (!video.current || !fxAvail.ok || useAvPlay) return;
    // live channels are mastered quieter than films and the TV's own volume is fixed by the remote: a TV gets a boost on live (about +4.5 dB)
    const boost = session.live && document.documentElement.classList.contains('layout-tv') ? 1.7 : 1;
    if (!applyAudioFx(video.current, { ...fx, boost }) && (fx.dialogue || fx.night)) toast('Audio effects aren’t available in this browser');
  }, [fx, fxAvail.ok]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const v = video.current;
    return () => void (v && releaseAudioFx(v));
  }, []);

  // ---- progress reporting: start, every 10 s, pause, stop ----
  // The last playhead this player saw. React detaches the <video> ref BEFORE it runs an unmounting effect's cleanup, so the final
  // 'stop' (Back / route change) used to find `video.current` null and send nothing: everything since the last 10 s tick was lost.
  const knownPos = useRef(session.startSec);
  /** the playhead has been where this play was meant to start (or the person sought): from then on every position is trusted */
  const reachedStart = useRef(false);
  const report = useCallback(
    (ev: 'start' | 'progress' | 'pause' | 'stop') => {
      const v = video.current;
      let pos = v && Number.isFinite(v.currentTime) ? v.currentTime : knownPos.current;
      if (!session.live && !positionTrusted(pos, { startSec: session.startSec, reached: reachedStart.current })) {
        // hls.js / the element still reads 0.x s while the seek to the resume point is in flight: that is not "back at the start".
        // Only a stop goes out (it closes the play), carrying the point this play began at.
        if (ev !== 'stop') return;
        pos = session.startSec;
      } else if (!session.live) reachedStart.current = true;
      if (pos > 0) knownPos.current = pos;
      lastReport.current = Date.now();
      void source.reportPlayback(session, pos, ev).catch(() => {});
    },
    [source, session],
  );
  // the stop is sent once per session: on unmount (in-app navigation) or when the page goes away (tab closed,
  // reload) — LiveSource sends it as a keepalive fetch, so it survives the unload. Ephemeral sessions (live TV,
  // trailers) need it too: it closes Jellyfin's live stream and frees the profile's screen.
  const stopped = useRef<PlaybackSession | null>(null);
  useEffect(() => {
    const stop = () => {
      if (stopped.current === session) return;
      stopped.current = session;
      report('stop');
    };
    // the app is hidden (Home button, another app, screen off): the position is saved NOW, not at the next 10 s tick that may never come
    const hide = (e?: Event) => { if ((e?.type === 'freeze' || document.visibilityState === 'hidden') && started.current && stopped.current !== session) report('progress'); };
    // the Android shell is about to pause the WebView (Home, another app, the screen off): MainActivity.onPause dispatches this just before it
    // pauses the <video>; the pause is reported now, with keepalive, because the page may not run another timer tick
    const appPause = () => { if (started.current && stopped.current !== session) report('pause'); };
    window.addEventListener('evsiu:app-pause', appPause);
    document.addEventListener('visibilitychange', hide);
    document.addEventListener('freeze', hide); // the Page Lifecycle API: a webview about to be frozen (no more timers)
    window.addEventListener('pagehide', stop);
    return () => {
      window.removeEventListener('evsiu:app-pause', appPause);
      document.removeEventListener('visibilitychange', hide);
      document.removeEventListener('freeze', hide);
      window.removeEventListener('pagehide', stop);
      stop();
    };
  }, [report, session]);

  /** Back out of the player. The place is saved; the stop goes out when this player closes (above), not here: on a phone the film goes on in
   *  the corner, and a stop ended its converter, so it paused and loaded again a moment after leaving (30 Dec 2026) */
  const leave = () => {
    if (started.current) report('progress');
    onExit();
  };

  const menuOpen = useRef(false);
  menuOpen.current = !!panel || more || strip;
  const showControls = useCallback(() => {
    setControls(true);
    setPauseQuiet(false);
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => {
      if (!video.current || video.current.paused) return;
      // an open menu never leaves by itself, with any input (somebody is reading it): Back, a choice or a press outside it closes it. The bar alone goes,
      // unless a pointer rests on its buttons (:hover only where there is a real pointer; on a touch screen it sticks after a tap)
      if (menuOpen.current) return showControlsRef.current();
      const canHover = typeof matchMedia !== 'undefined' && matchMedia('(hover: hover)').matches;
      if (document.querySelector(canHover ? '.vp-buttons:hover, .modal' : '.modal')) return showControlsRef.current();
      setControls(false);
    }, 4000);
  }, []);
  const showControlsRef = useRef<() => void>(() => undefined);
  showControlsRef.current = showControls;

  // one system for every extra tab (quality, audio, subtitles, speed, info, episodes, the strip, the overflow menu): it closes when
  // the tab is hidden or the app leaves the foreground, on Back / Escape (the back handler below: one place, no second listener), on a tap / click outside it, and on rotate / fullscreen
  const closeMenus = useCallback(() => {
    setPanel(null);
    setStrip(false);
    setMore(false);
  }, []);
  useEffect(() => {
    const hidden = () => document.hidden && closeMenus();
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', closeMenus);
    window.addEventListener('blur', closeMenus);
    window.addEventListener('orientationchange', closeMenus);
    document.addEventListener('fullscreenchange', closeMenus);
    document.addEventListener('webkitfullscreenchange', closeMenus);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', closeMenus);
      window.removeEventListener('blur', closeMenus);
      window.removeEventListener('orientationchange', closeMenus);
      document.removeEventListener('fullscreenchange', closeMenus);
      document.removeEventListener('webkitfullscreenchange', closeMenus);
    };
  }, [closeMenus]);

  // the element follows the level smoothly (no clicks); a new session / element starts at it directly
  const volApplied = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const v = video.current;
    if (!v || useAvPlay) return;
    const target = vol.muted ? 0 : playerGain(vol.v);
    if (volApplied.current !== v) {
      volApplied.current = v;
      v.volume = target;
      v.muted = vol.muted || policyMuted.current;
      return;
    }
    if (!vol.muted && !policyMuted.current) v.muted = false;
    return rampVolume(v, target, 160, () => {
      if (volRef.current.muted) v.muted = true;
    });
  }, [vol, session, useAvPlay, playing]);

  const miniRef = useRef(mini);
  miniRef.current = mini;
  // once a picture has been on screen the film is worth keeping: a short stall (`shown` goes off for the wheel) as Back is pressed must not end it
  useEffect(() => { if (shown && !useAvPlay) dockCtx?.report(true); }, [shown]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => dockCtx?.report(false), []); // eslint-disable-line react-hooks/exhaustive-deps
  const zap = useZap(session.live);
  // ONE capture-phase listener owns every remote key the player cares about (playerKeys.ts documents the state machine). It runs before the
  // app-wide D-pad engine and stops the key there when the player acts on it, so one press is never handled twice. Every key (also a held
  // one) resets the auto-hide timer.
  const keyApi = useRef<{ stepScrub: (dir: 'left' | 'right') => void; openStrip: () => void; skipBy: (sec: number, held?: boolean) => void; letter: (a: LetterAct) => void }>({ stepScrub: () => undefined, openStrip: () => undefined, skipBy: () => undefined, letter: () => undefined });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (miniRef.current) return;   // docked in the corner: the keyboard belongs to the page being browsed
      if (adBreakRef.current) return; // an ad is up: the keys wait (Back still leaves)
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (isTypingKey(e)) return; // the party chat's box: a space is a space, not play / pause
      // a question is open (Still watching?, resume): it is drawn at the body, outside the player, and every key is for it
      if (document.querySelector('.modal-scrim')) return;
      const root = rootEl.current;
      const shown = !!root?.classList.contains('show');
      const letter = letterAct(e, !!session.live);
      if (letter) {
        e.preventDefault();
        e.stopImmediatePropagation();
        showControls();
        return keyApi.current.letter(letter);
      }
      const kind = classifyKey(e);
      const env = readKeyEnv(root, kind, { shown, live: !!session.live, held: e.repeat });
      // every key resets the auto-hide timer, except Back: it must not bring the bar back just before the back handler decides what to do
      // with it (React flushes a keydown's state update in a microtask, i.e. before the app's Back listener runs); the back handler resets it itself
      if (kind !== 'back') showControls();
      const v = video.current;
      if (!v) return;
      const act = decideKey(kind, env);
      if (!act.consume) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (act.zap) return zap(act.zap);
      if (act.closeMenus) closeMenus();
      if (act.openStrip) keyApi.current.openStrip();
      else if (act.focusPrimary) setFocus('SCRUBBER');
      if (act.step) keyApi.current.stepScrub(act.step);
      if (act.skip && session.live) liveSkip(v, act.skip);
      else if (act.skip) keyApi.current.skipBy(act.skip, e.repeat);
      if (act.toggle === 'play') playNow();
      else if (act.toggle === 'pause') pauseNow();
      else if (act.toggle) togglePlay();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointermove', showControls);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointermove', showControls);
    };
  }, [showControls, session.live, zap]); // eslint-disable-line react-hooks/exhaustive-deps

  // Back: menus first (More row, a panel, the tab strip), then a visible bar, then the player
  useBackHandler(() => {
    if (finale) return leaveForGood();
    if (strip) {
      setStrip(false);
      setPanel(null);
      showControls();
      setTimeout(() => setFocus('SCRUBBER'), 30);
      return;
    }
    if (panel) {
      const opener = panel;
      setPanel(null);
      showControls();
      setTimeout(() => {
        const k = document.querySelector(`.vp [data-testid="vp-${opener}"]`)?.getAttribute('data-fk');
        setFocus(k && doesFocusableExist(k) ? k : 'SCRUBBER');
      }, 30);
      return;
    }
    if (more) {
      setMore(false);
      showControls();
      setTimeout(() => setFocus('VP-play'), 30);
      return;
    }
    // a visible bar always goes first (paused, buffering or playing): Back with the bar up hides it, the next Back leaves
    if (rootEl.current?.classList.contains('show') && (controls || !playing)) {
      clearTimeout(hideTimer.current);
      setControls(false);
      if (!playing) setPauseQuiet(true);
      return;
    }
    leave();
  }, !mini);

  const segment: MediaSegment | undefined = activeSegment(session.segments, t);
  const segType = segment?.type;
  useEffect(() => {
    if (segType) return;
    // a skip button just went away: keep the remote usable by parking focus on the scrubber
    const id = setTimeout(() => {
      const k = getCurrentFocusKey();
      if (!k || k === 'SKIP-btn' || !doesFocusableExist(k)) setFocus('SCRUBBER');
    }, 30);
    return () => clearTimeout(id);
  }, [segType]);
  const outro = session.segments.find((s) => s.type === 'Outro');
  // the card opens when the credits start (shared/up-next-rules.ts): a trustworthy Outro marker, else a credits chapter, else the last 40 s
  const creditsAt = creditsStart({ dur, outroStartSec: outro?.startSec, chapters: session.chapters });
  const nearEnd = !!session.next && inCredits(t, dur, creditsAt);

  // ---- prepare the next episode in the background ----
  // Once the viewer has settled in (90 s, or half of a very short episode) the next episode is made ready on the NAS:
  //   · not on the NAS yet → request it and follow it to "ready" (searching → downloading → library), retrying a failed
  //     attempt a few times a minute apart (a takedown, a slow indexer) — never a single shot that gave up silently;
  //   · on the NAS → nothing to fetch (the server's library healer replaces a file Usenet has since taken down).
  // As soon as it is ready and the episode is past its midpoint (or in its last 5 minutes), the stream is warmed — the server
  // builds the session and the first bytes are pulled — so "Next" and autoplay start from warm caches.
  const tRef = useRef(t);
  const durRef = useRef(dur);
  tRef.current = t;
  durRef.current = dur;
  const [nextReady, setNextReady] = useState(false);
  /** the arr has no acceptable release of the next episode (all blocklisted / failed): shown on the Up Next card, retried by the schedule */
  const [nextNoRelease, setNextNoRelease] = useState(false);
  const [nextNotOut, setNextNotOut] = useState('');
  const nextId = session.next?.episodeId;
  useEffect(() => {
    setNextReady(false);
    setNextNoRelease(false);
    warmFails.current = 0;
    if (!nextId || !title || settings.prepareNext === false) return;
    const ep = title.seasons?.flatMap((s) => s.episodes).find((e) => e.id === nextId);
    let stopped = false;
    let cancel: (() => void) | undefined;
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = () => {
      if (stopped) return;
      if (!nextPrewarmDue(tRef.current, durRef.current)) {
        timer = setTimeout(run, 4000);
        return;
      }
      // an episode the title page lists as ready is still verified once; tmdbep ids are Gets
      const epId = ep ? fetchEpisodeId(title.tmdbId, ep) : nextId;
      // resolve-ahead first: the release is found and verified before the background prepare asks for the episode
      resolveEpisodeAhead(source, title.id, epId, 'next-episode');
      cancel = source.prepare(title, (ev) => {
        if (stopped) return;
        setNextNoRelease(isNoRelease(ev.stage));
        setNextNotOut(isNotReleased(ev.stage) ? ev.message ?? 'Not released yet' : '');
        if (ev.step === 'ready') setNextReady(true);
        else if (ev.step === 'failed' && ++attempts < 4) timer = setTimeout(run, 60_000);
      }, { episodeId: epId, season: ep?.season, background: true });
    };
    run();
    return () => {
      stopped = true;
      cancel?.();
      if (timer) clearTimeout(timer);
    };
  }, [nextId, title, source, settings.prepareNext]);

  const warmedStream = useRef('');
  const warmFails = useRef(0);
  useEffect(() => {
    const nx = session.next;
    if (!nx || dur <= 0 || warmedStream.current === nx.episodeId || warmFails.current >= 2) return;
    if (!(t >= dur * 0.5 || dur - t < 300)) return;
    const ep = title?.seasons?.flatMap((s) => s.episodes).find((e) => e.id === nx.episodeId);
    if (!nextReady && ep?.availability.state !== 'ready') return;
    warmedStream.current = nx.episodeId;
    void source
      .startPlayback(session.titleId, { episodeId: ep?.id ?? nx.episodeId, startSec: 0 })
      .then((s2) => fetch(s2.url, { headers: { Range: 'bytes=0-65535' }, cache: 'no-store' }).then((r) => r.body?.cancel?.()))
      .catch(() => {
        // the warm-up couldn't open it: let the next check run again (and the server heal a dead file)
        warmFails.current++;
        warmedStream.current = '';
        setNextReady(false);
      });
  }, [t, dur, session.next, session.titleId, title, source, nextReady]);

  // ---- sleep timer ----
  useEffect(() => {
    w.__evsiuSleep = sleep;
    if (!sleep || sleep.kind !== 'timer') return;
    const ms = sleep.endsAt - Date.now();
    const id = setTimeout(() => {
      pauseNow();
      setSleep(null);
      toast('Sleep timer: paused');
    }, Math.max(0, ms));
    return () => clearTimeout(id);
  }, [sleep, setSleep, toast]);

  // ---- next episode card / autoplay countdown ----
  // countdown: null = card closed; n >= 0 = counting down to autoplay; -1 = autoplay is off: the card stays up with "Play now" and no clock
  useEffect(() => {
    if (!nearEnd || dismissedNext.current || countdown !== null || sleep?.kind === 'episode') return;
    setCountdown(settings.autoplayNext ? 10 : -1);
  }, [nearEnd, settings.autoplayNext, countdown, sleep]);
  // seeking back out of the credits closes the card (and re-arms it for the next time the credits start)
  useEffect(() => {
    if (!nearEnd && countdown !== null) {
      setCountdown(null);
      dismissedNext.current = false;
    }
  }, [nearEnd, countdown]);
  // the clock runs on its own interval (not re-armed by the player's many re-renders) and holds while a person has paused:
  // pausing on the credits used to leave the clock running, and the next episode started under a paused picture
  const counting = countdown !== null && countdown >= 0;
  useEffect(() => {
    if (!counting) return;
    const id = setInterval(() => {
      if (!wantPlay.current) return;
      setCountdown((c) => (c === null || c < 0 ? c : c - 1));
    }, 1000);
    return () => clearInterval(id);
  }, [counting]);
  useEffect(() => {
    if (countdown === 0) playNext(true);
  }, [countdown]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Watch Together (SyncPlay) ----
  useEffect(() => {
    if (!group) return;
    const wt = source.watchTogether();
    const unsub = wt.subscribe((e) => {
      const v = video.current;
      if (e.type === 'group') {
        // the group as the server sees it (members, state); null = this device is no longer in it
        if (e.group === null) {
          setGroup(null);
          if (!e.echo) toast('The watch party ended', 'info');
        } else if (e.group) setGroup(e.group);
        if (e.from && e.change === 'joined') toast(`${e.from} joined the watch party`, 'info');
        if (e.from && e.change === 'left') toast(`${e.from} left the watch party`, 'info');
        return;
      }
      if (!v) return;
      remoteEcho.current = Date.now();
      if (e.type === 'pause') pauseNow();
      else if (e.type === 'unpause') playNow();
      else if (e.type === 'seek' && e.positionSec !== undefined) {
        v.currentTime = e.positionSec;
        needReady.current = true;
      }
      // our own command coming back is applied quietly; anyone else's is announced
      if (!e.echo) toast(`${e.from ?? 'The watch party'} ${e.type === 'pause' ? 'paused' : e.type === 'unpause' ? 'resumed' : 'skipped'}`);
    });
    return unsub;
  }, [group?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // SyncPlay readiness: after a seek (ours or the group's), a join or a stall the group waits until this player
  // says Ready; a stall reports Buffering so the others wait for it
  const needReady = useRef(true);
  useEffect(() => {
    const v = video.current;
    if (!group || !v) return;
    const wt = source.watchTogether();
    if (!wt.ready || !wt.buffering) return;
    const ready = () => {
      if (!needReady.current || v.readyState < 3) return;
      needReady.current = false;
      void wt.ready!(v.currentTime, !v.paused).catch(() => undefined);
    };
    const waiting = () => {
      needReady.current = true;
      void wt.buffering!(v.currentTime, !v.paused).catch(() => undefined);
    };
    const seeking = () => void (needReady.current = true);
    v.addEventListener('waiting', waiting);
    v.addEventListener('seeking', seeking);
    v.addEventListener('canplay', ready);
    v.addEventListener('playing', ready);
    v.addEventListener('seeked', ready);
    ready();
    return () => {
      v.removeEventListener('waiting', waiting);
      v.removeEventListener('seeking', seeking);
      v.removeEventListener('canplay', ready);
      v.removeEventListener('playing', ready);
      v.removeEventListener('seeked', ready);
    };
  }, [group?.id, session]); // eslint-disable-line react-hooks/exhaustive-deps
  const groupSend = (kind: 'pause' | 'unpause' | 'seek', pos?: number) => {
    // a party across homes hears every press too (party/engine.ts), except the play / pause the party itself just applied, and what
    // is no press at all: a film that starts once it has loaded, or a player only coming back to what the party is doing
    const pe = partyHub.playing;
    const echo = partyApplied.current;
    const first = kind === 'unpause' && !partyStarted.current;
    if (kind === 'unpause') partyStarted.current = true;
    if (echo && echo.kind === kind && Date.now() - echo.at < 2000) partyApplied.current = null;
    else if (first && pe?.following) pe.catchUp();
    else if (pe && kind === 'seek') pe.localSeek();
    else if (pe?.isNews(kind === 'unpause')) kind === 'pause' ? pe.localPause() : pe.localPlay();
    if (!group || Date.now() - remoteEcho.current < 400) return;
    const wt = source.watchTogether();
    void (kind === 'pause' ? wt.pause() : kind === 'unpause' ? wt.unpause() : wt.seek(pos ?? 0)).catch((e: Error) => toast(`The watch party didn’t get that — ${e.message || 'try again'}`, 'err'));
  };
  const leaveGroup = async () => {
    try {
      await source.watchTogether().leave();
    } catch (e) {
      // still in the group on the server: keep showing it, say so
      toast(`Couldn’t leave the watch party — ${(e as Error).message || 'try again'}`, 'err');
      return;
    }
    setGroup(null);
    setPanel(null);
    toast('You left the watch party', 'info');
  };

  /** returns true when it moved on (or asked "Still watching?"); false when nothing was started (the caller leaves the player) */
  const playNext = (auto: boolean): boolean => {
    if (!session.next) return false;
    const blocked = !!nextNotOut && !nextReady;
    // the next episode has not aired: never leave this one for the Prepare screen. Autoplay just ends the countdown, a press says why
    if (blocked) {
      setCountdown(null);
      if (!auto) toast(nextNotOut, 'info');
      return false;
    }
    const act = endOfPlay({ hasNext: true, nextBlocked: false, auto, autoplayNext: settings.autoplayNext, streak: autoplayStreak, stillAfter: settings.stillWatchingAfter, sleepEpisode: false });
    if (act === 'leave') return false;
    if (act === 'still-watching') {
      autoplayStreak++;
      pauseNow();
      dismissedNext.current = true; // the card must not come back up under the question and take the ring
      setCountdown(null);
      setStillWatching(true);
      return true;
    }
    if (auto) autoplayStreak++;
    else autoplayStreak = 0;
    report('stop');
    nav(`/play/${encodeURIComponent(session.next.titleId)}?episode=${encodeURIComponent(session.next.episodeId)}&flow=1`, { replace: true });
    return true;
  };

  const playPrev = () => {
    if (!session.prev) return;
    autoplayStreak = 0;
    report('stop');
    nav(`/play/${encodeURIComponent(session.prev.titleId)}?episode=${encodeURIComponent(session.prev.episodeId)}&restart=1`, { replace: true });
  };

  // where this play began (a started title offers Start over)
  const startedAt = useRef(session.startSec);
  const seekTo = (s: number) => {
    const v = video.current;
    if (!v) return;
    reachedStart.current = true; // a seek by the person: the spot it lands on is theirs, report it as it is
    if (session.live) {
      // a live channel can be rewound within what the relay still holds
      const cur = liveNow().win ?? win;
      if (!cur) return;
      v.currentTime = Math.max(cur.a, Math.min(cur.b, s));
      setT(v.currentTime);
      playNow(); // jumping somewhere plays from there, like any media player
      return;
    }
    // the length can still be 0 before the first metadata (some sessions carry none): clamp only to a known end, else every seek landed on 0
    const end = dur || (Number.isFinite(v.duration) ? v.duration : 0) || session.durationSec || 0;
    v.currentTime = Math.max(0, end > 0 ? Math.min(end - 0.5, s) : s);
    setT(v.currentTime);
    groupSend('seek', v.currentTime);
    // a seek (bar, drag, ±10 s, a chapter, the keyboard) resumes playing from the new spot instead of leaving it paused
    playNow();
  };

  // ---- your own ads (settings.ads) ----
  // A film or episode: one ad before it starts (settings.adsPre) and one at planned seams every N minutes (settings.adsEvery).
  // A live channel: ONLY the channel's own breaks, read from the tags the channel (or the relay) puts in its playlist. The cover starts
  // when the playhead reaches the break and ends when it leaves it; in between your ads play back to back. No ad on tune-in, none by the
  // clock: a channel that marks no breaks (CNN's restreams carry nothing) gets no ads, because nothing would line up with its real breaks.
  type Brk = { kind: 'pre' | 'mid' | 'live'; id: number; /** a live break's announced length when it began (s) */ announcedSec?: number };
  const [adBreak, setAdBreak] = useState<Brk | null>(null);
  const [adStop, setAdStop] = useState(false);
  const [adUntil, setAdUntil] = useState<number | undefined>(undefined); // a live break's announced end (epoch ms), when the channel says how long it runs
  const breakSeq = useRef(0);
  const mounted = useRef(true);
  useEffect(() => () => void (mounted.current = false), []);
  const adHold = useRef(false); // a break that stops the picture (VOD / pre-roll): the main video stays paused until it ends
  const adList = useRef<AdInfo[] | null>(null);
  const adMuted = useRef<boolean | null>(null);
  // where a channel's own ad window is and which of its marks stay on top (found from the picture; remembered per channel)
  const sampler = useRef<AdSampler | null>(null);
  const [adGeo, setAdGeo] = useState<AdGeo | null>(null);
  // (none in a watch party: one home's ad would stop the film for everyone)
  const adsOn = !!settings.ads && !session.preview && !(partyOk && (hostParty || (party.status !== 'off' && !party.remote)));
  // fetch the ad list ahead of the first break, so a break (a live CUE-OUT above all) never waits on a cold /api/ads
  useEffect(() => { if (adsOn && !adList.current) void source.getAds().then((l) => { if (!adList.current) adList.current = playableAds(l); }).catch(() => undefined); }, [adsOn]); // eslint-disable-line react-hooks/exhaustive-deps
  // a live channel's own break is covered while the channel runs on underneath (its clock says when the break is over). A TV that plays one
  // video at a time can't do both: there the channel's own break shows
  const coverLive = adsOn && !!settings.adsOverLive && !!session.live && !useAvPlay && !caps.tvEngine;
  setAdsNeedHlsJs(coverLive);
  const starting = useRef(false);
  /** `wanted`: still true when the (possibly slow, cold) ad list arrives; a channel break that ended meanwhile must not start late */
  const startBreak = async (kind: Brk['kind'], wanted?: () => boolean, span?: AdSpan) => {
    if (adBreakRef.current || starting.current) return;
    starting.current = true;
    try {
      if (!adList.current) adList.current = playableAds(await source.getAds().catch(() => [] as AdInfo[]));
      if (!adList.current.length || !mounted.current || adBreakRef.current) return;
      if (wanted && !wanted()) return;
      const v = video.current;
      // a channel's break with less time left than any of your ads: no cover at all (it would only show a hold card); the channel's own
      // break plays as it is, and this break is not tried again
      const left0 = span?.announcedEnd !== undefined && v ? span.announcedEnd - v.currentTime : undefined;
      if (kind === 'live' && left0 !== undefined && !pickFit(adList.current, left0)) { cueIgnore.current = span!.start; return; }
      adBreakRef.current = true;
      liveSpan.current = kind === 'live' ? span : undefined;
      setAdStop(false);
      adMuted.current = v ? v.muted : null;
      if (kind === 'live') {
        // the channel's own ad break: its picture keeps running under your ad, silent, and is back exactly where the break ends
        if (v) v.muted = true;
        adHold.current = false;
      } else {
        adHold.current = true;
        markIntent();
        v?.pause();
      }
      const left = span?.announcedEnd !== undefined && v ? Math.max(0, span.announcedEnd - v.currentTime) : undefined;
      setAdBreak({ kind, id: ++breakSeq.current, ...(left !== undefined ? { announcedSec: left } : {}) });
      if (kind === 'live' && sampler.current) {
        // the channel's own ad window: start where it was last time (only a window two measurements agreed on is remembered), then look at the
        // picture again every few seconds for the length of the break and settle into it (ads change, the window does not)
        const key = session.itemId;
        const sm = sampler.current;
        const mine = breakSeq.current;
        setAdGeo(loadGeo(key));
        sm.begin();
        void (async () => {
          for (let k = 0; k < 40 && adBreakRef.current && mounted.current && breakSeq.current === mine; k++) {
            const g = await sm.measure();
            if (!adBreakRef.current || !mounted.current || breakSeq.current !== mine) return;
            if (g === null) return; // unreadable picture: the ad stays full-picture
            if (g) { setAdGeo(g); saveGeo(key, g); }
            await new Promise((r) => setTimeout(r, g ? 6000 : 1500));
          }
        })();
      }
    } finally {
      starting.current = false;
    }
  };
  /** the break is over (its last ad ended / was skipped / the channel's break ended): the channel is handed back NOW; the overlay fades out after */
  const endBreak = () => {
    adBreakRef.current = false;
    sampler.current?.startRing();
    adHold.current = false;
    // a break that gave up (its ads would not play) while the channel's own break goes on must not start again at once
    if (liveSpan.current) cueIgnore.current = liveSpan.current.start;
    liveSpan.current = undefined;
    void resumeMain();
  };
  const dropBreak = (id: number) => {
    setAdBreak((b) => (b && b.id === id ? null : b));
    if (!adBreakRef.current) setAdGeo(null);
    setAdUntil(undefined);
  };
  /** after an ad: the picture goes on by itself. Browsers that refuse an unmuted play() without a fresh tap (iOS) get a muted one,
   *  unmuted once it runs; a few retries cover a browser that paused the element while the ad played; if it still won't, the controls appear. */
  const resumeMain = async () => {
    const v = video.current;
    if (!v) return;
    if (holdRef.current) return; // the "Resume?" prompt (or a pre-buffer) still holds the picture: it starts once that is answered
    const was = adMuted.current;
    adMuted.current = null;
    wantPlay.current = true; // the picture comes back after a break
    for (let i = 0; i < 5 && mounted.current && !adBreakRef.current; i++) {
      if (!v.paused) break;
      markIntent();
      try { await v.play(); } catch (err) {
        if ((err as { name?: string })?.name === 'NotAllowedError' && !v.muted) {
          v.muted = true;
          soundOnNextTouch(v);
          try { await v.play(); } catch { /* retry */ }
        }
      }
      if (!v.paused) break;
      await new Promise((r) => setTimeout(r, 400));
    }
    if (!mounted.current || adBreakRef.current) return;
    if (was !== null && was !== v.muted && !policyMuted.current) { try { v.muted = was; } catch { /* stays as it is */ } }
    if (v.paused) { setControls(true); toast('Tap play to continue', 'ok'); }
  };
  useEffect(() => {
    if (!coverLive) return;
    const sm = (sampler.current = new AdSampler(() => video.current));
    sm.startRing();
    return () => { sm.stopRing(); sampler.current = null; };
  }, [coverLive, session.itemId]); // eslint-disable-line react-hooks/exhaustive-deps
  // pre-roll: ONE ad before a film or episode, once per title (a recovery's fresh session keeps the same item and does not repeat it).
  // Never on a live channel: tuning in is not an ad break.
  // (not while the "Resume?" prompt is up: the ad would play over the question; it runs once it is answered)
  useEffect(() => {
    if (holdPaused || !adsOn || session.live || (settings.adsPre ?? 0) < 1 || !adMem.claimPreRoll(session.itemId)) return;
    adHold.current = true; // closed before the picture can start
    void startBreak('pre').then(() => {
      if (adBreakRef.current) return;
      adHold.current = false; // no ads in the folder (or it failed): carry on as if nothing happened
      const v = video.current;
      if (v?.paused && !holdRef.current) void v.play().catch(() => undefined);
    });
  }, [session.itemId, adsOn, holdPaused]); // eslint-disable-line react-hooks/exhaustive-deps
  // breaks every N minutes of a show or film, at planned seams (chapters, commercial markers), never in an intro or the credits
  // (shared/ad-breaks.ts). Seeking past a point counts it as taken, so nothing replays after a skip.
  const takenBreaks = { current: adMem.takenFor(session.itemId) };
  /** minutes between breaks: the setting, or ("Automatic") by running time */
  const everyMinutes = (settings.adsEvery ?? 0) < 0 ? suggestEveryMin(dur || session.durationSec) : (settings.adsEvery ?? 0);
  const breakPlan = useMemo(
    () => (adsOn && everyMinutes > 0 && !session.live ? planBreaks({ durationSec: dur || session.durationSec, everyMin: everyMinutes, chapters: session.chapters, segments: session.segments }) : []),
    [adsOn, everyMinutes, session.live, dur, session.durationSec, session.chapters, session.segments],
  );
  useEffect(() => {
    if (!adsOn || everyMinutes <= 0 || session.live) return;
    // the playhead of the previous poll: a point is due when the picture PLAYED THROUGH it (even if this poll ran late), and counts as
    // taken when the playhead jumped over it (seek, resume, new session) — shared/ad-breaks.ts breakTick
    let prevT = video.current?.currentTime ?? 0;
    let prevWall = performance.now();
    const id = setInterval(() => {
      const wall = performance.now();
      const el = video.current;
      const nowT = el?.currentTime ?? 0;
      const wallSec = (wall - prevWall) / 1000;
      const before = prevT;
      prevT = nowT;
      prevWall = wall;
      if (!playingRef.current || adBreakRef.current) return;
      const { due, passed } = breakTick(breakPlan, takenBreaks.current, before, nowT, wallSec, el?.playbackRate ?? 1);
      for (const p of passed) takenBreaks.current.add(p);
      if (due !== undefined) { takenBreaks.current.add(due); void startBreak('mid'); }
    }, 250); // a poll is at most a quarter second after the seam (was 500 ms)
    return () => clearInterval(id);
  }, [adsOn, everyMinutes, breakPlan, session.live]); // eslint-disable-line react-hooks/exhaustive-deps
  // the channel's own ad break (CUE-OUT … CUE-IN, SCTE-35 date ranges, the relay's tagged stitched ads): hls.js hands over the playlist's
  // segments with their tags (LEVEL_UPDATED); shared/ad-spans.ts turns them into spans on the player's own clock, and a 50 ms poll of the
  // playhead starts the cover when it enters a span and stops it when it leaves it (inside a segment too, when the splice is: OFFSET / END).
  const cueFrags = useRef<{ start: number; duration: number; tagList?: string[][] }[] | null>(null);
  const liveSpan = useRef<AdSpan | undefined>(undefined);
  const cueIgnore = useRef<number | undefined>(undefined);
  const spansNow = (): AdSpan[] => {
    const fr = cueFrags.current;
    if (!fr?.length) return [];
    const segs = fr.map((f) => ({ start: f.start, dur: f.duration, tags: f.tagList ?? [] }));
    // a bare CUE-OUT whose tag slid out of the window carries on to its bound
    const open = liveSpan.current;
    return adSpans(segs, open && !open.frag ? { hardEnd: open.hardEnd, start: open.start, ...(open.announcedEnd !== undefined ? { announcedEnd: open.announcedEnd } : {}) } : null);
  };
  useEffect(() => {
    if (!coverLive) return;
    const id = setInterval(() => {
      const el = video.current;
      if (!el || !cueFrags.current) return;
      const span = spanAt(spansNow(), el.currentTime);
      if (!adBreakRef.current) {
        if (!span || (cueIgnore.current !== undefined && Math.abs(span.start - cueIgnore.current) < 1.5)) return;
        const mine = span.start;
        void startBreak('live', () => { const s = spanAt(spansNow(), video.current?.currentTime ?? 0); return !!s && Math.abs(s.start - mine) < 1.5; }, span);
        return;
      }
      if (!liveSpan.current) return; // a pre / mid break of a film: not ours
      if (!span) { liveSpan.current = undefined; setAdStop(true); return; }
      liveSpan.current = span;
      setAdUntil(span.announcedEnd !== undefined ? Date.now() + Math.max(0, span.announcedEnd - el.currentTime) * 1000 / Math.max(0.25, el.playbackRate || 1) : undefined);
    }, 50);
    return () => clearInterval(id);
  }, [coverLive]); // eslint-disable-line react-hooks/exhaustive-deps

  // the OS sees a media player: lock-screen controls, "now playing", and the screen stays awake while it plays (the iPad dimmed otherwise)
  useMediaSession(
    { title: session.title, subtitle: session.subtitle, artwork: title?.backdrop?.kind === 'url' ? title.backdrop.url : undefined, live: !!session.live },
    playing,
    {
      play: () => { if (adBreakRef.current) return; playNow(); },
      pause: () => { if (adBreakRef.current) return; pauseNow(); },
      seekBy: (d) => { if (!adBreakRef.current) keyApi.current.skipBy(d); },
      next: session.next ? () => playNext(false) : undefined,
      pip: () => void floatOut(),
    },
  );

  // Samsung voice remote ("pause", "skip forward 30 seconds", "next episode", "subtitles on") — native/voice.ts
  const voiceRef = useRef({ seekTo, playNext, setSub, subs: session.subtitleTracks, lang: prefs.subtitleLang });
  voiceRef.current = { seekTo, playNext, setSub, subs: session.subtitleTracks, lang: prefs.subtitleLang };
  useEffect(() => {
    if (!initTizenVoice()) return;
    setVoicePlayer({
      play: () => playNow(),
      pause: () => pauseNow(),
      seekBy: (d) => voiceRef.current.seekTo((video.current?.currentTime ?? 0) + d),
      seekTo: (t) => voiceRef.current.seekTo(t),
      next: () => voiceRef.current.playNext(false),
      subtitles: (on) => voiceRef.current.setSub(on ? voiceRef.current.subs.find((x) => lang3(x.language) === lang3(voiceRef.current.lang || 'en'))?.index ?? voiceRef.current.subs[0]?.index ?? -1 : -1),
    });
    return () => setVoicePlayer(null);
  }, []);

  // "What did they say?": back 10 s with subtitles on for 15 s, then back to how it was
  const wdtsTimer = useRef<ReturnType<typeof setTimeout>>();
  const whatDidTheySay = () => {
    seekTo((video.current?.currentTime ?? 0) - 10);
    const pick = session.subtitleTracks.find((s) => lang3(s.language) === lang3(prefs.subtitleLang === 'off' ? 'en' : prefs.subtitleLang) && s.url) ?? session.subtitleTracks.find((s) => s.url);
    if (!pick) return toast('No subtitles for this title');
    const prev = wdts ? (w.__evsiuWdtsPrev as number) : sub;
    w.__evsiuWdtsPrev = prev;
    setSub(pick.index);
    setWdts(true);
    clearTimeout(wdtsTimer.current);
    wdtsTimer.current = setTimeout(() => {
      setSub(prev);
      setWdts(false);
    }, 15_000);
  };
  useEffect(() => () => clearTimeout(wdtsTimer.current), []);

  /** the lists: your language on top, then English (shared/track-order.ts), never the language last picked */
  const mine = yourLanguage(settings);
  /** what this copy doesn't carry in your language, said in the lists (shared/subs/language-notes.ts) */
  const notes = languageNotes(session, mine);
  const subRows = inYourOrder(session.subtitleTracks.filter((t) => !t.dup), mine, true);
  /** audio choices: the session's own list, else whatever tracks the stream itself carries (a live channel with several languages) */
  const audioRows: { index: number; label: string }[] =
    session.audioTracks.length > 0
      ? inYourOrder(session.audioTracks, mine)
      : inYourOrder((hls.current?.audioTracks ?? []).map((t, i) => ({ index: i, label: t.name || t.lang || `Track ${i + 1}`, language: t.lang })), mine);
  /** an in-player pick is remembered for this show (every episode follows it), like the choice on its page */
  const rememberLang = (patch: { audioLang?: string; subtitleLang?: string }) => setSettings(withTitlePref(settingsRef.current, session.titleId, patch));
  /** a pick in the audio / subtitles panel closes it a moment later (another pick in between keeps it open) */
  const closeTimer = useRef<ReturnType<typeof setTimeout>>();
  const closeSoon = () => {
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setPanel((p) => (p === 'tracks' ? null : p)), 1400);
  };
  useEffect(() => () => clearTimeout(closeTimer.current), []);
  /** subtitles turned on by hand: asked once on this device whether they should always be on (Settings, and Subtitle options here, have the same choice) */
  const offerAlways = (lang: string) => {
    if (session.live || subtitleMode(settingsRef.current) === 'always') return;
    try {
      if (localStorage.getItem('evsiu.subs-offer')) return;
      localStorage.setItem('evsiu.subs-offer', '1');
    } catch {
      return;
    }
    toast('Subtitles are on for this title', 'ok', {
      label: 'Always on?',
      ms: 10_000,
      run: () => {
        const s = settingsRef.current;
        setSettings({ ...s, subtitleMode: 'always', defaultSubtitleLang: lang === yourLanguage(s) ? 'off' : lang });
      },
    });
  };
  /** the picked subtitles are a translation the server couldn't make: said, and asked for again, never shown in the language they came from */
  const madeSub = session.subtitleTracks.find((t) => t.index === sub && t.translated);
  const cantTranslate = subsWaiting === 'untranslated' && madeSub ? `Couldn’t translate the subtitles to ${madeSub.label.replace(/ · Translated$/, '')}. Trying again` : null;
  useEffect(() => {
    if (!cantTranslate || saidUntranslated.current === sub) return;
    saidUntranslated.current = sub;
    toast(cantTranslate, 'err');
  }, [cantTranslate, sub]); // eslint-disable-line react-hooks/exhaustive-deps
  /** the picked subtitles are not in this copy: the server is looking for them on the subtitle sites, or nobody has them */
  const askedSub = session.subtitleTracks.find((t) => t.index === sub && t.online);
  const foundSub = askedSub ? (subsWaiting === 'none' ? `No ${langName(lang2(askedSub.language))} subtitles were found for this title` : `Looking for ${langName(lang2(askedSub.language))} subtitles`) : null;
  const pickSub = (index: number) => {
    closeSoon();
    if (index !== -1) lastSub.current = index;
    else if (sub !== -1) lastSub.current = sub;
    setSub(index);
    const t = session.subtitleTracks.find((x) => x.index === index);
    if (sub === -1 && t) offerAlways(lang2(t.language));
    rememberLang({ subtitleLang: index === -1 || !t ? 'off' : lang2(t.language) });
    clearTimeout(wdtsTimer.current); // "What did they say?" must not put its earlier track back over this pick
    setWdts(false);
    // the ones painted into the picture only go away with a new stream
    if (sitting.burnFor(session.itemId) !== null) void swapSession({ audioIndex: audio, burn: null }, (e) => toast(`Couldn’t turn off those subtitles — ${e.message || 'try again'}`, 'err'));
  };
  const subtitleColumn = (first: boolean) => (
    <SubtitleColumn note={notes.subtitles} rows={subRows} sub={sub} live={!!session.live} first={first} settings={settings} setSettings={setSettings} onPick={(t) => (t?.format === 'burn-in' ? setBurnAsk(t.index) : pickSub(t ? t.index : -1))} />
  );
  /** Make-before-break: the last picture stays on screen (a still of the current frame) until the new stream is playing, so
   *  an audio or quality switch never flashes black. Tainted/blank frames just skip the still. */
  const [freeze, setFreeze] = useState<Still | null>(initialStill ?? null);
  /** the still is fading out over the moving picture (kept mounted for the fade, so the dim lifts instead of jumping) */
  const [freezeOut, setFreezeOut] = useState(false);
  const grabFrame = (): Still | null => {
    const still = stillOf(video.current);
    if (still) {
      setFreezeOut(false);
      setFreeze(still);
    }
    return still;
  };
  useEffect(() => {
    if (!freeze) return;
    const v = video.current;
    let gone: ReturnType<typeof setTimeout> | undefined;
    const done = () => {
      setFreezeOut(true);
      gone = setTimeout(() => (setFreeze(null), setFreezeOut(false)), 320);
    };
    // only a picture that really moves ends the still; a slow transcode keeps it (the loader says it is working) rather than going black
    const t = setTimeout(done, 45_000);
    const onPlaying = () => {
      const t0 = v?.currentTime ?? 0;
      const check = () => (!v || v.currentTime > t0 + 0.04 || v.readyState >= 3 ? done() : void requestAnimationFrame(check));
      requestAnimationFrame(check);
    };
    v?.addEventListener('playing', onPlaying, { once: true });
    // paused at the switch point: the new stream's first frame at that point is the picture (nothing will move to end the still)
    const onPausedFrame = () => {
      if (v && v.paused && !wantPlay.current && v.readyState >= 2) done();
    };
    v?.addEventListener('seeked', onPausedFrame);
    v?.addEventListener('loadeddata', onPausedFrame);
    return () => {
      clearTimeout(t);
      clearTimeout(gone);
      v?.removeEventListener('playing', onPlaying);
      v?.removeEventListener('seeked', onPausedFrame);
      v?.removeEventListener('loadeddata', onPausedFrame);
    };
  }, [freeze, session]); // eslint-disable-line react-hooks/exhaustive-deps
  const loaderPalette = usePlayerLoaderPalette(title, freeze?.behind ?? null);
  const swapSeq = useRef(0);
  const switchFrom = useRef<number | null>(null);
  /**
   * A switch that needs a new stream (audio, quality, burned-in subtitles): a new session at this spot, with the picture kept on screen.
   * One path for all three: with several picks in a row only the last one's session is used (an earlier one answering late must not
   * win), a paused film stays paused, and what the other pickers chose (the audio track, burned-in subtitles) carries over.
   */
  const swapSession = async (o: { audioIndex?: number; burn?: number | null }, failed: (e: Error) => void): Promise<boolean> => {
    const seq = ++swapSeq.current;
    // the playhead the switch started from: a later pick keeps it (the picture is frozen there meanwhile)
    const pos = switchFrom.current ?? video.current?.currentTime ?? 0;
    switchFrom.current = pos;
    const still = freeze ?? grabFrame();
    const burn = o.burn !== undefined ? o.burn : sitting.burnFor(session.itemId);
    try {
      const s = await source.startPlayback(session.titleId, {
        episodeId: session.itemId !== session.titleId ? session.itemId : undefined,
        startSec: pos,
        audioIndex: o.audioIndex,
        ...(burn !== null ? { subtitleIndex: burn, burnInSubtitles: true } : {}),
      });
      if (seq !== swapSeq.current || !mounted.current) return false;
      switchFrom.current = null;
      sitting.setBurn(session.itemId, burn);
      onSession({ ...s, startSec: pos }, still, !wantPlay.current);
      return true;
    } catch (e) {
      if (seq !== swapSeq.current || !mounted.current) return false;
      switchFrom.current = null;
      setFreeze(null); // the current stream keeps playing as it was
      failed(e as Error);
      return false;
    }
  };
  /** an in-place switch: subtitles follow the language now heard, as a new session would start them (original-language rule) */
  const followSubs = (language: string | undefined) => {
    const eff = effectivePrefs(settingsRef.current, session.titleId);
    if (!eff.autoSubs || !language) return;
    setSub(startSubtitleTrack(session.subtitleTracks, subtitleLangFor(eff, settingsRef.current, language, session.originalLanguage), language));
  };
  // the audio menu opened: the server starts the other languages at the playhead, so a pick plays at once (shared/audio-warm.ts)
  useEffect(() => {
    if ((panel !== 'audio' && panel !== 'tracks') || session.protocol !== 'hls' || session.live) return;
    const urls = audioWarmUrls(new URL(session.url, location.href).href, session.audioTracks.filter((a) => !a.dup).map((a) => a.index), audio, video.current?.currentTime ?? 0);
    for (const u of urls) void fetch(u, { credentials: 'same-origin' }).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panel]);

  const switchAudio = async (index: number) => {
    closeSoon();
    // the track that is already playing: nothing to reload
    if (index === audio) return;
    const was = audio;
    setAudio(index);
    const picked = session.audioTracks.find((a) => a.index === index);
    if (picked?.language && lang3(picked.language) !== 'und') rememberLang({ audioLang: lang2(picked.language) });
    // Samsung AVPlay: the file's own audio tracks switch in place (no new stream, no re-buffer); a stream that cannot falls through to the restart below
    if (useAvPlay && (video.current as unknown) instanceof AvPlayElement && (video.current as unknown as AvPlayElement).selectAudio({ lang: picked?.language, ordinal: picked ? session.audioTracks.indexOf(picked) : undefined })) {
      followSubs(picked?.language);
      return;
    }
    // Direct play in an engine that lists the file's audio tracks (WebKit): enable the other one in place, no new stream (player/nativeAudio.ts)
    if (session.protocol === 'direct' && !hls.current) {
      const native = (video.current as unknown as { audioTracks?: ArrayLike<NativeAudioTrack> } | null)?.audioTracks;
      const at = nativeAudioOrdinal(native, session.audioTracks, index);
      if (native && at >= 0 && enableNativeAudio(native, at)) {
        // a progressive file reads ahead: restart both at the playhead so the new language starts here, in step with the picture
        const v = video.current;
        if (v && !v.seeking) v.currentTime = v.currentTime;
        followSubs(picked?.language);
        return;
      }
    }
    // Native HLS (Safari on iPad / iPhone / Mac): every language is a rendition of the one master playlist, so the element's own
    // audioTracks switch in place, like hls.js's nextAudioTrack (no new stream, no reload)
    if (session.protocol === 'hls' && !hls.current) {
      const native = (video.current as unknown as { audioTracks?: ArrayLike<NativeAudioTrack> } | null)?.audioTracks;
      const at = nativeHlsAudioOrdinal(native, session.audioTracks, index);
      if (native && at >= 0 && enableNativeAudio(native, at)) {
        followSubs(picked?.language);
        return;
      }
    }
    const h = hls.current;
    if (h && h.audioTracks.length > 1) {
      // nextAudioTrack = the smooth switch: the new language is fetched at the playback position and the old audio is only
      // dropped once the new one is buffered, so neither sound nor picture stops (audioTrack = would flush the audio first).
      // The rendition is found by name / language, never by a guessed position (a wrong guess played the wrong language)
      const at = session.audioTracks.length ? hlsJsAudioOrdinal(h.audioTracks, session.audioTracks, index) : index;
      if (at >= 0 && at < h.audioTracks.length) {
        h.nextAudioTrack = at;
        followSubs(picked?.language);
        return;
      }
    }
    // Jellyfin: different audio stream = new PlaybackInfo/stream URL at the current position
    if (source.mode === 'live')
      await swapSession({ audioIndex: index }, (e) => {
        setAudio(was); // the picker shows the track that is still playing
        toast(`Couldn’t switch the audio track — ${e.message || 'try again'}`, 'err');
      });
  };

  /** Streaming quality from the player: saved for this title (its page shows the same choice), then it restarts at the current position */
  const switchQuality = async (q: Settings['quality']) => {
    setPanel(null);
    if (q === prefs.quality) return;
    const before = settingsRef.current;
    setSettings(withTitlePref(before, session.titleId, { quality: q }));
    const ok = await swapSession({ audioIndex: audio }, (e) => {
      setSettings(before);
      toast(`Couldn’t change the quality — ${e.message || 'try again'}`, 'err');
    });
    if (ok) toast(`Quality: ${qualityLabel(q)}`);
  };

  const openPanel = (p: Panel, force = false) => {
    if (!force) panelFromStrip = false;
    setPanel(force ? p : panel === p ? null : p);
    if (p === 'send' && !devices)
      void source
        .remoteDevices()
        .then(setDevices)
        .catch((e: Error) => {
          setDevices([]);
          toast(`Couldn’t look for other players — ${e.message || 'try again'}`, 'err');
        });
    if (p === 'together' && !groups)
      void source
        .watchTogether()
        .list()
        .then(setGroups)
        .catch((e: Error) => {
          setGroups([]);
          toast(`Couldn’t list watch parties — ${e.message || 'try again'}`, 'err');
        });
  };

  // Picture in Picture: the standard API (Chrome, Edge, Firefox, Safari on Mac and iPad) or Safari's own presentation mode (iPhone)
  type WkVideo = HTMLVideoElement & { webkitSupportsPresentationMode?: (m: string) => boolean; webkitSetPresentationMode?: (m: string) => void; webkitPresentationMode?: string };
  const pipOk = canFloat();
  const togglePip = async () => {
    try {
      const v = video.current as WkVideo | null;
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else if (v && typeof v.requestPictureInPicture === 'function' && (document as Document & { pictureInPictureEnabled?: boolean }).pictureInPictureEnabled) await v.requestPictureInPicture();
      else if (v?.webkitSetPresentationMode) v.webkitSetPresentationMode(v.webkitPresentationMode === 'picture-in-picture' ? 'inline' : 'picture-in-picture');
    } catch {
      toast('Picture in Picture isn’t available right now');
    }
  };
  /** float the picture out of the page (OS Picture-in-Picture) — used when you leave the tab or the app while it plays */
  const floatOut = async () => {
    try {
      const v = video.current as WkVideo | null;
      if (!v || v.paused || document.pictureInPictureElement || adBreakRef.current) return;
      if (typeof v.requestPictureInPicture === 'function' && (document as Document & { pictureInPictureEnabled?: boolean }).pictureInPictureEnabled) await v.requestPictureInPicture();
      else if (v.webkitSetPresentationMode && v.webkitPresentationMode !== 'picture-in-picture') v.webkitSetPresentationMode('picture-in-picture');
    } catch { /* needs a user gesture on some browsers: the media-session action and Safari's autoPictureInPicture cover those */ }
  };
  useEffect(() => {
    const v = video.current as (HTMLVideoElement & { autoPictureInPicture?: boolean }) | null;
    if (v) v.autoPictureInPicture = true;   // Safari (iPhone, iPad, Mac): minimising the app keeps the picture floating
    const onHide = () => { if (document.visibilityState === 'hidden') void floatOut(); };
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, [!!video.current]); // eslint-disable-line react-hooks/exhaustive-deps
  const vEl = video.current as (HTMLVideoElement & { webkitShowPlaybackTargetPicker?: () => void; remote?: { prompt(): Promise<void> } }) | null;
  const airplayOk = 'WebKitPlaybackTargetAvailabilityEvent' in window || (typeof HTMLVideoElement !== 'undefined' && 'remote' in HTMLVideoElement.prototype);
  const castTo = async () => {
    try {
      if (vEl?.webkitShowPlaybackTargetPicker) vEl.webkitShowPlaybackTargetPicker();
      else await vEl?.remote?.prompt();
    } catch {
      toast('No AirPlay or cast devices found');
    }
  };

  // Google Cast (Chrome on a phone / laptop over HTTPS): the receiver plays a session started for its capabilities
  const castOk = !useAvPlay && source.mode === 'live' && !session.live && castAvailable();
  const [casting, setCasting] = useState(false);
  const castToChromecast = async () => {
    if (casting) return;
    setCasting(true);
    const pos = video.current?.currentTime ?? 0;
    try {
      const name = await castSession(source, session, pos, title?.backdrop?.kind === 'url' ? title.backdrop.url : undefined);
      pauseNow();
      toast(`Casting to ${name} from ${formatClock(pos)}`);
    } catch (e) {
      const m = (e as Error).message ?? '';
      // closing the device picker is not an error
      if (!/cancel/i.test(m)) toast(`Couldn’t cast: ${m}`);
    } finally {
      setCasting(false);
    }
  };
  const switchEngine = (avplay: boolean) => {
    setPreferAvPlay(avplay);
    setPanel(null);
    onFault(video.current?.currentTime ?? lastPos.current, avplay ? 'switching to Samsung AVPlay' : 'switching to the web player');
  };

  const handoff = async (d: RemoteDevice) => {
    const pos = video.current?.currentTime ?? 0;
    try {
      await source.handoff(d.id, session.titleId, { episodeId: session.itemId !== session.titleId ? session.itemId : undefined, startSec: pos });
      pauseNow();
      setPanel(null);
      toast(`Playing on ${d.name} from ${formatClock(pos)}`);
    } catch (e) {
      toast(`Couldn’t reach ${d.name}: ${(e as Error).message}`);
    }
  };

  const shareParty = async (g = group) => {
    const wt = source.watchTogether();
    if (!g || !wt.partyLink) return;
    try {
      const url = await wt.partyLink(g.id, playPath);
      setPartyUrl(url);
      try {
        if (!navigator.clipboard) throw new Error('no clipboard');
        await navigator.clipboard.writeText(url);
        toast('Watch-party link copied');
      } catch {
        toast('The link is shown in the panel', 'info');
      }
    } catch (e) {
      toast(`Couldn’t make a link — ${(e as Error).message || 'try again'}`, 'err');
    }
  };
  const joinGroup = async (g: WatchGroup | null) => {
    const wt = source.watchTogether();
    try {
      const joined = g ? await wt.join(g.id) : await wt.create(`${session.title} watch party`);
      if (!g) await wt.setQueue(session.itemId, video.current?.currentTime ?? 0);
      setGroup(joined);
      toast(g ? `Joined ${joined.name}` : 'Watch party started — others can join from their player');
      return joined;
    } catch (e) {
      toast(`Couldn’t ${g ? 'join the watch party' : 'start a watch party'} — ${(e as Error).message || 'try again'}`, 'err');
    }
  };

  const tp = session.trickplay;
  const scrubPos = scrub ?? t;
  /** something on screen shows or follows the clock: the controls, a paused frame, a panel, the strip, the corner player, the Up Next card (its countdown) */
  const clockShown = controls || !playing || !!panel || strip || mini || scrub !== null || nearEnd;
  useEffect(() => {
    // the controls came back: show where the picture is now, not up to a second ago
    const v = video.current;
    if (clockShown && v && Number.isFinite(v.currentTime) && v.currentTime !== tRef.current) setT(v.currentTime);
  }, [clockShown]); // eslint-disable-line react-hooks/exhaustive-deps
  const tile = tp ? trickplayTile(scrubPos, tp) : null;
  // the bar spans the film, or (live) the window the relay can still rewind into
  const lo = session.live ? win?.a ?? 0 : 0;
  const span = session.live ? (win ? Math.max(1, win.b - win.a) : 0) : dur;
  // the bar rests on a spot this device doesn't hold yet: the server starts reading the film there before the skip lands
  // (shared/seek-aim.ts), whichever way the bar is moved: finger, mouse, remote or quick skips in a row
  const aimAt = scrub === null || session.live ? null : Math.round(scrub / AIM_STEP_SEC);
  const scrubNow = useRef(scrub);
  scrubNow.current = scrub;
  const bufNow = useRef(buf);
  bufNow.current = buf;
  useEffect(() => {
    if (aimAt === null) return;
    const id = setTimeout(() => {
      const sec = scrubNow.current;
      const url = sec !== null && aimNeeded(sec, bufNow.current) ? aimUrl(session.url, sec) : null;
      if (url) void fetch(url, { cache: 'no-store' }).catch(() => undefined);
    }, AIM_REST_MS);
    return () => clearTimeout(id);
  }, [aimAt, session.url]);
  const skips = useRef(new SkipJoiner());
  /** where the quick skips in a row are heading (the seek lands when they stop) */
  const skipTo = useRef<number | null>(null);
  const steps = useRef(new StepLander());
  // remote: the first press lands at once where the film is ready, every quick press after it steps further (10 s, 20, 30, 60 …) and ONE seek
  // lands when the presses stop (sitting.ts StepLander)
  const stepScrub = (dir: 'left' | 'right') => {
    const base = scrub ?? video.current?.currentTime ?? 0;
    const wx = w as unknown as { __scrubN?: number };
    const n = scrub === null ? 0 : (wx.__scrubN ?? 0);
    wx.__scrubN = n + 1;
    const step = n < 2 ? 10 : n < 4 ? 20 : n < 7 ? 30 : 60;
    const target = base + (dir === 'right' ? step : -step);
    const next = Math.max(lo, span > 0 ? Math.min(lo + span - 0.5, target) : target);
    const v = video.current;
    if (v && steps.current.press(v.currentTime, next, bufferedTo(v))) seekTo(next);
    setScrub(next);
    clearTimeout(w.__scrubT as ReturnType<typeof setTimeout>);
    w.__scrubT = setTimeout(() => landScrub(next), STEP_REST_MS);
  };
  /** the bar is let go at `at`: go there, unless the first step already did */
  const landScrub = (at: number) => {
    clearTimeout(w.__scrubT as ReturnType<typeof setTimeout>);
    if (steps.current.rest(at)) seekTo(at);
    setScrub(null);
    (w as unknown as { __scrubN?: number }).__scrubN = 0;
  };
  keyApi.current.stepScrub = stepScrub;
  /** the fast-forward / rewind keys, the corner player's and the lock screen's ±10 s: like every other seek (it plays on from there and the
   *  watch party hears it); quick presses add up and land as one jump (sitting.ts SkipJoiner) */
  const skipAny = (sec: number) => (session.live ? video.current && liveSkip(video.current, sec) : skipBy(sec));
  const skipBy = (sec: number, held = false) => {
    const v = video.current;
    if (!v) return;
    const how = session.live ? 'now' : skips.current.press(Date.now(), held);
    if (how === 'drop') return;
    if (how === 'now' && skipTo.current === null && scrub === null) return seekTo(v.currentTime + sec);
    const end = dur || session.durationSec || 0;
    const next = Math.max(0, end > 0 ? Math.min(end - 0.5, (skipTo.current ?? scrub ?? v.currentTime) + sec) : (skipTo.current ?? v.currentTime) + sec);
    skipTo.current = next;
    steps.current.rest(next); // steps on the bar just before: this jump takes over
    setScrub(next);
    clearTimeout(w.__scrubT as ReturnType<typeof setTimeout>);
    w.__scrubT = setTimeout(() => {
      skipTo.current = null;
      setScrub(null);
      (w as unknown as { __scrubN?: number }).__scrubN = 0;
      seekTo(next);
    }, SKIP_JOIN_MS);
  };
  keyApi.current.skipBy = skipBy;
  keyApi.current.letter = (a) => {
    if (a.do === 'skip') return skipAny(a.sec);
    if (a.do === 'jump') return void (span > 0 && seekTo(a.at * span));
    if (a.do === 'play') return togglePlay();
    if (a.do === 'mute') return changeVolume({ v: vol.muted && vol.v === 0 ? 50 : vol.v, muted: !vol.muted });
    if (a.do === 'full') return toggleFullscreen();
    if (a.do === 'help') return setKeysOpen(true);
    if (sub !== -1) return pickSub(-1);
    // the last one shown, else the first plain choice (your language first: shared/track-order.ts)
    const t = subRows.find((x) => x.index === lastSub.current) ?? mainSubtitles(subRows).main.find((x) => x.format !== 'burn-in');
    if (t) pickSub(t.index);
    else toast('No subtitles to turn on here', 'info');
  };
  keyApi.current.openStrip = () => {
    setStrip(true);
    setTimeout(() => setFocus('STRIP-info'), 30);
  };
  const dwin = session.live ? shownWin ?? win : null;
  const dlo = dwin ? dwin.a : lo;
  const dspan = dwin ? Math.max(1, dwin.b - dwin.a) : span;
  const frac = (x: number) => (dspan ? Math.max(0, Math.min(1, (x - dlo) / dspan)) : 0);
  const pct = frac(scrubPos) * 100;
  const behindLive = session.live && dwin ? Math.max(0, dwin.b - t) : 0;
  const hoverTime = hoverAt === null ? null : dlo + hoverAt * dspan;
  const hoverTile = hoverTime !== null && tp ? trickplayTile(hoverTime, tp) : null;
  const chapterAt = (sec: number) => [...session.chapters].reverse().find((c) => c.startSec <= sec);
  const chapterNow = chapterAt(scrubPos);
  // the scrub preview needs the room above the bar: the Skip / Next cards step aside while it is near them
  const peekAt = span > 0 ? (scrub !== null ? pct / 100 : hoverTime !== null ? hoverAt : null) : null;
  // its picture shrinks with a small player (a phone on its side, a small window), so it never runs off the top
  const tpK = tp ? Math.min(1, ((rootEl.current?.clientWidth || window.innerWidth) * 0.45) / tp.width, ((rootEl.current?.clientHeight || window.innerHeight) * 0.25) / tp.height) : 1;
  const peeking = peekAt !== null && (scrub !== null || peekAt > 0.5);
  // live: Start from beginning inside what is kept (the programme's start, else the start of what is kept); re-read with the clock
  // (the programme is the one the picture shows: by the pieces' clocks, Safari's start date, else the wall clock less how far behind)
  const liveClock = session.live ? liveNow() : null;
  const pictureMs = !liveClock
    ? NaN
    : (timeOfPosition(t, liveClock.pieces) ?? (liveClock.startDateMs != null ? liveClock.startDateMs + t * 1000 : Date.now() - behindLive * 1000));
  const liveProg = session.live && Number.isFinite(pictureMs) ? programmeOnScreen(livePrograms, pictureMs, session.live.now) : {};
  const nowProg = liveProg.now;
  const liveStartOver = session.live && liveClock && nowProg ? startOverTarget(Date.parse(nowProg.start), liveClock.win ?? win, t, liveClock) : null;
  // (the recording found at tuning starts that programme only)
  const liveShownInfo = session.live
    ? { ...session.live, now: nowProg, next: liveProg.next, startOverId: nowProg && nowProg.id === session.live.now?.id ? session.live.startOverId : undefined }
    : undefined;
  const sleepLabel = !sleep ? 'Off' : sleep.kind === 'episode' ? 'End of episode' : `${sleep.minutes} min`;

  /** Playback has begun: from here on the spot is saved and a film that stops is put right. On 'play' or on 'playing', whichever comes: when
   *  the stream is attached right after play(), the browser throws the waiting 'play' event away (Firefox on a busy computer, 23 Dec 2026) */
  const begin = () => {
    if (started.current) return;
    started.current = true;
    w.__evsiuFirstFrame = performance.now();
    report('start');
  };
  media.current = {
    timeupdate: (v) => {
      // the clock re-renders the whole player: 4 a second while something shows it, else once a second and at every mark (clockTick.ts)
      if (session.live || clockRenders(tRef.current, v.currentTime, clockShown, clockMarks(session.segments, dur, creditsAt))) setT(v.currentTime);
      if (v.currentTime > 0 && Number.isFinite(v.currentTime)) knownPos.current = v.currentTime;
      if (session.live && v.seekable.length) {
        const ln = liveNow();
        if (ln.win) {
          const { a, b } = ln.win;
          setWin((p) => (p && Math.abs(p.a - a) < 0.5 && Math.abs(p.b - b) < 0.5 ? p : { a, b }));
          setShownWin(winSmooth.current.update(performance.now() / 1000, { a, b }));
        }
        setLiveTol(liveTolerance(ln.td));
        const pic = timeOfPosition(v.currentTime, ln.pieces) ?? (ln.startDateMs != null ? ln.startDateMs + v.currentTime * 1000 : Date.now());
        askLiveGuide(pic);
      }
      if (reconnectFrom.current !== null && v.currentTime - reconnectFrom.current > 10) reconnected();
      if (v.currentTime > 0 && v.currentTime !== lastPos.current) {
        lastPos.current = v.currentTime;
        progressAt.current = Date.now();
      }
      if (started.current && !v.paused && progressReportDue(lastReport.current, Date.now(), 10)) report('progress');
    },
    durationchange: (v) => {
      if (isFinite(v.duration)) setDur(v.duration);
    },
    progress: (v) => {
      const out: { a: number; b: number }[] = [];
      for (let i = 0; i < v.buffered.length; i++) out.push({ a: v.buffered.start(i), b: v.buffered.end(i) });
      setBuf(out);
    },
    play: (v) => {
      // right after a pause, nobody's press: word of an earlier play that comes late, or Safari's engine starting the film again by itself
      // (a pause while a jump lands; 28 Dec 2026). Taken for a press, it set a whole watch party playing again
      if (!wantPlay.current && Date.now() - intent.current < 700) {
        if (!v.paused) v.pause();
        return;
      }
      // back after a long pause (overnight): the transcode was reaped / the stream link may be stale — re-create the
      // session at this position before playing on, instead of failing a few seconds in
      // live timeshift: play on from where it was paused as long as that spot (or what we hold of it) still joins the window the relay
      // serves; only when it has expired is the live edge rejoined, and the viewer is told (liveTimeshift.ts)
      if (session.live && pausedAt.current !== null && v.seekable.length) {
        const buf: { a: number; b: number }[] = [];
        for (let i = 0; i < v.buffered.length; i++) buf.push({ a: v.buffered.start(i), b: v.buffered.end(i) });
        const to = liveResumeTarget(v.currentTime, { a: v.seekable.start(0), b: v.seekable.end(v.seekable.length - 1) }, buf);
        if (to !== null) {
          v.currentTime = to;
          crumb('live:expired', Math.round(Date.now() - pausedAt.current) / 1000);
          toast('That moment is no longer available. Back at live.', 'ok');
        }
      }
      if (pausedAt.current !== null && !session.live && policy.longPause(Date.now() - pausedAt.current)) {
        pausedAt.current = null;
        if (partyHub.playing?.isNews(true)) partyHub.playing.localPlay();
        markIntent();
        v.pause();
        act.current(policy.decide({ kind: 'long-pause' }));
        return;
      }
      pausedAt.current = null;
      setPlaying(true);
      showControls();
      groupSend('unpause');
      begin();
    },
    playing: () => {
      setPlaying(true); // the icon follows the element, whatever started it (autoplay, a session swap, the OS)
      if (adHold.current) { pauseNow(); return; } // a pre-roll / break is up: the picture waits for it
      begin();
      // (an engine may say 'playing' over and over while its clock stands: only the first one at a spot counts)
      if (video.current?.currentTime !== playingAt.current) progressAt.current = Date.now();
      playingAt.current = video.current?.currentTime ?? -1;
      reconnectFrom.current = null;
      onRecovered();
    },
    pause: (pv: HTMLVideoElement) => {
      const nearEnd = !!pv.duration && pv.duration - pv.currentTime <= 1.5;
      // nobody asked for this pause (a stall, the OS, an audio-focus blip, a seek in flight): keep the picture "playing" and play again
      // after a short, growing delay — the buttons never flip to Play and back
      if (leaving.current) return; // our own pause while the new session is fetched: nothing to resume, nothing to report
      if (wantPlay.current && !pv.ended && !nearEnd && !holdsPlayback() && document.visibilityState === 'visible' && started.current) {
        const n = autoResumes.current.filter((x) => Date.now() - x < 10_000).length;
        breadcrumb('unexpected-pause', { t: pv.currentTime, ready: pv.readyState, n, trace: trace.current.slice(-8).join(' | ') });
        clearTimeout(recoverTimer.current);
        recoverTimer.current = setTimeout(() => ensureRef.current('pause-event'), [0, 120, 350, 900, 1800, 3000][Math.min(n, 5)]);
        // even a pause nobody asked for (the OS, an app being put away) saves the spot: the app may not get another timer tick
        if (progressReportDue(lastReport.current, Date.now(), 3)) report('progress');
        return;
      }
      setPlaying(false);
      setControls(true);
      if (!pv.ended && !nearEnd) groupSend('pause'); // (the film's own end stops nobody else a second early)
      healthySince.current = null;
      if (started.current) {
        pausedAt.current = Date.now();
        report('pause');
      }
    },
    ended: () => {
      // nothing has played yet: the saved place is past the end of this copy (a shorter cut than last time). Safari and Firefox report the
      // end at once, Chrome only after a play(), and the player closed itself under the "Resume?" question. It starts from the beginning
      // instead, as Chrome does.
      if (!started.current && !session.live && session.startSec > 0) {
        if (holdsPlayback()) return;
        video.current!.currentTime = 0;
        return ensurePlaying('past-end');
      }
      report('stop');
      if (sleep?.kind === 'episode') {
        setSleep(null);
        return onExit();
      }
      // autoplay on: the next episode (or "Still watching?"). Nothing started (autoplay off, next not out, no next): the series is over
      // for now -- a finished series gets its own card instead of a silent exit
      if (session.next && settings.autoplayNext && playNext(true)) return;
      // autoplay off: the card stays up with Play now (nothing starts by itself, and the player does not vanish under the person)
      if (session.next && !settings.autoplayNext && !session.preview) { dismissedNext.current = false; setCountdown(-1); return; }
      // (in the corner there is no room for a card: it just closes)
      if (!session.next && (isEpisode || isFilm) && !miniRef.current) return setFinale(true);
      leaveForGood();
    },
  };

  if (dockCtx) dockCtx.ctl.current = { toggle: () => togglePlay(), seekBy: (d: number) => skipBy(d), pip: () => void togglePip() };   // the corner player's button goes through the same path as the real one
  return (
    <div ref={rootEl} data-boundary="" className={`vp${controls || (!playing && !pauseQuiet) || panel || strip ? ' show' : ''}${strip ? ' strip-open' : ''}${session.live ? ' is-live' : ''}${partySide ? ' vp-partied' : ''}${finale ? ' vp-ended' : ''}${peeking ? ' peeking' : ''}`} style={partySide ? ({ '--party-w': `${partyW}px` } as CSSProperties) : undefined} onPointerDown={(e) => { lastPointer.current = e.pointerType; }} onClick={(e) => { const onUi = (e.target as HTMLElement).closest('button, a, input, .vp-panel, .vp-strip, .vp-buttons, .vp-more, .modal, .vp-skip-wrap, .vp-next, .vp-bottom'); if (onUi) return showControls(); const how = miniRef.current ? 'controls' : pictureClick({ pointer: lastPointer.current, detail: e.detail, hoverNone: hoverNone(), menuOpen: !!(panel || strip) }); closeMenus(); if (how === 'toggle') { togglePlay(); showControls(); return; } if (how === 'close-menus') return showControls(); /* a tap on the picture itself (touch), like any phone player: the controls go away while it plays, and come back on the next tap */ if (controls && playing) { clearTimeout(hideTimer.current); setControls(false); } else showControls(); }} onDoubleClick={(e) => { if (miniRef.current || pictureClick({ pointer: lastPointer.current, detail: 1, hoverNone: hoverNone(), menuOpen: false }) !== 'toggle' || (e.target as HTMLElement).closest('button, a, input, .vp-panel, .vp-strip, .vp-buttons, .vp-more, .modal, .vp-skip-wrap, .vp-next, .vp-bottom')) return; toggleFullscreen(); }} data-testid="video-player">
      {useAvPlay ? (
        // Samsung AVPlay renders on the TV's video plane under the page; this element marks where (hole-punched)
        <object ref={avObject} type="application/avplayer" className="vp-video vp-avplay" data-testid="avplayer" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }} />
      ) : (
        <video
          ref={video}
          className={`vp-video subs-${settings.subtitleSize} subs-${settings.subtitleStyle}`}
          playsInline
          crossOrigin="anonymous"
          preload="auto"
          loop={!!session.live}
          // Firefox has no Picture in Picture a page can start; it lays its own "Pop out" button on a video instead, which in the small corner
          // player covered Forward and Close and took their presses. In the full player that button stays
          disablePictureInPicture={mini && !pipOk}
          data-testid="video"
        >
          {session.subtitleTracks
            .filter((s) => s.url && !s.cues && (s.format ?? 'vtt') === 'vtt')
            .map((s) => (
              <track key={s.index} id={`sub-${s.index}`} kind="subtitles" src={s.url} srcLang={s.language} label={s.label} />
            ))}
        </video>
      )}

      {session.live?.game && !adBreak && !useAvPlay && <PlayerVenue game={session.live.game} />}
      {adBreak && <AdBreak key={adBreak.id} ads={adList.current ?? []} endless={adBreak.kind === 'live'} skippable={adBreak.kind !== 'live'} stop={adStop} until={adUntil} kind={adBreak.kind} onEnd={endBreak} onDone={() => dropBreak(adBreak.id)} geo={adGeo} main={video.current} sports={adBreak.kind === 'live' && isSportsLive(session.live)} announcedSec={adBreak.announcedSec} level={vol.muted ? 0 : playerGain(vol.v)} count={adBreak.kind === 'live' ? 1 : adsPerBreak(settings)} />}
      {freeze && (
        <div className={`vp-freeze${freeze === initialStill ? ' carried' : ''}${freezeOut ? ' out' : ''}`} aria-hidden="true" data-testid="vp-freeze">
          <img src={freeze.url} alt="" />
        </div>
      )}
      {/* the same dimmed backdrop as the Loading phase, under the bar (like the paused frame), so Loading -> Starting is one screen */}
      {!freeze && !shown && !dry && !useAvPlay && !adBreak && title?.backdrop && (
        <div className="vp-stage-bg" aria-hidden="true"><LoadingBackdrop image={title.backdrop} /></div>
      )}
      {/* one loader for starting, stalling and recovering: a second one for the recovery stood under this one on a TV (29 Dec 2026) */}
      {(reconnecting || (((freeze && !freezeOut) || !shown) && !useAvPlay && !resumePrompt && !holdPaused && !adBreak)) && (
        <div className={`vp-loading${freeze || dry ? ' over-frame' : ''}${dry && !freeze ? ' dry' : ''}`} aria-hidden="true" data-testid={reconnecting ? 'reconnecting' : 'vp-loading'} title={reconnecting ?? undefined}>
          <LoaderStage label={reconnecting ? 'Loading' : 'Starting'} palette={loaderPalette} />
        </div>
      )}
      <div className="vp-top">
        {soundPrompt && (
          <button className="vp-sound-on glass glass-dark" data-testid="sound-on" onClick={() => setSoundPrompt(false)}>
            Sound on
          </button>
        )}
        <button className="vp-back glass glass-dark" onClick={leave} aria-label="Back">
          <Icon name="back" size={22} />
        </button>
        <div className="vp-titles">
          <span className="vp-title">{session.title}</span>
          {session.subtitle && <span className="vp-sub">{session.subtitle}</span>}
          {session.qualityPath && (
            <span className="vp-qpath mono" data-testid="quality-path-top">
              {session.qualityPath.line}
            </span>
          )}
        </div>
        <div className="vp-status">
          {partyOn && (
            <span className="pill" data-testid="party-status">
              <Icon name="share" size={14} /> Party · {party.members.length}
              {party.status !== 'live' ? ' · reconnecting' : party.waiting.length ? ` · waiting for ${party.waiting.join(', ')}` : ''}
            </span>
          )}
          {group && (
            <span className="pill" data-testid="together-status">
              <Icon name="share" size={14} /> {group.name} · {group.participants.length}
            </span>
          )}
          {sleep && (
            <span className="pill" data-testid="sleep-status">
              <Icon name="moon" size={14} /> {sleep.kind === 'episode' ? 'Sleep at end of episode' : `Sleep in ${formatClock(Math.max(0, (sleep.endsAt - Date.now()) / 1000))}`}
            </span>
          )}
          {wdts && <span className="pill" data-testid="wdts-status">Subtitles on for 15 s</span>}
          {subsWaiting && sub !== -1 && <span className="pill" data-testid="subs-loading">{cantTranslate ?? foundSub ?? 'Subtitles loading'}</span>}
        </div>
      </div>

      {/* phones: Play with 10 seconds back and forward either side, in the middle of the picture (styles/player-mid.css shows it there only) */}
      {!isTvLayout() && !isTvClient() && !panel && !strip && !resumePrompt && countdown === null && !finale && !adBreak && shown && (
        <div className="vp-mid" onClick={(e) => e.stopPropagation()}>
          <button type="button" tabIndex={-1} aria-label="Back 10 seconds" data-testid="vp-back10" onClick={() => (skipAny(-10), showControls())}><Icon name="back10" size={30} /></button>
          <button type="button" tabIndex={-1} className="vp-mid-play" aria-label={playing ? 'Pause' : 'Play'} data-testid="vp-mid-play" onClick={() => (togglePlay(), showControls())}><Icon name={playing ? 'pause' : 'play'} size={36} /></button>
          <button type="button" tabIndex={-1} aria-label="Forward 10 seconds" data-testid="vp-fwd10" onClick={() => (skipAny(10), showControls())}><Icon name="fwd10" size={30} /></button>
        </div>
      )}
      <Modal open={keysOpen} onClose={() => setKeysOpen(false)} title="Keys" focusKey="VP-KEYS">
        <dl className="vp-keys" data-testid="vp-keys">
          {KEY_LIST.map(([k, what]) => (
            <div key={k}><dt>{k}</dt><dd>{what}</dd></div>
          ))}
        </dl>
      </Modal>

      {strip && (
        <FocusSection focusKey="STRIP" className="vp-strip glass glass-dark" row testId="player-strip">
          {STRIP.filter((x) => x.id !== 'episodes' || !!title?.seasons?.length).map((x) => (
            <Focusable
              key={x.id}
              focusKey={`STRIP-${x.id}`}
              className={`vp-strip-tab${panel === x.panel ? ' on' : ''}`}
              onFocused={() => {
                panelFromStrip = true;
                openPanel(x.panel, true);
              }}
              onEnter={() => setFocus('PANEL-first')}
              onArrow={(dir) => {
                if (dir === 'down') {
                  setFocus('PANEL-first');
                  return false;
                }
                return dir !== 'up';
              }}
              testId={`strip-${x.id}`}
              selected={panel === x.panel}
            >
              {x.label}
            </Focusable>
          ))}
        </FocusSection>
      )}

      {segment && segment.type !== 'Commercial' && !resumePrompt && countdown === null && (
        <FocusSection focusKey="SKIP" className="vp-skip-wrap">
          <SkipButton segment={segment} onSkip={() => seekTo(segment.endSec)} />
        </FocusSection>
      )}

      {countdown !== null && session.next && (
        <FocusSection focusKey="NEXT" className="vp-next" testId="next-card">
          <Art image={session.next.still} className="vp-next-art" w={640} />
          <div className="vp-next-shade" />
          <div className="vp-next-meta">
            <span className="kicker">{countdown >= 0 ? `Next episode in ${countdown}s` : 'Up next'}</span>
            <span className="vp-next-title">{session.next.label}</span>
            {nextNotOut && !nextReady && <span className="muted small" data-testid="next-not-released">{nextNotOut}</span>}
            {nextNoRelease && !nextReady && (
              <span className="muted small" data-testid="next-no-release">Not available right now · we’ll keep trying</span>
            )}
            <div className="vp-next-actions">
              <MetalPill><Focusable className="btn btn-primary" focusKey="NEXT-play" onEnter={() => playNext(false)} {...(nextNotOut && !nextReady ? { unavailable: nextNotOut, onBlocked: () => toast(nextNotOut, 'info') } : {})} testId="next-play">
                {countdown !== null && countdown >= 0 ? (
                  <svg className="vp-ring" width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" data-testid="next-ring" data-left={countdown}>
                    <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeOpacity=".25" strokeWidth="3" />
                    <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" pathLength={100} strokeDasharray={`${Math.max(0, Math.min(100, (countdown / 10) * 100))} 100`} transform="rotate(-90 12 12)" />
                  </svg>
                ) : (
                  <Icon name="play" size={18} />
                )}{' '}
                Play now
              </Focusable></MetalPill>
              <Focusable
                className="btn"
                onEnter={() => {
                  dismissedNext.current = true;
                  setCountdown(null);
                }}
              >
                Watch credits
              </Focusable>
            </div>
          </div>
          <NextFocus />
        </FocusSection>
      )}

      {finale && (
        <FocusSection focusKey="FINALE" className="vp-next vp-finale" testId="finale-card">
          <div className="vp-next-meta">
            <span className="kicker">{isFilm ? 'The end' : 'You’re all caught up'}</span>
            <span className="vp-next-title">{title?.title ?? session.title}</span>
            {suggest && <span className="muted small" data-testid="finale-suggest-label">More like this: {suggest.title}</span>}
            <div className="vp-next-actions">
              {suggest && (
                <Focusable className="btn btn-primary" focusKey="FINALE-more" onEnter={() => nav(`/title/${suggest.kind}/${encodeURIComponent(suggest.id)}`, { replace: true })} testId="finale-more">
                  Watch {suggest.title}
                </Focusable>
              )}
              {isFilm && (
                <Focusable
                  className="btn"
                  focusKey="FINALE-again"
                  // a new play from the start, not a seek: the finished session (and its transcode) is gone on the server
                  onEnter={() => nav(`/play/${encodeURIComponent(title!.id)}?restart=1&again=${Date.now()}`, { replace: true })}
                  testId="finale-again"
                >
                  Watch again
                </Focusable>
              )}
              <Focusable className={suggest ? 'btn' : 'btn btn-primary'} focusKey="FINALE-done" onEnter={leaveForGood} testId="finale-done">
                Done
              </Focusable>
            </div>
          </div>
          <FinaleFocus />
        </FocusSection>
      )}

      <div className="vp-bottom glass glass-dark">
        {session.live ? (
          <LiveBar
            live={liveShownInfo ?? session.live}
            onZap={zap}
            inline
            onWatchLive={win && behindLive > liveTol ? () => seekTo(liveNow().win?.b ?? win.b) : undefined}
            onStartOver={liveStartOver ? () => seekTo(liveStartOver.to) : undefined}
          />
        ) : (
          <div className="vp-ttl">
            <span className="vp-ttl-title">{session.title}</span>
            {session.subtitle && <span className="vp-ttl-sub">{session.subtitle}</span>}
          </div>
        )}
        <FocusSection focusKey="SCRUB" className="vp-scrub-row" row>
          <Focusable
            as="div"
            focusKey="SCRUBBER"
            className="vp-scrubber"
            label={session.live ? `Seek bar, ${behindLabel(behindLive, liveTol) || 'live'}. Left and right to rewind or go forward.` : `Seek bar, ${formatClock(t)} of ${formatClock(dur)}. Left and right to seek.`}
            testId="scrubber"
            onEnter={() => {
              if (Date.now() - barPointerAt.current < 600) return;
              if (scrub !== null) landScrub(scrub);
              else togglePlay();
            }}
            onArrow={(dir) => {
              if (dir === 'left' || dir === 'right') {
                stepScrub(dir);
                return false;
              }
              return true;
            }}
          >
            <div
              className="vp-track"
              style={{ touchAction: 'none' }}
              onPointerMove={(e) => {
                if (e.pointerType === 'touch') return;
                const r = e.currentTarget.getBoundingClientRect();
                setHoverAt(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)));
              }}
              onPointerLeave={() => setHoverAt(null)}
              onPointerDown={(e) => {
                barPointerAt.current = Date.now();
                if (!span) return;
                const el = e.currentTarget;
                const r = el.getBoundingClientRect();
                const at = (x: number) => lo + Math.max(0, Math.min(1, (x - r.left) / r.width)) * span;
                try {
                  el.setPointerCapture(e.pointerId);
                } catch {
                  /* not capturable: window listeners below still end the drag */
                }
                clearTimeout(w.__scrubT as ReturnType<typeof setTimeout>); // the pointer takes over from steps still adding up
                skipTo.current = null;
                steps.current.rest(-1);
                setScrub(at(e.clientX));
                const move = (ev: PointerEvent) => setScrub(at(ev.clientX));
                const up = (ev: PointerEvent) => {
                  window.removeEventListener('pointermove', move);
                  window.removeEventListener('pointerup', up);
                  window.removeEventListener('pointercancel', cancel);
                  barPointerAt.current = Date.now();
                  seekTo(at(ev.clientX));
                  setScrub(null);
                };
                const cancel = () => {
                  window.removeEventListener('pointermove', move);
                  window.removeEventListener('pointerup', up);
                  window.removeEventListener('pointercancel', cancel);
                  setScrub(null);
                };
                window.addEventListener('pointermove', move);
                window.addEventListener('pointerup', up);
                window.addEventListener('pointercancel', cancel);
              }}
            >
              {buf.map((r, i) => (span ? <span key={i} className="vp-buf" style={{ left: `${frac(r.a) * 100}%`, width: `${Math.max(0, frac(r.b) - frac(r.a)) * 100}%` }} /> : null))}
              {!session.live && dur > 0 && breakPlan.map((p) => <span key={`ad${p}`} className="vp-adtick" style={{ left: `${(p / dur) * 100}%` }} title="Ad break" data-testid="ad-tick" />)}
              {!session.live && session.segments.map((s) => {
                // clamp to the track: metadata can describe credits past the real end (or a start beyond it)
                const a = Math.max(0, Math.min(dur, s.startSec));
                const b = Math.max(a, Math.min(dur, s.endSec));
                if (!dur || b <= a) return null;
                return <span key={s.type + s.startSec} className={`vp-seg seg-${s.type.toLowerCase()}`} style={{ left: `${(a / dur) * 100}%`, width: `${((b - a) / dur) * 100}%` }} />;
              })}
              {!session.live && session.chapters.filter((c) => dur > 0 && c.startSec > 0 && c.startSec < dur).map((c) => (
                <span key={c.startSec} className="vp-chapter" style={{ left: `${(c.startSec / dur) * 100}%` }} title={c.name} />
              ))}
              <span className="vp-fill" style={{ transform: `scaleX(${pct / 100})` }} />
              <span className="vp-head" style={{ left: `${pct}%` }} />
              {(scrub !== null || hoverTime !== null) && span > 0 && (
                <span className="vp-trick" style={{ '--at': `${(peekAt ?? 0) * 100}%`, '--w': tp ? `${Math.max(110, Math.round(tp.width * tpK))}px` : '9rem' } as CSSProperties} data-testid="trickplay">
                  {(() => {
                    const tl = scrub !== null ? tile : hoverTile;
                    if (!tl || !tp) return null;
                    const url = tp.urlTemplate.replace('{index}', String(tl.sheet));
                    // only a sheet that has really loaded is drawn: a sheet still on its way (or one that fails) used to show as a black box
                    if (!sheetsLoaded.has(url)) {
                      loadSheet(url);
                      return null;
                    }
                    return (
                      <span
                        className="vp-trick-img"
                        style={{
                          width: tp.width * tpK,
                          height: tp.height * tpK,
                          backgroundImage: `url("${url}")`,
                          backgroundPosition: `-${tl.col * tp.width * tpK}px -${tl.row * tp.height * tpK}px`,
                          backgroundSize: `${tp.tileCols * tp.width * tpK}px ${tp.tileRows * tp.height * tpK}px`,
                        }}
                      />
                    );
                  })()}
                  <span className="vp-trick-time">{session.live ? (win ? `−${formatClock(Math.max(0, win.b - (scrub ?? hoverTime ?? win.b)))}` : '') : formatClock(scrub ?? hoverTime ?? 0)}</span>
                  {!session.live && chapterAt(scrub ?? hoverTime ?? 0)?.name && <span className="vp-trick-chap">{chapterAt(scrub ?? hoverTime ?? 0)?.name}</span>}
                </span>
              )}
            </div>
          </Focusable>
        </FocusSection>
        <div className="vp-times">
          <span data-testid="time-current">{session.live ? behindLabel(dwin ? Math.max(0, dwin.b - scrubPos) : 0, scrub !== null ? 0 : liveTol) : formatClock(scrubPos)}</span>
          <span className="vp-chapter-name">{chapterNow?.name}</span>
          {session.live ? (
            behindLive > 8 ? <span /> : <span className="vp-livepill">● LIVE</span>
          ) : (
            <span>−{formatClock(Math.max(0, dur - scrubPos))}</span>
          )}
          {session.live && !playing && win && behindLive > 0.5 && <span className="muted small" role="status" data-testid="live-pause-note">{pauseNote(behindLive, pauseLeft)}</span>}
        </div>
        <FocusSection focusKey="VP-BTNS" className="vp-buttons" row>
          <Focusable className="vp-btn" focusKey="VP-play" label={playing ? 'Pause' : 'Play'} onEnter={() => togglePlay()} testId="vp-playpause">
            <Icon name={playing ? 'pause' : 'play'} size={24} />
          </Focusable>
          {!useAvPlay && (
            <VolumeControl
              testId="vp-volume"
              buttonTestId="vp-mute"
              buttonClass="vp-btn"
              keys="upDown"
              slider={volumeSliderAllowed()}
              value={vol.v}
              muted={vol.muted}
              onToggleMute={() => changeVolume({ v: vol.muted && vol.v === 0 ? 50 : vol.v, muted: !vol.muted })}
              onChange={(v) => changeVolume({ v, muted: v === 0 })}
            />
          )}
          <span className="vp-spacer" />
          {/* language: its own labelled button, first in the group — audio language and subtitles in one place */}
          <Focusable className={`vp-btn vp-lang${panel === 'tracks' ? ' on' : ''}`} label="Language: audio and subtitles" onEnter={() => openPanel('tracks')} testId="vp-tracks" title="Language">
            <Icon name="subtitles" size={22} />
            <span className="vp-lang-label">Language</span>
          </Focusable>
          {session.prev && (
            <Focusable className="vp-btn" label={`Previous episode: ${session.prev.label}`} onEnter={() => playPrev()} testId="vp-prev" title="Previous episode">
              <Icon name="prev" size={22} />
            </Focusable>
          )}
          {session.next && (
            <Focusable className="vp-btn" label="Next episode" onEnter={() => playNext(false)} {...(nextNotOut && !nextReady ? { unavailable: nextNotOut, onBlocked: () => toast(nextNotOut, 'info') } : {})} testId="vp-next">
              <Icon name="next" size={22} />
            </Focusable>
          )}
          <Focusable className={`vp-btn${more ? ' on' : ''}`} label="More" onEnter={() => (more && setPanel(null), setMore(!more))} testId="vp-more">
            <Icon name="list" size={24} />
          </Focusable>
          {canFullscreen() && !isTvClient() && !isTvLayout() && !isPhone() && (
            <Focusable className="vp-btn" label={full ? 'Leave full screen' : 'Full screen'} title={full ? 'Leave full screen (F)' : 'Full screen (F)'} onEnter={toggleFullscreen} testId="vp-full">
              <Icon name={full ? 'shrink' : 'expand'} size={22} />
            </Focusable>
          )}
        </FocusSection>
        {more && (
          <FocusSection focusKey="VP-MORE" className="vp-buttons vp-more-row" row testId="vp-more-row">
          {!session.live && startedAt.current > 5 && (
            <Focusable className="vp-btn" label="Start over from the beginning" onEnter={() => (seekTo(0), setMore(false))} testId="vp-startover" title="Start over">
              <Icon name="restart" size={24} />
            </Focusable>
          )}
          <Focusable className="vp-btn" label="What did they say? Back 10 seconds with subtitles" onEnter={whatDidTheySay} testId="vp-wdts" title="Replay">
            <Icon name="rewindSub" size={24} />
          </Focusable>
          <Focusable className="vp-btn" label="Dialogue and loudness" onEnter={() => openPanel('audiofx')} testId="vp-audiofx" title="Sound">
            <Icon name="eq" size={24} />
          </Focusable>
          {session.chapters.length > 0 && (
            <Focusable className="vp-btn" label="Chapters" onEnter={() => openPanel('chapters')} testId="vp-chapters" title="Chapters">
              <Icon name="list" size={24} />
            </Focusable>
          )}
          <Focusable className="vp-btn" label="Who’s on screen" onEnter={() => openPanel('cast')} testId="vp-cast" title="Actors">
            <Icon name="people" size={24} />
          </Focusable>
          <Focusable className={`vp-btn${prefs.quality !== 'auto' ? ' on' : ''}`} label={`Quality: ${qualityLabel(prefs.quality)}`} onEnter={() => openPanel('quality')} testId="vp-quality" title="Quality">
            <Icon name="hd" size={24} />
          </Focusable>
          {!session.live && (
            <Focusable className="vp-btn" label="Playback speed" onEnter={() => openPanel('speed')} testId="vp-speed" title="Speed">
              <Icon name="speed" size={24} />
            </Focusable>
          )}
          <Focusable className={`vp-btn${sleep ? ' on' : ''}`} label={`Sleep timer: ${sleepLabel}`} onEnter={() => openPanel('sleep')} testId="vp-sleep" title="Sleep">
            <Icon name="moon" size={22} />
          </Focusable>
          {pipOk && !useAvPlay && (
            <Focusable className="vp-btn" label="Picture in Picture" onEnter={togglePip} testId="vp-pip" title="Mini player">
              <Icon name="pip" size={24} />
            </Focusable>
          )}
          {airplayOk && !useAvPlay && (
            <Focusable className="vp-btn" label="AirPlay or cast" onEnter={castTo} testId="vp-airplay" title="AirPlay">
              <Icon name="airplay" size={24} />
            </Focusable>
          )}
          {castOk && (
            <Focusable className={`vp-btn${casting ? ' on' : ''}`} label="Cast to a Chromecast or Google TV" onEnter={castToChromecast} testId="vp-chromecast" title="Cast to TV">
              <Icon name="remote" size={22} />
            </Focusable>
          )}
          {!session.ephemeral && (
            <Focusable className="vp-btn" label="Play on TV or another device" onEnter={() => openPanel('send')} testId="vp-send" title="Play on TV">
              <Icon name="remote" size={24} />
            </Focusable>
          )}
          {partyOk && (
            <Focusable className={`vp-btn${group ? ' on' : ''}`} label="Watch party" onEnter={() => openPanel('together')} testId="vp-together" title="Watch party">
              <Icon name="share" size={22} />
            </Focusable>
          )}
          {partyOn && !party.remote && !isTvClient() && (
            <Focusable className={`vp-btn${partyPanel ? ' on' : ''}`} label={party.unread ? `Party chat, ${party.unread} new` : 'Party chat'} onEnter={() => (setPartyPanelHidden(false), setPartyInviteFirst(false), setPartyFocus((n) => n + 1))} testId="vp-party-chat" title="Chat">
              <Icon name="people" size={22} />
              {party.unread > 0 && <span className="vp-badge">{party.unread}</span>}
            </Focusable>
          )}
          <Focusable className="vp-btn" label="Stream info" onEnter={() => openPanel('info')} testId="vp-info" title="Info">
            <Icon name="info" size={24} />
          </Focusable>
          </FocusSection>
        )}
      </div>

      {(panel === 'subs' || panel === 'audio') && (
        <FocusSection focusKey="PANEL" className="vp-panel glass glass-dark narrow" boundary={!strip} testId={`${panel}-panel`}>
          {panel === 'audio' ? (
            <div className="vp-panel-col">
              <h3>Audio</h3>
              {audioRows.map((a, i) => (
                <Focusable key={a.index} focusKey={i === 0 ? 'PANEL-first' : undefined} className={`vp-opt${audio === a.index ? ' on' : ''}`} onEnter={() => switchAudio(a.index)} selected={audio === a.index}>
                  {a.label}
                </Focusable>
              ))}
              {notes.audio && <p className="vp-note" data-testid="audio-lang-note">{notes.audio}</p>}
              {audioRows.length === 0 && <p className="vp-note">{session.live ? 'This channel has one audio track.' : 'This title has one audio track.'}</p>}
              <h3>Sound</h3>
              <Focusable className={`vp-opt${fx.dialogue ? ' on' : ''}`} disabled={!fxAvail.ok} selected={fx.dialogue} onEnter={() => fxAvail.ok && setFx({ ...fx, dialogue: !fx.dialogue })}>
                <Icon name={fx.dialogue ? 'check' : 'ring'} size={16} /> Enhance Dialogue
              </Focusable>
              <Focusable className={`vp-opt${fx.night ? ' on' : ''}`} disabled={!fxAvail.ok} selected={fx.night} onEnter={() => fxAvail.ok && setFx({ ...fx, night: !fx.night })}>
                <Icon name={fx.night ? 'check' : 'ring'} size={16} /> Reduce Loud Sounds
              </Focusable>
              {!fxAvail.ok && <p className="vp-note">{fxAvail.reason}</p>}
            </div>
          ) : (
            subtitleColumn(true)
          )}
          <PanelFocus />
        </FocusSection>
      )}
      {panel === 'episodes' && (
        <FocusSection focusKey="PANEL" className="vp-panel glass glass-dark wide" boundary={!strip} testId="episodes-panel">
          <div className="vp-panel-col vp-scroll">
            <h3>Episodes</h3>
            <div className="vp-episodes">
              {((title && pickSeasons(title))?.find((x) => x.episodes.some((e) => e.id === session.itemId))?.episodes ?? title?.seasons?.[0]?.episodes ?? []).map((e, i) => (
                <Focusable key={e.id} focusKey={i === 0 ? 'PANEL-first' : undefined} as="div" className={`vp-ep${e.id === session.itemId ? ' on' : ''}`} onEnter={() => (report('stop'), nav(`/play/${encodeURIComponent(session.titleId)}?episode=${encodeURIComponent(e.id)}`))}>
                  <Art image={e.still} className="vp-ep-art" w={240} />
                  <span className="vp-ep-num">Episode {e.number}</span>
                  <span className="vp-ep-title">{e.title}</span>
                </Focusable>
              ))}
            </div>
          </div>
          <PanelFocus />
        </FocusSection>
      )}
      {panel === 'tracks' && (
        <FocusSection focusKey="PANEL" className="vp-panel glass glass-dark" boundary={!strip} testId="tracks-panel">
          <div className="vp-panel-col">
            <h3>Audio</h3>
            {audioRows.map((a, i) => (
              <Focusable key={a.index} focusKey={i === 0 ? 'PANEL-first' : undefined} className={`vp-opt${audio === a.index ? ' on' : ''}`} onEnter={() => switchAudio(a.index)} selected={audio === a.index}>
                {a.label}
              </Focusable>
            ))}
            {notes.audio && <p className="vp-note" data-testid="audio-lang-note">{notes.audio}</p>}
            {audioRows.length === 0 && <p className="vp-note">{session.live ? 'This channel has one audio track.' : 'This title has one audio track.'}</p>}
          </div>
          {subtitleColumn(false)}
          <PanelFocus />
        </FocusSection>
      )}
      {panel === 'audiofx' && (
        <FocusSection focusKey="PANEL" className="vp-panel glass glass-dark narrow" boundary={!strip} testId="audiofx-panel">
          <div className="vp-panel-col">
            <h3>Sound</h3>
            <Focusable focusKey="PANEL-first" className={`vp-opt${fx.dialogue ? ' on' : ''}`} disabled={!fxAvail.ok} selected={fx.dialogue} onEnter={() => fxAvail.ok && setFx({ ...fx, dialogue: !fx.dialogue })} testId="fx-dialogue">
              <Icon name={fx.dialogue ? 'check' : 'ring'} size={16} /> Enhance Dialogue
            </Focusable>
            <Focusable className={`vp-opt${fx.night ? ' on' : ''}`} disabled={!fxAvail.ok} selected={fx.night} onEnter={() => fxAvail.ok && setFx({ ...fx, night: !fx.night })} testId="fx-night">
              <Icon name={fx.night ? 'check' : 'ring'} size={16} /> Reduce Loud Sounds
            </Focusable>
            {!fxAvail.ok && (
              <p className="vp-note" data-testid="fx-note">
                {fxAvail.reason}
              </p>
            )}
          </div>
          <PanelFocus />
        </FocusSection>
      )}
      {panel === 'chapters' && (
        <FocusSection focusKey="PANEL" className="vp-panel glass glass-dark narrow" boundary={!strip} testId="chapters-panel">
          <div className="vp-panel-col vp-scroll">
            <h3>Chapters</h3>
            {session.chapters.map((c, i) => (
              <Focusable key={c.startSec} focusKey={i === 0 ? 'PANEL-first' : undefined} className={`vp-opt${chapterNow === c ? ' on' : ''}`} selected={chapterNow === c} onEnter={() => (seekTo(c.startSec), setPanel(null))} testId={`chapter-${i}`}>
                <span className="mono vp-opt-time">{formatClock(c.startSec)}</span> {c.name}
              </Focusable>
            ))}
          </div>
          <PanelFocus />
        </FocusSection>
      )}
      {panel === 'cast' && (
        <FocusSection focusKey="PANEL" className="vp-panel glass glass-dark" boundary={!strip} testId="cast-panel">
          <div className="vp-panel-col vp-scroll">
            <h3>Who’s on screen</h3>
            {chapterNow && <p className="vp-note">Now: {chapterNow.name}</p>}
            <div className="vp-cast">
              {(session.cast ?? title?.cast ?? []).slice(0, 8).map((c, i) => (
                <Focusable key={c.personId} focusKey={i === 0 ? 'PANEL-first' : undefined} className="vp-cast-item" onEnter={() => (report('stop'), nav(`/person/${encodeURIComponent(c.personId)}`))} testId={`cast-${i}`}>
                  <Art image={c.photo} className="vp-cast-photo" w={96} />
                  <span>
                    <b>{c.name}</b>
                    <small>{c.role}</small>
                  </span>
                </Focusable>
              ))}
              {!(session.cast ?? title?.cast)?.length && <p className="vp-note">No cast information for this video.</p>}
            </div>
          </div>
          <PanelFocus fallback="VP-play" />
        </FocusSection>
      )}
      {panel === 'quality' && (
        <FocusSection focusKey="PANEL" className="vp-panel glass glass-dark narrow" boundary={!strip} testId="quality-panel">
          <div className="vp-panel-col">
            <h3>Quality</h3>
            {qualityOptions(caps.video.maxWidth, prefs.quality).map((q, i) => {
              const on = prefs.quality === q;
              return (
                <Focusable key={q} focusKey={i === 0 ? 'PANEL-first' : undefined} className={`vp-opt${on ? ' on' : ''}`} selected={on} onEnter={() => void switchQuality(q)} testId={`quality-${q}`}>
                  <Icon name={on ? 'check' : 'ring'} size={16} /> {qualityLabel(q)}
                </Focusable>
              );
            })}
          </div>
          <PanelFocus />
        </FocusSection>
      )}
      {panel === 'speed' && !session.live && (
        <FocusSection focusKey="PANEL" className="vp-panel glass glass-dark narrow" boundary={!strip}>
          <div className="vp-panel-col">
            <h3>Speed</h3>
            {[0.5, 0.75, 1, 1.25, 1.5, 2].map((r, i) => (
              <Focusable key={r} focusKey={i === 0 ? 'PANEL-first' : undefined} className={`vp-opt${rate === r ? ' on' : ''}`} onEnter={() => setRate(r)} selected={rate === r} testId={`speed-${r}`}>
                <Icon name={rate === r ? 'check' : 'ring'} size={16} /> {r === 1 ? 'Normal' : `${r}×`}
              </Focusable>
            ))}
          </div>
          <PanelFocus />
        </FocusSection>
      )}
      {panel === 'sleep' && (
        <FocusSection focusKey="PANEL" className="vp-panel glass glass-dark narrow" boundary={!strip} testId="sleep-panel">
          <div className="vp-panel-col">
            <h3>Sleep timer</h3>
            <Focusable focusKey="PANEL-first" className={`vp-opt${!sleep ? ' on' : ''}`} selected={!sleep} onEnter={() => (setSleep(null), setPanel(null))} testId="sleep-off">
              <Icon name={!sleep ? 'check' : 'ring'} size={16} /> Off
            </Focusable>
            {session.next !== undefined || !session.ephemeral ? (
              <Focusable className={`vp-opt${sleep?.kind === 'episode' ? ' on' : ''}`} selected={sleep?.kind === 'episode'} onEnter={() => (setSleep({ kind: 'episode', itemId: session.itemId }), setPanel(null))} testId="sleep-episode">
                <Icon name={sleep?.kind === 'episode' ? 'check' : 'ring'} size={16} /> {session.next ? 'End of episode' : 'End of movie'}
              </Focusable>
            ) : null}
            {[15, 30, 60].map((m) => (
              <Focusable key={m} className={`vp-opt${sleep?.kind === 'timer' && sleep.minutes === m ? ' on' : ''}`} selected={sleep?.kind === 'timer' && sleep.minutes === m} onEnter={() => (setSleep({ kind: 'timer', minutes: m, endsAt: Date.now() + m * 60_000 }), setPanel(null))} testId={`sleep-${m}`}>
                <Icon name={sleep?.kind === 'timer' && sleep.minutes === m ? 'check' : 'ring'} size={16} /> {m} minutes
              </Focusable>
            ))}
          </div>
          <PanelFocus />
        </FocusSection>
      )}
      {panel === 'send' && (
        <FocusSection focusKey="PANEL" className="vp-panel glass glass-dark narrow" boundary={!strip} testId="send-panel">
          <div className="vp-panel-col">
            <h3>Play on</h3>
            {!devices && <p className="vp-note">Looking for devices…</p>}
            {devices?.filter((d) => !d.isSelf && d.supportsRemoteControl).map((d, i) => (
              <Focusable key={d.id} focusKey={i === 0 ? 'PANEL-first' : undefined} className="vp-opt" onEnter={() => handoff(d)} testId={`send-${d.id}`}>
                <Icon name="remote" size={16} /> {d.name}
                {d.lossless && <small className="vp-opt-note">lossless audio</small>}
              </Focusable>
            ))}
            {devices && devices.filter((d) => !d.isSelf && d.supportsRemoteControl).length === 0 && <p className="vp-note">No other players are signed in right now.</p>}
            <p className="vp-note">Playback continues on the other device from {formatClock(t)}.</p>
          </div>
          <PanelFocus fallback="VP-play" />
        </FocusSection>
      )}
      {panel === 'together' && (
        <FocusSection focusKey="PANEL" className="vp-panel glass glass-dark narrow" boundary={!strip} testId="together-panel">
          <div className="vp-panel-col">
            <h3>Watch party</h3>
            {group ? (
              <>
                <p className="vp-note" data-testid="together-group">
                  In “{group.name}” with {group.participants.join(', ')}. Pause, play and seek stay in sync.
                </p>
                {source.watchTogether().partyLink && (
                  <Focusable focusKey="PANEL-first" className="vp-opt" onEnter={() => void shareParty()} testId="together-link">
                    <Icon name="share" size={16} /> Copy invite link
                  </Focusable>
                )}
                {partyUrl && (
                  <p className="vp-note mono small" data-testid="together-link-url" style={{ wordBreak: 'break-all', userSelect: 'all' }}>
                    {partyUrl}
                  </p>
                )}
                <Focusable focusKey={source.watchTogether().partyLink ? undefined : 'PANEL-first'} className="vp-opt" onEnter={leaveGroup} testId="together-leave">
                  <Icon name="close" size={16} /> Leave
                </Focusable>
              </>
            ) : (
              <>
                <Focusable focusKey="PANEL-first" className="vp-opt" onEnter={() => joinGroup(null)} testId="together-create">
                  <Icon name="plus" size={16} /> Start a watch party
                </Focusable>
                {groups?.map((g) => (
                  <Focusable key={g.id} className="vp-opt" onEnter={() => joinGroup(g)} testId={`together-join-${g.id}`}>
                    <Icon name="share" size={16} /> Join {g.name} ({g.participants.length})
                  </Focusable>
                ))}
              </>
            )}
            <h3 className="vp-sub">With another home</h3>
            {party.status === 'off' ? (
              <Focusable className="vp-opt" onEnter={() => void startHomeParty()} testId="party-start">
                <Icon name="plus" size={16} /> Start a party across homes
              </Focusable>
            ) : (
              <>
                <p className="vp-note" data-testid="party-members">
                  {party.members.map((m) => m.name).join(', ')}. Everyone can play, pause and seek.
                </p>
                {shareLink && (
                  <p className="vp-note mono small" data-testid="party-link" style={{ wordBreak: 'break-all', userSelect: 'all' }}>
                    {shareLink}
                  </p>
                )}
                {isTvClient() && (party.code ?? partyCode) && (
                  <>
                    <PartyQr code={(party.code ?? partyCode)!} />
                    <p className="vp-note">Scan with a phone: it becomes the remote and the chat.</p>
                  </>
                )}
                <Focusable className="vp-opt" onEnter={() => nav('/together/pair')} testId="party-to-tv">
                  <Icon name="airplay" size={16} /> Watch on TV
                </Focusable>
                <Focusable className="vp-opt" onEnter={() => (partyHub.leave(), setPartyCode(null))} testId="party-leave">
                  <Icon name="close" size={16} /> Leave the party
                </Focusable>
              </>
            )}
          </div>
          <PanelFocus />
        </FocusSection>
      )}
      {panel === 'info' && (
        <FocusSection focusKey="PANEL" className="vp-panel glass glass-dark narrow" boundary={!strip} testId="info-panel">
          <div className="vp-panel-col">
            <h3>Quality</h3>
            {session.qualityPath ? (
              <>
                <p className="vp-qline" data-testid="quality-path">
                  {session.qualityPath.line}
                </p>
                <Focusable focusKey="PANEL-first" className="vp-opt" onEnter={() => setWhy(!why)} selected={why} testId="quality-why">
                  <Icon name="info" size={16} /> Why?
                </Focusable>
                {why && (
                  <ul className="vp-why" data-testid="quality-why-list">
                    {session.qualityPath.why.map((x) => (
                      <li key={x}>{x}</li>
                    ))}
                  </ul>
                )}
              </>
            ) : (
              <p>{session.quality}</p>
            )}
            {session.audioChoice && (
              <p className="vp-audio-choice" data-testid="audio-choice">
                Audio: {session.audioChoice.reason}
              </p>
            )}
            {avplayAvailable() && !session.live && !session.ephemeral && (
              <>
                <h3>Playback engine</h3>
                <Focusable className={`vp-opt${useAvPlay ? ' on' : ''}`} selected={useAvPlay} onEnter={() => !useAvPlay && switchEngine(true)} testId="engine-avplay">
                  <Icon name={useAvPlay ? 'check' : 'ring'} size={16} /> Samsung AVPlay (HDR10+, Atmos passthrough)
                </Focusable>
                <Focusable className={`vp-opt${!useAvPlay ? ' on' : ''}`} selected={!useAvPlay} onEnter={() => useAvPlay && switchEngine(false)} testId="engine-html5">
                  <Icon name={!useAvPlay ? 'check' : 'ring'} size={16} /> Web player
                </Focusable>
              </>
            )}
            <p className="mono vp-meta">
              {session.bitrateMbps ? `${session.bitrateMbps} Mbps` : session.quality}
              <br />
              {session.protocol === 'hls' ? 'HLS (hls.js / native)' : 'Direct file'}{useAvPlay ? ' · Samsung AVPlay' : ''} · source {session.mediaSourceId}
              <br />
              Session {session.playSessionId}
            </p>
          </div>
          <PanelFocus />
        </FocusSection>
      )}

      <Modal open={burnAsk !== null} onClose={() => setBurnAsk(null)} title="Show these subtitles?" focusKey="BURN">
        <div className="explainer" data-testid="burn-in-confirm">
          <p>These subtitles are pictures this player can’t draw itself. The server can paint them into the video, but the picture gets a little softer and HDR may turn off.</p>
          <div className="menu-list">
            <Focusable
              className="btn btn-primary btn-wide"
              focusKey="BURN-yes"
              testId="burn-in-yes"
              onEnter={async () => {
                const idx = burnAsk!;
                setBurnAsk(null);
                await swapSession({ audioIndex: audio, burn: idx }, (e) => toast(`Couldn’t switch to burned-in subtitles — ${e.message || 'try again'}`, 'err'));
              }}
            >
              Show them
            </Focusable>
            <Focusable className="btn btn-wide" onEnter={() => setBurnAsk(null)} testId="burn-in-no">
              Keep playing without them
            </Focusable>
          </div>
        </div>
        <ResumeFocus open={burnAsk !== null} k="BURN-yes" />
      </Modal>

      <Modal open={!!resumePrompt} onClose={() => resumePrompt?.resume()} title={session.title} focusKey="RESUME">
        <div className="menu-list" data-testid="resume-prompt">
          <Focusable className="btn btn-primary btn-wide" focusKey="RESUME-resume" onEnter={() => resumePrompt?.resume()} testId="resume-yes">
            <Icon name="play" size={18} /> Resume from {formatClock(resumePrompt?.at ?? 0)}
          </Focusable>
          <Focusable className="btn btn-wide" onEnter={() => resumePrompt?.restart()} testId="resume-restart">
            <Icon name="restart" size={18} /> Start from beginning
          </Focusable>
        </div>
        <ResumeFocus open={!!resumePrompt} />
      </Modal>

      <Modal
        open={stillWatching}
        onClose={() => {
          setStillWatching(false);
          leaveForGood();
        }}
        title="Still watching?"
        focusKey="STILL"
      >
        <div className="menu-list" data-testid="still-watching">
          <Focusable
            className="btn btn-primary btn-wide"
            focusKey="STILL-yes"
            onEnter={() => {
              autoplayStreak = 0;
              setStillWatching(false);
              playNext(false);
            }}
          >
            Continue watching
          </Focusable>
          <Focusable className="btn btn-wide" onEnter={() => (setStillWatching(false), leaveForGood())} testId="still-done">
            I’m done for now
          </Focusable>
        </div>
        <ResumeFocus open={stillWatching} k="STILL-yes" />
      </Modal>
      <PlayerFocus hidden={stillWatching || finale || !!resumePrompt || !!panel || countdown !== null || holdPaused} live={!!session.live} />
      {/* the chat minimized: a bubble with the unread count stays up even while the bar is hidden */}
      {partyOn && !party.remote && !mini && <PartyNotes />}
      {partyOn && !party.remote && !isTvClient() && !mini && partyPanelHidden && <PartyBubble onOpen={() => (setPartyPanelHidden(false), setPartyInviteFirst(false), setPartyFocus((n) => n + 1))} />}
      {partyPanel && (
        <PartyPanel
          onHide={() => setPartyPanelHidden(true)}
          focusTick={partyFocus}
          inviteFirst={partyInviteFirst}
          onWidth={setPartyW}
          popped={partyPopped}
          onPopped={setPartyPopped}
        />
      )}
    </div>
  );
}

/** a menu of the player is open: somebody is in it, so Skip intro and the Up Next card leave the ring there (the Android player does the same) */
const inMenu = () => !!document.querySelector('.vp-strip, .vp-panel, .vp-more-row');
function SkipButton({ segment, onSkip }: { segment: MediaSegment; onSkip: () => void }) {
  const label = segment.type === 'Intro' ? 'Skip Intro' : segment.type === 'Outro' ? 'Skip Credits' : segment.type === 'Recap' ? 'Skip Recap' : 'Skip Preview';
  useEffect(() => {
    // Apple-TV style: the skip button takes focus when it appears, but never out from under a key that was just pressed (nav/okPress.ts)
    const cancel = takeFocusWhenQuiet(() => void (inMenu() || setFocus('SKIP-btn')));
    return () => {
      cancel();
      // when the segment ends (or was skipped) hand focus back to the scrubber instead of losing it
      if (getCurrentFocusKey() === 'SKIP-btn') setTimeout(() => setFocus('SCRUBBER'), 0);
    };
  }, [segment.type]);
  return (
    <Focusable className="btn vp-skip glass" focusKey="SKIP-btn" onEnter={onSkip} testId="skip-segment">
      {label} <Icon name="chevronRight" size={18} />
    </Focusable>
  );
}

/** panels opened by focusing a strip tab keep focus on the tab (Down moves into the panel) */
let panelFromStrip = false;
function PanelFocus({ fallback }: { fallback?: string }) {
  useInitialFocus(panelFromStrip ? null : 'PANEL-first', []);
  useEffect(() => {
    if (!fallback || panelFromStrip) return; // opened by resting on a strip tab: the ring stays on the tab
    // panels whose first item arrives asynchronously (devices, cast) — re-try once content is in
    const id = setTimeout(() => (doesFocusableExist('PANEL-first') ? setFocus('PANEL-first') : undefined), 250);
    return () => clearTimeout(id);
  }, [fallback]);
  return null;
}
function FinaleFocus() {
  useInitialFocus('FINALE-done', []);
  return null;
}
function NextFocus() {
  // the Up Next card appears by itself: it takes the ring only when no key was just pressed (an OK meant for Pause must not start the next episode)
  useEffect(() => takeFocusWhenQuiet(() => void (!inMenu() && doesFocusableExist('NEXT-play') && setFocus('NEXT-play')), 0), []);
  return null;
}
function ResumeFocus({ open, k = 'RESUME-resume' }: { open: boolean; k?: string }) {
  useInitialFocus(open ? k : null, [open]);
  return null;
}
// the D-pad starts on the seek bar, live or not (a live channel can be rewound like a film: server/src/live/rewind.ts)
function PlayerFocus({ hidden, live }: { hidden: boolean; live: boolean }) {
  useInitialFocus(hidden ? null : 'SCRUBBER', [hidden, live]);
  return null;
}
