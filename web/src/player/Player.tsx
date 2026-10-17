import type Hls from 'hls.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { isPlayable } from '../../../shared/availability';
import { audioEffectsAvailable } from '../../../shared/quality/caps';

import { activeSegment, formatClock, progressReportDue, trickplayTile } from '../../../shared/resume';
import type { Lane, MediaSegment, PlaybackSession, PrepareEvent, RemoteDevice, TitleDetail, WarmInfo, WatchGroup } from '../../../shared/types';
import { attachAss, attachPgs, type Dispose } from './subs';
import { useApp } from '../app/context';
import { Icon } from '../components/Icon';
import { Art, CoonleyRing, Modal } from '../components/ui';
import { getTitleCached, invalidateTitles } from '../data/prefetch';
import { doesFocusableExist, Focusable, FocusSection, getCurrentFocusKey, setFocus, useBackHandler, useInitialFocus } from '../nav/spatial';
import { applyAudioFx } from './audioFx';
import { PrepareView } from './PrepareView';
import { isChannelKey, LiveBar, useZap } from './LiveBar';
import { fastLoad, preloadHls } from './warmup';

// consecutive autoplayed episodes, for "Still watching?"
let autoplayStreak = 0;

type Phase = 'loading' | 'preparing' | 'measuring' | 'smart' | 'buffering' | 'resume' | 'playing' | 'error';

const w = window as unknown as Record<string, unknown>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const mmss = (sec: number) => formatClock(Math.max(0, Math.round(sec)));

export default function PlayerPage() {
  const { id } = useParams();
  const [qs] = useSearchParams();
  const episodeId = qs.get('episode') ?? undefined;
  const restart = qs.get('restart') === '1';
  const extra = qs.get('extra') ?? (qs.get('event') ? 'event' : qs.get('channel') ? 'live' : undefined);
  const { source, settings } = useApp();
  const lane: Lane = (qs.get('lane') as Lane | null) ?? settings.defaultLane ?? 'now';
  const nav = useNavigate();
  const [phase, setPhase] = useState<Phase>('loading');
  const [title, setTitle] = useState<TitleDetail | null>(null);
  const [session, setSession] = useState<PlaybackSession | null>(null);
  const [error, setError] = useState('');
  const [events, setEvents] = useState<PrepareEvent[]>([]);
  const [warm, setWarm] = useState<WarmInfo | null>(null);
  const [bufferLeft, setBufferLeft] = useState(0);
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);

  const afterStart = useCallback((s: PlaybackSession) => {
    setSession(s);
    setPhase(s.startSec > 5 && !restart && !s.ephemeral ? 'resume' : 'playing');
  }, [restart]);

  /**
   * Start a play. Big files wait for the server's measurement of how fast the file is arriving (warming through the
   * NAS cache) instead of guessing; a visible "Checking…" step covers it. Then: play now, offer a head start (the
   * countdown follows bytes actually cached on the NAS), or offer the choice between waiting and lower quality.
   */
  const begin = useCallback(
    async (opts: { maxBitrateMbps?: number; skipSmart?: boolean } = {}) => {
      try {
        const fast = fastLoad();
        // hls.js (Chrome/Edge only) loads while /api/play runs, not after it
        if (fast) preloadHls();
        const rClient = await source.clientLinkMbps().catch(() => null);
        const s = await source.startPlayback(id!, { episodeId, startSec: restart ? 0 : undefined, extra: extra === 'event' || extra === 'live' ? undefined : extra, lane, maxBitrateMbps: opts.maxBitrateMbps, rClientMbps: rClient ?? undefined });
        // a file that is local to the NAS (or a play already capped below the line) has nothing to plan
        if (s.ephemeral || !s.warm || opts.skipSmart || (fast && s.warm.local)) return afterStart(s);
        setSession(s);
        let rc = rClient;
        // a big file and no idea of this device's link: one small probe (≤ 1 s), in parallel with the server measuring
        if (rc === null && (s.bitrateMbps ?? 0) > 25) void source.clientLinkMbps({ probe: true }).then((v) => (rc = v)).catch(() => null);
        const t0 = Date.now();
        let shown = false;
        for (;;) {
          if (!alive.current) return;
          const st = await source.warmStatus(s.warm.id, rc ?? undefined);
          w.__evsiuWarm = st;
          if (st.plan) {
            w.__evsiuSmart = st.plan;
            if (st.plan.mode === 'now' || st.ready) return afterStart(s);
            setWarm(st);
            setPhase('smart');
            return;
          }
          if (!shown && Date.now() - t0 > 250) {
            shown = true;
            setPhase('measuring');
          }
          // no measurement after 8 s (e.g. NzbDav slow to respond): play; the NAS keeps warming in the background
          if (Date.now() - t0 > 8000) return afterStart(s);
          await sleep(100);
        }
      } catch (e) {
        setError((e as Error).message);
        setPhase('error');
      }
    },
    [source, id, episodeId, restart, extra, lane, afterStart],
  );

  useEffect(() => {
    let cancel: (() => void) | undefined;
    let alive = true;
    setPhase('loading');
    setEvents([]);
    setWarm(null);
    (async () => {
      if (extra) return begin();
      try {
        const kind = id!.startsWith('s-') || id!.includes('-tv-') ? 'show' : 'movie';
        const readyIn = (t: TitleDetail) => {
          const ep = episodeId ? t.seasons?.flatMap((s) => s.episodes).find((e) => e.id === episodeId) : t.seasons?.flatMap((s) => s.episodes).find((e) => e.id === t.nextEpisodeId);
          const laneInfo = t.lanes?.find((l) => l.lane === lane);
          return { ep, ready: (lane === 'best' && laneInfo ? isPlayable(laneInfo.availability) : isPlayable(t.availability)) && (!ep || ep.availability.state === 'ready') };
        };
        // the prefetched copy is good enough to start a Ready title instantly; anything else is re-read, because a
        // background pre-warm may have finished since the title page was opened
        let t = await getTitleCached(source, kind, id!);
        if (!readyIn(t).ready) t = await source.getTitle(kind, id!);
        if (!alive) return;
        setTitle(t);
        const { ep, ready } = readyIn(t);
        if (ready) return begin();
        setPhase('preparing');
        cancel = source.prepare(t, (e) => {
          if (!alive) return;
          setEvents((xs) => (xs.some((x) => x.step === e.step && x.progress === e.progress) ? xs : [...xs, e]));
          if (e.step === 'ready') {
            invalidateTitles();
            setTimeout(() => alive && begin(), 400);
          }
          if (e.step === 'failed') {
            setError(e.message);
            setPhase('error');
          }
        }, { episodeId: ep?.id, season: ep?.season, lane });
      } catch (e) {
        setError((e as Error).message);
        setPhase('error');
      }
    })();
    return () => {
      alive = false;
      cancel?.();
      // progress / availability changed while we were here: the title page must not show its prefetched copy
      invalidateTitles();
    };
  }, [id, episodeId, extra, lane]); // eslint-disable-line react-hooks/exhaustive-deps

  // full-quality head start: follow the bytes the NAS has cached (ingest-limited), or wait it out on this device's own
  // buffer (client-limited) — re-planned on every poll as the measured rate and the probed VBR change
  useEffect(() => {
    if (phase !== 'buffering' || !session?.warm) return;
    let stop = false;
    const scale = (source as unknown as { timeScale?: number }).timeScale ?? 1;
    const clientWaitEnds = warm?.plan?.bottleneck === 'client' ? Date.now() + (warm.plan.waitSec * 1000) / scale : 0;
    (async () => {
      while (!stop) {
        const st = await source.warmStatus(session.warm!.id).catch(() => null);
        if (stop) return;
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

  const back = () => nav(-1);
  useBackHandler(() => back(), phase !== 'playing');
  // while the NAS measures how fast the file arrives, the <video> element already opens the stream (header, first
  // cluster, decoder init) behind the scenes; the same element then just starts playing
  const prebufferEarly = fastLoad() && session?.protocol === 'direct';

  return (
    <div className="player-page" data-testid="player" data-phase={phase} data-lane={lane}>
      {phase === 'loading' && (
        <div className="player-center">
          <CoonleyRing progress={0.25} size={72} label="Loading" />
        </div>
      )}
      {phase === 'preparing' && title && <PrepareView title={title} events={events} onLeave={back} />}
      {phase === 'measuring' && (
        <div className="player-center" data-testid="smart-measuring">
          <CoonleyRing progress={0.4} size={72} label="Checking" />
          <p className="smart-sub">Checking how fast this file is arriving at the NAS…</p>
        </div>
      )}
      {(phase === 'smart' || phase === 'buffering') && warm?.plan && session && (
        <div className="player-center smart-start" data-testid="smart-start" data-mode={warm.plan.mode} data-bottleneck={warm.plan.bottleneck}>
          {title?.backdrop && <Art image={title.backdrop} className="smart-bg" w={960} />}
          <div className="smart-card glass glass-dark">
            <span className="kicker">
              {lane === 'best' ? 'Best quality' : 'Play now'} · {session.bitrateMbps} Mbps average
              {warm.plan.probedShare > 0 ? ` · bitrate of the next ${Math.round(warm.plan.probedShare * 100)} % measured` : ''}
            </span>
            <h2>{phase === 'buffering' ? `Starting in ${mmss(bufferLeft)}` : warm.plan.bottleneck === 'client' ? 'This device’s connection is slower than the film’s busiest scenes' : 'The film is still arriving at your NAS'}</h2>
            <p className="smart-sub" data-testid="smart-detail">
              {warm.plan.bottleneck === 'ingest'
                ? `Arriving from Usenet at ${Math.round(warm.ingestMbps ?? warm.plan.R)} Mbps. ${phase === 'buffering' ? `${Math.round(warm.warmedBytes / 1e6)} of ${Math.round(warm.plan.headBytes / 1e6)} MB cached on the NAS.` : 'A head start keeps it from pausing later.'}`
                : `Measured ${Math.round(warm.plan.R)} Mbps to this device.`}
              {warm.plan.reason ? ` ${warm.plan.reason}` : ''}
            </p>
            {phase === 'smart' ? (
              <FocusSection focusKey="SMART" className="smart-actions" row>
                <Focusable className="btn btn-primary" focusKey="SMART-full" testId="smart-full" onEnter={() => (setBufferLeft(warm.etaSec ?? warm.plan!.waitSec), setPhase('buffering'))}>
                  <Icon name="play" size={18} /> Start in {mmss(warm.etaSec ?? warm.plan.waitSec)} at full quality
                </Focusable>
                <Focusable
                  className="btn"
                  testId="smart-lower"
                  onEnter={() => {
                    void source.reportPlayback(session, session.startSec, 'stop').catch(() => {});
                    setWarm(null);
                    setPhase('loading');
                    void begin({ maxBitrateMbps: warm.plan!.fallbackMbps, skipSmart: true });
                  }}
                >
                  Play now at lower quality ({warm.plan.fallbackMbps} Mbps)
                </Focusable>
                <SmartFocus />
              </FocusSection>
            ) : (
              <FocusSection focusKey="SMART" className="smart-actions" row>
                <CoonleyRing progress={warm.plan.headBytes ? Math.min(1, warm.warmedBytes / warm.plan.headBytes) : 1 - bufferLeft / Math.max(1, warm.plan.waitSec)} size={48} label="Buffering" />
                <Focusable className="btn" focusKey="SMART-full" testId="smart-now-anyway" onEnter={() => afterStart(session)}>
                  Start now anyway
                </Focusable>
                <SmartFocus />
              </FocusSection>
            )}
          </div>
        </div>
      )}
      {phase === 'error' && (
        <div className="player-center player-error" role="alert">
          <span className="avail avail-unavailable">
            <span className="avail-mark" />
            <span className="avail-word">Can’t play this right now</span>
          </span>
          <p>{error}</p>
          <FocusSection focusKey="ERR">
            <Focusable className="btn btn-primary" focusKey="ERR-back" onEnter={back}>
              Back
            </Focusable>
          </FocusSection>
          <ErrFocus />
        </div>
      )}
      {(phase === 'resume' || phase === 'playing' || phase === 'buffering' || (prebufferEarly && (phase === 'loading' || phase === 'measuring'))) && session && (
        <div className={phase === 'resume' || phase === 'playing' ? 'vp-wrap' : 'vp-prebuffer'}>
          <VideoPlayer
            key={session.playSessionId}
            session={session}
            title={title}
            paused={phase !== 'playing'}
            onExit={back}
            onSession={setSession}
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

function ErrFocus() {
  useInitialFocus('ERR-back', []);
  return null;
}
function SmartFocus() {
  useInitialFocus('SMART-full', []);
  return null;
}

type Panel = 'tracks' | 'subs' | 'audio' | 'episodes' | 'speed' | 'info' | 'audiofx' | 'sleep' | 'cast' | 'chapters' | 'send' | 'together';

/** Apple's player tab strip (swipe / press Down): each tab opens its panel below the strip */
const STRIP: { id: string; label: string; panel: Panel }[] = [
  { id: 'info', label: 'Info', panel: 'info' },
  { id: 'insight', label: 'InSight', panel: 'cast' },
  { id: 'episodes', label: 'Episodes', panel: 'episodes' },
  { id: 'subs', label: 'Subtitles', panel: 'subs' },
  { id: 'audio', label: 'Audio', panel: 'audio' },
];
type Sleep = null | { kind: 'episode' } | { kind: 'timer'; endsAt: number; minutes: number };

interface VPProps {
  session: PlaybackSession;
  title: TitleDetail | null;
  paused: boolean;
  onExit: () => void;
  onSession: (s: PlaybackSession) => void;
  resumePrompt?: { at: number; resume: () => void; restart: () => void };
}

function VideoPlayer({ session, title, paused: holdPaused, onExit, onSession, resumePrompt }: VPProps) {
  const { source, settings, toast } = useApp();
  const nav = useNavigate();
  const video = useRef<HTMLVideoElement>(null);
  const hls = useRef<Hls | null>(null);
  const lastReport = useRef<number | null>(null);
  const started = useRef(false);
  const [t, setT] = useState(session.startSec);
  const [dur, setDur] = useState(session.durationSec);
  const [playing, setPlaying] = useState(false);
  const [controls, setControls] = useState(true);
  const [panel, setPanel] = useState<null | Panel>(null);
  const [strip, setStrip] = useState(false);
  const [scrub, setScrub] = useState<number | null>(null);
  const [sub, setSub] = useState<number>(() => session.subtitleTracks.find((s) => s.language === settings.defaultSubtitleLang)?.index ?? -1);
  // the track the BFF chose (best this device plays, in the profile's language) — Jellyfin's default track otherwise
  const [audio, setAudio] = useState<number>(session.audioChoice?.index ?? session.audioTracks.find((a) => a.isDefault)?.index ?? session.audioTracks[0]?.index ?? 0);
  const [rate, setRate] = useState(1);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [stillWatching, setStillWatching] = useState(false);
  const [why, setWhy] = useState(false);
  const [fx, setFx] = useState({ dialogue: false, night: false });
  const [sleep, setSleep] = useState<Sleep>(null);
  const [devices, setDevices] = useState<RemoteDevice[] | null>(null);
  const [groups, setGroups] = useState<WatchGroup[] | null>(null);
  const [group, setGroup] = useState<WatchGroup | null>(null);
  const [wdts, setWdts] = useState(false);
  const [burnAsk, setBurnAsk] = useState<number | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout>>();
  const dismissedNext = useRef(false);
  const prewarmedNext = useRef(false);
  const remoteEcho = useRef(0);
  const caps = source.caps();
  const decision = session.qualityPath?.decision ?? (session.protocol === 'hls' ? 'transcode' : 'direct');
  const fxAvail = audioEffectsAvailable(caps, session.audioOut?.codec ?? session.audioTracks.find((a) => a.index === audio)?.codec, decision);

  // ---- attach media: direct play first; hls.js only when the browser can't play HLS natively ----
  useEffect(() => {
    const v = video.current!;
    let destroyed = false;
    const start = () => {
      if (session.startSec) v.currentTime = session.startSec;
    };
    if (session.protocol === 'hls' && !v.canPlayType('application/vnd.apple.mpegurl')) {
      // the single-file demo never streams HLS; the constant check lets the bundler drop hls.js from it
      (import.meta.env.VITE_DEMO === '1' ? Promise.reject(new Error('no HLS in demo')) : import('hls.js')).then(({ default: HlsCtor }) => {
        if (destroyed) return;
        if (!HlsCtor.isSupported()) {
          v.src = session.url;
          return;
        }
        // Jellyfin serves a single rendition, so there is no ABR ladder to tune. Buffers are sized for what a browser
        // or TV can actually hold (MSE quota ≈ 150 MB, less on Tizen): ~60 s ahead, ≤ 120 MB. The long head start for
        // a slow line lives on the NAS (server-side warming), not here.
        const h = new HlsCtor({
          startPosition: session.startSec || -1,
          maxBufferLength: 60,
          maxMaxBufferLength: 60,
          maxBufferSize: 120 * 1000 * 1000,
          backBufferLength: 20,
        });
        hls.current = h;
        h.loadSource(session.url);
        h.attachMedia(v);
        w.__evsiuHls = { maxBufferLength: h.config.maxBufferLength, maxBufferSize: h.config.maxBufferSize };
      });
    } else {
      v.src = session.url;
      v.addEventListener('loadedmetadata', start, { once: true });
    }
    w.__evsiuPlayer = { video: v, session };
    return () => {
      destroyed = true;
      hls.current?.destroy();
      hls.current = null;
    };
  }, [session]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- play / hold for resume prompt or pre-buffer ----
  useEffect(() => {
    const v = video.current!;
    if (holdPaused) v.pause();
    else v.play().catch(() => setPlaying(false));
  }, [holdPaused]);

  // ---- subtitles: WebVTT as <track>; ASS/SSA via libass (wasm); PGS on a canvas — never burned in unless chosen ----
  useEffect(() => {
    const v = video.current!;
    for (let i = 0; i < v.textTracks.length; i++) {
      const tt = v.textTracks[i];
      tt.mode = tt.id === `sub-${sub}` ? 'showing' : 'disabled';
    }
    const t = session.subtitleTracks.find((x) => x.index === sub);
    if (!t?.url || (t.format !== 'pgs' && t.format !== 'ass')) return;
    let dispose: Dispose | undefined;
    let stop = false;
    (t.format === 'pgs' ? attachPgs(v, t.url) : attachAss(v, t.url))
      .then((d) => (stop ? d() : (dispose = d)))
      .catch((e: Error) => toast(`Couldn’t show these subtitles: ${e.message}`));
    return () => {
      stop = true;
      dispose?.();
    };
  }, [sub, session]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (video.current) video.current.playbackRate = rate;
  }, [rate]);

  // ---- Enhance Dialogue / Reduce Loud Sounds ----
  useEffect(() => {
    if (!video.current || !fxAvail.ok) return;
    if (!applyAudioFx(video.current, fx) && (fx.dialogue || fx.night)) toast('Audio effects aren’t available in this browser');
  }, [fx, fxAvail.ok]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- progress reporting: start, every 10 s, pause, stop ----
  const report = useCallback(
    (ev: 'start' | 'progress' | 'pause' | 'stop') => {
      const v = video.current;
      if (!v) return;
      lastReport.current = Date.now();
      void source.reportPlayback(session, v.currentTime, ev).catch(() => {});
    },
    [source, session],
  );
  useEffect(() => () => report('stop'), [report]);

  const showControls = useCallback(() => {
    setControls(true);
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => {
      if (video.current && !video.current.paused) setControls(false);
    }, 4000);
  }, []);

  const zap = useZap(session.live);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const wasHidden = !document.querySelector('.vp.show');
      showControls();
      const v = video.current;
      if (!v) return;
      // live TV: channel up / down
      const z = session.live ? isChannelKey(e) : 0;
      if (z) {
        e.preventDefault();
        zap(z);
        return;
      }
      if (e.key === 'ArrowDown' && !document.querySelector('.vp-panel, .vp-strip, .modal') && (wasHidden || document.querySelector('.vp-buttons [data-focused="true"]'))) {
        e.preventDefault();
        setStrip(true);
        setTimeout(() => setFocus('STRIP-info'), 30);
        return;
      }
      if (e.key === ' ' || e.key === 'MediaPlayPause' || e.keyCode === 10252) {
        e.preventDefault();
        v.paused ? v.play() : v.pause();
      } else if (e.keyCode === 415) v.play();
      else if (e.keyCode === 19) v.pause();
      else if (e.keyCode === 417) v.currentTime = Math.min(dur, v.currentTime + 30);
      else if (e.keyCode === 412) v.currentTime = Math.max(0, v.currentTime - 30);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointermove', showControls);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointermove', showControls);
    };
  }, [showControls, dur, session.live, zap]);

  useBackHandler(() => {
    if (strip) {
      setStrip(false);
      setPanel(null);
      setTimeout(() => setFocus('VP-play'), 30);
      return;
    }
    if (panel) return setPanel(null);
    report('stop');
    onExit();
  });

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
  const nearEnd = session.next && (outro ? t >= outro.startSec : dur - t < 15);

  // ---- pre-warm the next episode at 50 % (only matters when it isn't on the NAS yet) ----
  useEffect(() => {
    if (prewarmedNext.current || !session.next || !dur || t / dur < 0.5) return;
    prewarmedNext.current = true;
    const ep = title?.seasons?.flatMap((s) => s.episodes).find((e) => e.id === session.next!.episodeId);
    if (title && ep && ep.availability.state !== 'ready') source.prewarm(title, 'next-episode', { episodeId: ep.id, season: ep.season });
  }, [t, dur, session.next, title, source]);

  // ---- sleep timer ----
  useEffect(() => {
    w.__evsiuSleep = sleep;
    if (!sleep || sleep.kind !== 'timer') return;
    const ms = sleep.endsAt - Date.now();
    const id = setTimeout(() => {
      video.current?.pause();
      setSleep(null);
      toast('Sleep timer: paused');
    }, Math.max(0, ms));
    return () => clearTimeout(id);
  }, [sleep, toast]);

  // ---- next episode autoplay countdown ----
  useEffect(() => {
    if (!nearEnd || !settings.autoplayNext || dismissedNext.current || countdown !== null || sleep?.kind === 'episode') return;
    setCountdown(10);
  }, [nearEnd, settings.autoplayNext, countdown, sleep]);
  useEffect(() => {
    if (countdown === null) return;
    if (countdown <= 0) {
      playNext(true);
      return;
    }
    const id = setTimeout(() => setCountdown((c) => (c === null ? null : c - 1)), 1000);
    return () => clearTimeout(id);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Watch Together (SyncPlay) ----
  useEffect(() => {
    if (!group) return;
    const wt = source.watchTogether();
    const unsub = wt.subscribe((e) => {
      const v = video.current;
      if (!v) return;
      if (e.type !== 'group') remoteEcho.current = Date.now();
      if (e.type === 'pause') v.pause();
      else if (e.type === 'unpause') void v.play().catch(() => {});
      else if (e.type === 'seek' && e.positionSec !== undefined) v.currentTime = e.positionSec;
      else if (e.type === 'group' && e.group) setGroup(e.group);
      if (e.from && e.type !== 'group') toast(`${e.from} ${e.type === 'pause' ? 'paused' : e.type === 'unpause' ? 'resumed' : 'skipped'}`);
    });
    return unsub;
  }, [group?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const groupSend = (kind: 'pause' | 'unpause' | 'seek', pos?: number) => {
    if (!group || Date.now() - remoteEcho.current < 400) return;
    const wt = source.watchTogether();
    void (kind === 'pause' ? wt.pause() : kind === 'unpause' ? wt.unpause() : wt.seek(pos ?? 0)).catch(() => {});
  };

  const playNext = (auto: boolean) => {
    if (!session.next) return;
    if (auto) autoplayStreak++;
    else autoplayStreak = 0;
    if (auto && autoplayStreak >= settings.stillWatchingAfter) {
      video.current?.pause();
      setCountdown(null);
      setStillWatching(true);
      return;
    }
    report('stop');
    nav(`/play/${encodeURIComponent(session.next.titleId)}?episode=${encodeURIComponent(session.next.episodeId)}${session.lane ? `&lane=${session.lane}` : ''}`, { replace: true });
  };

  const seekTo = (s: number) => {
    const v = video.current;
    if (!v) return;
    v.currentTime = Math.max(0, Math.min(dur - 0.5, s));
    setT(v.currentTime);
    groupSend('seek', v.currentTime);
  };

  // "What did they say?": back 10 s with subtitles on for 15 s, then back to how it was
  const wdtsTimer = useRef<ReturnType<typeof setTimeout>>();
  const whatDidTheySay = () => {
    seekTo((video.current?.currentTime ?? 0) - 10);
    const pick = session.subtitleTracks.find((s) => s.language === (settings.defaultSubtitleLang || 'en') && s.url) ?? session.subtitleTracks.find((s) => s.url);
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

  const switchAudio = async (index: number) => {
    setAudio(index);
    const h = hls.current;
    if (h && h.audioTracks.length > 1) {
      h.audioTrack = Math.max(0, session.audioTracks.findIndex((a) => a.index === index));
      return;
    }
    // Jellyfin: different audio stream = new PlaybackInfo/stream URL at the current position
    if (source.mode === 'live') {
      const pos = video.current?.currentTime ?? 0;
      const s = await source.startPlayback(session.titleId, { episodeId: session.itemId !== session.titleId ? session.itemId : undefined, startSec: pos, audioIndex: index, lane: session.lane });
      onSession({ ...s, startSec: pos });
    }
  };

  const openPanel = (p: Panel, force = false) => {
    if (!force) panelFromStrip = false;
    setPanel(force ? p : panel === p ? null : p);
    if (p === 'send' && !devices) void source.remoteDevices().then(setDevices).catch(() => setDevices([]));
    if (p === 'together' && !groups) void source.watchTogether().list().then(setGroups).catch(() => setGroups([]));
  };

  const pipOk = typeof document !== 'undefined' && (document as Document & { pictureInPictureEnabled?: boolean }).pictureInPictureEnabled;
  const togglePip = async () => {
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await video.current?.requestPictureInPicture();
    } catch {
      toast('Picture in Picture isn’t available right now');
    }
  };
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

  const handoff = async (d: RemoteDevice) => {
    const pos = video.current?.currentTime ?? 0;
    try {
      await source.handoff(d.id, session.titleId, { episodeId: session.itemId !== session.titleId ? session.itemId : undefined, startSec: pos, lane: session.lane });
      video.current?.pause();
      setPanel(null);
      toast(`Playing on ${d.name} from ${formatClock(pos)}`);
    } catch (e) {
      toast(`Couldn’t reach ${d.name}: ${(e as Error).message}`);
    }
  };

  const joinGroup = async (g: WatchGroup | null) => {
    const wt = source.watchTogether();
    try {
      const joined = g ? await wt.join(g.id) : await wt.create(`${session.title} watch party`);
      if (!g) await wt.setQueue(session.itemId, video.current?.currentTime ?? 0);
      setGroup(joined);
      toast(g ? `Joined ${joined.name}` : 'Watch party started — others can join from their player');
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const tp = session.trickplay;
  const scrubPos = scrub ?? t;
  const tile = tp ? trickplayTile(scrubPos, tp) : null;
  const pct = dur ? (scrubPos / dur) * 100 : 0;
  const chapterNow = [...session.chapters].reverse().find((c) => c.startSec <= scrubPos);
  const sleepLabel = !sleep ? 'Off' : sleep.kind === 'episode' ? 'End of episode' : `${sleep.minutes} min`;

  return (
    <div className={`vp${controls || !playing || panel || strip ? ' show' : ''}${strip ? ' strip-open' : ''}${session.live ? ' is-live' : ''}`} onClick={showControls} data-testid="video-player">
      <video
        ref={video}
        className={`vp-video subs-${settings.subtitleSize} subs-${settings.subtitleStyle}`}
        playsInline
        crossOrigin="anonymous"
        preload="auto"
        loop={!!session.live}
        data-testid="video"
        onTimeUpdate={(e) => {
          const v = e.currentTarget;
          setT(v.currentTime);
          if (started.current && !v.paused && progressReportDue(lastReport.current, Date.now(), 10)) report('progress');
        }}
        onDurationChange={(e) => isFinite(e.currentTarget.duration) && setDur(e.currentTarget.duration)}
        onPlay={() => {
          setPlaying(true);
          showControls();
          groupSend('unpause');
          if (!started.current) {
            started.current = true;
            w.__evsiuFirstFrame = performance.now();
            report('start');
          }
        }}
        onPause={() => {
          setPlaying(false);
          setControls(true);
          groupSend('pause');
          if (started.current) report('pause');
        }}
        onEnded={() => {
          report('stop');
          if (sleep?.kind === 'episode') {
            setSleep(null);
            return onExit();
          }
          if (session.next && settings.autoplayNext) playNext(true);
          else onExit();
        }}
      >
        {session.subtitleTracks
          .filter((s) => s.url && (s.format ?? 'vtt') === 'vtt')
          .map((s) => (
            <track key={s.index} id={`sub-${s.index}`} kind="subtitles" src={s.url} srcLang={s.language} label={s.label} />
          ))}
      </video>

      {session.live && <LiveBar live={session.live} onZap={zap} />}
      <div className="vp-top">
        <button className="vp-back glass glass-dark" onClick={() => (report('stop'), onExit())} aria-label="Back">
          <Icon name="back" size={22} />
        </button>
        <div className="vp-titles">
          <span className="vp-title">{session.title}</span>
          {session.subtitle && <span className="vp-sub">{session.subtitle}</span>}
          {session.qualityPath && (
            <span className="vp-qpath mono" data-testid="quality-path-top">
              {session.lane === 'best' ? 'Best quality · ' : ''}
              {session.qualityPath.line}
            </span>
          )}
        </div>
        {session.qualityPath?.offer === 'request-4k' && (
          <button className="vp-offer glass glass-dark" data-testid="request-4k" onClick={() => nav(`/play/${encodeURIComponent(session.titleId)}?lane=now`, { replace: true })}>
            {session.qualityPath.warning} · <b>Play the 4K version</b>
          </button>
        )}
        <div className="vp-status">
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
        </div>
      </div>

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

      {segment && segment.type !== 'Commercial' && !resumePrompt && (
        <FocusSection focusKey="SKIP" className="vp-skip-wrap">
          <SkipButton segment={segment} onSkip={() => seekTo(segment.endSec)} />
        </FocusSection>
      )}

      {countdown !== null && session.next && (
        <FocusSection focusKey="NEXT" className="vp-next glass glass-dark" testId="next-card">
          <Art image={session.next.still} className="vp-next-art" w={320} />
          <div className="vp-next-meta">
            <span className="kicker">Next episode in {countdown}s</span>
            <span className="vp-next-title">{session.next.label}</span>
            <div className="vp-next-actions">
              <Focusable className="btn btn-primary" focusKey="NEXT-play" onEnter={() => playNext(false)} testId="next-play">
                <Icon name="play" size={18} /> Play now
              </Focusable>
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

      <div className="vp-bottom glass glass-dark">
        <div className="vp-ttl">
          <span className="vp-ttl-title">{session.title}</span>
          {session.subtitle && <span className="vp-ttl-sub">{session.subtitle}</span>}
        </div>
        <FocusSection focusKey="SCRUB" className="vp-scrub-row" row>
          <Focusable
            as="div"
            focusKey="SCRUBBER"
            className="vp-scrubber"
            label={`Seek bar, ${formatClock(t)} of ${formatClock(dur)}. Left and right to seek.`}
            testId="scrubber"
            onEnter={() => {
              if (scrub !== null) {
                seekTo(scrub);
                setScrub(null);
              } else {
                const v = video.current!;
                v.paused ? v.play() : v.pause();
              }
            }}
            onArrow={(dir) => {
              if (dir === 'left' || dir === 'right') {
                const base = scrub ?? video.current?.currentTime ?? 0;
                const next = Math.max(0, Math.min(dur - 0.5, base + (dir === 'right' ? 10 : -10)));
                setScrub(next);
                clearTimeout(w.__scrubT as ReturnType<typeof setTimeout>);
                w.__scrubT = setTimeout(() => {
                  seekTo(next);
                  setScrub(null);
                }, 700);
                return false;
              }
              return true;
            }}
          >
            <div
              className="vp-track"
              onPointerDown={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                const s = ((e.clientX - r.left) / r.width) * dur;
                setScrub(s);
                const move = (ev: PointerEvent) => setScrub(Math.max(0, Math.min(dur, ((ev.clientX - r.left) / r.width) * dur)));
                const up = (ev: PointerEvent) => {
                  window.removeEventListener('pointermove', move);
                  window.removeEventListener('pointerup', up);
                  seekTo(Math.max(0, Math.min(dur, ((ev.clientX - r.left) / r.width) * dur)));
                  setScrub(null);
                };
                window.addEventListener('pointermove', move);
                window.addEventListener('pointerup', up);
              }}
            >
              {session.segments.map((s) => (
                <span key={s.type + s.startSec} className={`vp-seg seg-${s.type.toLowerCase()}`} style={{ left: `${(s.startSec / dur) * 100}%`, width: `${((s.endSec - s.startSec) / dur) * 100}%` }} />
              ))}
              {session.chapters.map((c) => (
                <span key={c.startSec} className="vp-chapter" style={{ left: `${(c.startSec / dur) * 100}%` }} title={c.name} />
              ))}
              <span className="vp-fill" style={{ transform: `scaleX(${dur ? t / dur : 0})` }} />
              <span className="vp-head" style={{ left: `${pct}%` }} />
              {scrub !== null && tp && tile && (
                <span className="vp-trick" style={{ left: `${pct}%` }} data-testid="trickplay">
                  <span
                    className="vp-trick-img"
                    style={{
                      width: tp.width,
                      height: tp.height,
                      backgroundImage: `url("${tp.urlTemplate.replace('{index}', String(tile.sheet))}")`,
                      backgroundPosition: `-${tile.col * tp.width}px -${tile.row * tp.height}px`,
                      backgroundSize: `${tp.tileCols * tp.width}px ${tp.tileRows * tp.height}px`,
                    }}
                  />
                  <span className="vp-trick-time">{formatClock(scrub)}</span>
                </span>
              )}
            </div>
          </Focusable>
        </FocusSection>
        <div className="vp-times">
          <span data-testid="time-current">{formatClock(scrubPos)}</span>
          <span className="vp-chapter-name">{chapterNow?.name}</span>
          <span>−{formatClock(Math.max(0, dur - scrubPos))}</span>
        </div>
        <FocusSection focusKey="VP-BTNS" className="vp-buttons" row>
          <Focusable className="vp-btn" focusKey="VP-play" label={playing ? 'Pause' : 'Play'} onEnter={() => (video.current!.paused ? video.current!.play() : video.current!.pause())} testId="vp-playpause">
            <Icon name={playing ? 'pause' : 'play'} size={24} />
          </Focusable>
          <Focusable className="vp-btn" label="Back 10 seconds" onEnter={() => seekTo((video.current?.currentTime ?? 0) - 10)} testId="vp-back10">
            <Icon name="back10" size={24} />
          </Focusable>
          <Focusable className="vp-btn" label="Forward 10 seconds" onEnter={() => seekTo((video.current?.currentTime ?? 0) + 10)} testId="vp-fwd10">
            <Icon name="fwd10" size={24} />
          </Focusable>
          <Focusable className="vp-btn" label="What did they say? Back 10 seconds with subtitles" onEnter={whatDidTheySay} testId="vp-wdts">
            <Icon name="rewindSub" size={24} />
          </Focusable>
          <span className="vp-spacer" />
          {session.next && (
            <Focusable className="vp-btn" label="Next episode" onEnter={() => playNext(false)} testId="vp-next">
              <Icon name="next" size={22} />
            </Focusable>
          )}
          <Focusable className="vp-btn" label="Audio and subtitles" onEnter={() => openPanel('tracks')} testId="vp-tracks">
            <Icon name="subtitles" size={24} />
          </Focusable>
          <Focusable className="vp-btn" label="Dialogue and loudness" onEnter={() => openPanel('audiofx')} testId="vp-audiofx">
            <Icon name="audio" size={24} />
          </Focusable>
          {session.chapters.length > 0 && (
            <Focusable className="vp-btn" label="Chapters" onEnter={() => openPanel('chapters')} testId="vp-chapters">
              <Icon name="list" size={24} />
            </Focusable>
          )}
          <Focusable className="vp-btn" label="Who’s on screen" onEnter={() => openPanel('cast')} testId="vp-cast">
            <Icon name="people" size={24} />
          </Focusable>
          <Focusable className="vp-btn" label="Playback speed" onEnter={() => openPanel('speed')} testId="vp-speed">
            <Icon name="speed" size={24} />
          </Focusable>
          <Focusable className={`vp-btn${sleep ? ' on' : ''}`} label={`Sleep timer: ${sleepLabel}`} onEnter={() => openPanel('sleep')} testId="vp-sleep">
            <Icon name="moon" size={22} />
          </Focusable>
          {pipOk && (
            <Focusable className="vp-btn" label="Picture in Picture" onEnter={togglePip} testId="vp-pip">
              <Icon name="pip" size={24} />
            </Focusable>
          )}
          {airplayOk && (
            <Focusable className="vp-btn" label="AirPlay or cast" onEnter={castTo} testId="vp-airplay">
              <Icon name="airplay" size={24} />
            </Focusable>
          )}
          {!session.ephemeral && (
            <Focusable className="vp-btn" label="Send to another device" onEnter={() => openPanel('send')} testId="vp-send">
              <Icon name="remote" size={24} />
            </Focusable>
          )}
          {!session.ephemeral && (
            <Focusable className={`vp-btn${group ? ' on' : ''}`} label="Watch together" onEnter={() => openPanel('together')} testId="vp-together">
              <Icon name="share" size={22} />
            </Focusable>
          )}
          <Focusable className="vp-btn" label="Stream info" onEnter={() => openPanel('info')} testId="vp-info">
            <Icon name="info" size={24} />
          </Focusable>
        </FocusSection>
      </div>

      {(panel === 'subs' || panel === 'audio') && (
        <FocusSection focusKey="PANEL" className="vp-panel glass glass-dark narrow" boundary={!strip} testId={`${panel}-panel`}>
          {panel === 'audio' ? (
            <div className="vp-panel-col">
              <h3>Audio</h3>
              {session.audioTracks.map((a, i) => (
                <Focusable key={a.index} focusKey={i === 0 ? 'PANEL-first' : undefined} className={`vp-opt${audio === a.index ? ' on' : ''}`} onEnter={() => switchAudio(a.index)} selected={audio === a.index}>
                  <Icon name={audio === a.index ? 'check' : 'ring'} size={16} /> {a.label}
                </Focusable>
              ))}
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
            <div className="vp-panel-col">
              <h3>Subtitles</h3>
              <Focusable focusKey="PANEL-first" className={`vp-opt${sub === -1 ? ' on' : ''}`} onEnter={() => setSub(-1)} selected={sub === -1}>
                <Icon name={sub === -1 ? 'check' : 'ring'} size={16} /> Off
              </Focusable>
              {session.subtitleTracks.map((st) => (
                <Focusable key={st.index} className={`vp-opt${sub === st.index ? ' on' : ''}`} onEnter={() => (st.format === 'burn-in' ? setBurnAsk(st.index) : setSub(st.index))} selected={sub === st.index}>
                  <Icon name={sub === st.index ? 'check' : 'ring'} size={16} /> {st.label}
                  {st.format === 'burn-in' && <small className="vp-opt-note warn">burns into the picture</small>}
                </Focusable>
              ))}
            </div>
          )}
          <PanelFocus />
        </FocusSection>
      )}
      {panel === 'episodes' && (
        <FocusSection focusKey="PANEL" className="vp-panel glass glass-dark wide" boundary={!strip} testId="episodes-panel">
          <div className="vp-panel-col vp-scroll">
            <h3>Episodes</h3>
            <div className="vp-episodes">
              {(title?.seasons?.find((x) => x.episodes.some((e) => e.id === session.itemId))?.episodes ?? title?.seasons?.[0]?.episodes ?? []).map((e, i) => (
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
            {session.audioTracks.map((a, i) => (
              <Focusable key={a.index} focusKey={i === 0 ? 'PANEL-first' : undefined} className={`vp-opt${audio === a.index ? ' on' : ''}`} onEnter={() => switchAudio(a.index)} selected={audio === a.index}>
                <Icon name={audio === a.index ? 'check' : 'ring'} size={16} /> {a.label}
              </Focusable>
            ))}
          </div>
          <div className="vp-panel-col">
            <h3>Subtitles</h3>
            <Focusable className={`vp-opt${sub === -1 ? ' on' : ''}`} onEnter={() => setSub(-1)} selected={sub === -1} testId="sub-off">
              <Icon name={sub === -1 ? 'check' : 'ring'} size={16} /> Off
            </Focusable>
            {session.subtitleTracks.map((s) => (
              <Focusable
                key={s.index}
                className={`vp-opt${sub === s.index ? ' on' : ''}`}
                onEnter={() => (s.format === 'burn-in' ? setBurnAsk(s.index) : setSub(s.index))}
                selected={sub === s.index}
                testId={`sub-${s.language}${s.format && s.format !== 'vtt' ? `-${s.format}` : ''}`}
              >
                <Icon name={sub === s.index ? 'check' : 'ring'} size={16} /> {s.label}
                {s.format === 'burn-in' && <small className="vp-opt-note warn">burns into the picture</small>}
              </Focusable>
            ))}
          </div>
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
      {panel === 'speed' && (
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
              <Focusable className={`vp-opt${sleep?.kind === 'episode' ? ' on' : ''}`} selected={sleep?.kind === 'episode'} onEnter={() => (setSleep({ kind: 'episode' }), setPanel(null))} testId="sleep-episode">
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
            <h3>Send to</h3>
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
            <h3>Watch together</h3>
            {group ? (
              <>
                <p className="vp-note" data-testid="together-group">
                  In “{group.name}” with {group.participants.join(', ')}. Pause, play and seek stay in sync.
                </p>
                <Focusable focusKey="PANEL-first" className="vp-opt" onEnter={() => (void source.watchTogether().leave(), setGroup(null), setPanel(null))} testId="together-leave">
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
                {session.qualityPath.offer === 'request-4k' && (
                  <Focusable className="vp-opt" onEnter={() => nav(`/play/${encodeURIComponent(session.titleId)}?lane=now`, { replace: true })} testId="request-4k-panel">
                    <Icon name="play" size={16} /> Play the 4K version instead (requests it if it isn’t on the NAS)
                  </Focusable>
                )}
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
            <p className="mono vp-meta">
              {session.lane === 'best' ? 'Best quality lane' : 'Play now lane'} · {session.bitrateMbps ? `${session.bitrateMbps} Mbps` : session.quality}
              <br />
              {session.protocol === 'hls' ? 'HLS (hls.js / native)' : 'Direct file'} · source {session.mediaSourceId}
              <br />
              Session {session.playSessionId}
            </p>
            <Focusable className="vp-opt" focusKey={session.qualityPath ? undefined : 'PANEL-first'} onEnter={() => setPanel(null)}>
              Close
            </Focusable>
          </div>
          <PanelFocus />
        </FocusSection>
      )}

      <Modal open={burnAsk !== null} onClose={() => setBurnAsk(null)} title="Burn these subtitles in?" focusKey="BURN">
        <div className="explainer" data-testid="burn-in-confirm">
          <p>This is an image subtitle format the player can’t draw itself. Showing it means the NAS re-encodes the whole video with the subtitles painted in: more NAS load, lower picture quality, and HDR may be tone-mapped to SDR.</p>
          <div className="menu-list">
            <Focusable
              className="btn btn-primary btn-wide"
              focusKey="BURN-yes"
              testId="burn-in-yes"
              onEnter={async () => {
                const idx = burnAsk!;
                setBurnAsk(null);
                const pos = video.current?.currentTime ?? 0;
                const s2 = await source.startPlayback(session.titleId, { episodeId: session.itemId !== session.titleId ? session.itemId : undefined, startSec: pos, subtitleIndex: idx, burnInSubtitles: true, lane: session.lane });
                onSession({ ...s2, startSec: pos });
              }}
            >
              Burn in and re-encode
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
          onExit();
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
          <Focusable className="btn btn-wide" onEnter={() => onExit()}>
            I’m done for now
          </Focusable>
        </div>
        <ResumeFocus open={stillWatching} k="STILL-yes" />
      </Modal>
      <PlayerFocus hidden={!!resumePrompt || !!panel || countdown !== null || holdPaused} />
    </div>
  );
}

function SkipButton({ segment, onSkip }: { segment: MediaSegment; onSkip: () => void }) {
  const label = segment.type === 'Intro' ? 'Skip Intro' : segment.type === 'Outro' ? 'Skip Credits' : segment.type === 'Recap' ? 'Skip Recap' : 'Skip Preview';
  useEffect(() => {
    // Apple-TV style: the skip button takes focus when it appears
    const id = setTimeout(() => setFocus('SKIP-btn'), 50);
    return () => {
      clearTimeout(id);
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
    if (!fallback) return;
    // panels whose first item arrives asynchronously (devices, cast) — re-try once content is in
    const id = setTimeout(() => (doesFocusableExist('PANEL-first') ? setFocus('PANEL-first') : undefined), 250);
    return () => clearTimeout(id);
  }, [fallback]);
  return null;
}
function NextFocus() {
  useInitialFocus('NEXT-play', []);
  return null;
}
function ResumeFocus({ open, k = 'RESUME-resume' }: { open: boolean; k?: string }) {
  useInitialFocus(open ? k : null, [open]);
  return null;
}
function PlayerFocus({ hidden }: { hidden: boolean }) {
  useInitialFocus(hidden ? null : 'SCRUBBER', [hidden]);
  return null;
}
