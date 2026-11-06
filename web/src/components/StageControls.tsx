// The Sports Watch stage's player chrome: one glass bar over the picture (play / pause, a live scrub bar with the DVR window, volume
// slider + mute, audio track, full screen) and a small always-visible sound badge. The stage plays WITH sound at the saved level; a browser
// that refuses audible autoplay gets a muted picture and a "Tap to unmute" prompt that any key, click or tap answers. Rules live in
// player/watchControls.ts (unit tested); the styles in styles/watch-controls.css.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../app/context';
import { sendClientLog } from '../app/crumbs';
import { Focusable, FocusSection } from '../nav/spatial';
import { Icon } from './Icon';
import { VolumeControl } from './Volume';
import type { HlsLike, PreviewSound } from './livePreviews';
import { audioVerdict, clamp, elementLevel, mediaKeyAction, mmss, readVolume, scrubWindow, setLevel, soundPlan, toggleMute, unmuteOnGesture, writeVolume, type Vol } from '../player/watchControls';
import '../styles/watch-controls.css';

type Media = { el: HTMLVideoElement; hls: HlsLike | null };
type Track = { index: number; label: string };

export type StageSoundApi = ReturnType<typeof useStageSound>;

/** everything the stage needs to play with sound: the PreviewVideo `sound` prop and the state the bar shows */
export function useStageSound(owner: string | null, active: boolean, onFull: () => void) {
  const { settings, setSettings } = useApp();
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const [vol, setVol] = useState<Vol>(() => readVolume(settings));
  const volRef = useRef(vol);
  volRef.current = vol;
  const [media, setMedia] = useState<Media | null>(null);
  const mediaRef = useRef<Media | null>(null);
  mediaRef.current = media;
  const [blocked, setBlocked] = useState(false);
  const blockedRef = useRef(blocked);
  blockedRef.current = blocked;
  const [gesture, setGesture] = useState(false);
  const [paused, setPaused] = useState(false);
  const [silent, setSilent] = useState(false);
  const [nonce, setNonce] = useState(0);
  const [clock, setClock] = useState({ t: 0, lo: 0, hi: 0 });
  const [tracks, setTracks] = useState<{ list: Track[]; cur: number }>({ list: [], cur: 0 });
  const [nudge, setNudge] = useState(0); // a tap / key keeps the bar up for a few seconds
  const profileSave = useRef<ReturnType<typeof setTimeout>>();
  const playedMs = useRef(0);
  const reported = useRef(false);

  const userMuted = vol.muted;
  const plan = soundPlan({ userMuted, autoplayBlocked: blocked, gesture });

  // the element follows the stored level (and the browser's mute until a gesture lifts it)
  useEffect(() => {
    if (!media) return;
    const l = elementLevel(vol);
    media.el.volume = l.volume;
    media.el.muted = plan.muted;
  }, [media, vol, plan.muted]);

  const change = useCallback(
    (next: Vol) => {
      setVol(next);
      writeVolume(next, (v) => {
        clearTimeout(profileSave.current);
        profileSave.current = setTimeout(() => setSettings({ ...settingsRef.current, playerVolume: v.v, playerMuted: v.muted }), 400);
      });
      // a person who moves the volume wants to hear it: the autoplay fallback's mute is lifted too
      if (!next.muted) setGesture(true);
    },
    [setSettings],
  );
  useEffect(() => () => clearTimeout(profileSave.current), []);

  // the first key / click / tap lifts the browser's mute (the gesture also satisfies the autoplay policy for this play())
  useEffect(() => {
    if (!active) return;
    const on = () => {
      const st = { userMuted: volRef.current.muted, autoplayBlocked: blockedRef.current, gesture: false };
      if (!unmuteOnGesture(st)) return;
      const m = mediaRef.current;
      if (m) {
        m.el.muted = false;
        m.el.volume = elementLevel(volRef.current).volume;
        void m.el.play().catch(() => undefined);
      }
      setGesture(true);
    };
    window.addEventListener('keydown', on, true);
    window.addEventListener('pointerdown', on, true);
    window.addEventListener('touchstart', on, true);
    return () => {
      window.removeEventListener('keydown', on, true);
      window.removeEventListener('pointerdown', on, true);
      window.removeEventListener('touchstart', on, true);
    };
  }, [active]);

  // element events -> state; a 500 ms clock for the scrub bar; the "no audio" watch
  useEffect(() => {
    if (!media) return;
    const { el } = media;
    const sync = () => setPaused(el.paused);
    sync();
    el.addEventListener('play', sync);
    el.addEventListener('pause', sync);
    playedMs.current = 0;
    reported.current = false;
    setSilent(false);
    let last = el.currentTime;
    const id = setInterval(() => {
      const s = el.seekable.length ? { lo: el.seekable.start(0), hi: el.seekable.end(el.seekable.length - 1) } : { lo: 0, hi: 0 };
      setClock((c) => (Math.abs(c.t - el.currentTime) < 0.2 && c.lo === s.lo && c.hi === s.hi ? c : { t: el.currentTime, ...s }));
      const moving = !el.paused && el.currentTime !== last && el.readyState >= 3;
      last = el.currentTime;
      if (moving) playedMs.current += 500;
      const audible = !el.muted && el.volume > 0;
      const native = (el as unknown as { audioTracks?: { length: number } }).audioTracks;
      const v = audioVerdict({
        playingMs: audible ? playedMs.current : 0,
        paused: el.paused,
        decodedBytes: (el as HTMLVideoElement & { webkitAudioDecodedByteCount?: number }).webkitAudioDecodedByteCount,
        nativeTracks: media.hls ? undefined : native?.length,
      });
      if (v === 'silent') {
        setSilent(true);
        if (!reported.current) {
          reported.current = true;
          sendClientLog('stage-no-audio', { channel: owner, t: Math.round(el.currentTime), decoded: (el as HTMLVideoElement & { webkitAudioDecodedByteCount?: number }).webkitAudioDecodedByteCount, tracks: media.hls?.audioTracks.length ?? native?.length, codecs: media.hls?.levels.map((l) => l.audioCodec).join(',') });
        }
      } else if (v === 'ok') setSilent(false);
      if (media.hls) {
        const list = media.hls.audioTracks.map((t, i) => ({ index: i, label: t.name || t.lang || `Track ${i + 1}` }));
        setTracks((cur) => (cur.list.length === list.length && cur.cur === media.hls!.audioTrack ? cur : { list, cur: media.hls!.audioTrack }));
      }
    }, 500);
    return () => {
      clearInterval(id);
      el.removeEventListener('play', sync);
      el.removeEventListener('pause', sync);
    };
  }, [media, owner]);

  const toggle = useCallback(() => {
    const m = mediaRef.current;
    if (!m) return;
    if (m.el.paused) void m.el.play().catch(() => undefined);
    else m.el.pause();
  }, []);
  const seekBy = useCallback((d: number) => {
    const m = mediaRef.current?.el;
    if (!m || !m.seekable.length) return;
    m.currentTime = Math.min(m.seekable.end(m.seekable.length - 1), Math.max(m.seekable.start(0), m.currentTime + d));
  }, []);
  const goLive = useCallback(() => {
    const m = mediaRef.current?.el;
    if (!m || !m.seekable.length) return;
    m.currentTime = m.seekable.end(m.seekable.length - 1);
    void m.play().catch(() => undefined);
  }, []);
  const nextAudio = useCallback(() => {
    const h = mediaRef.current?.hls;
    if (!h || h.audioTracks.length < 2) return;
    h.audioTrack = (h.audioTrack + 1) % h.audioTracks.length;
  }, []);
  const retry = useCallback(() => {
    setSilent(false);
    setNonce((n) => n + 1);
  }, []);

  // platform media keys (the D-pad's arrows are left to focus); only while the stage is on screen
  useEffect(() => {
    if (!active) return;
    const f = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || e.ctrlKey || e.metaKey || e.altKey) return;
      const a = mediaKeyAction(e);
      if (!a) return;
      e.preventDefault();
      setNudge((n) => n + 1);
      if (a === 'toggle') toggle();
      else if (a === 'mute') change(toggleMute(volRef.current));
      else if (a === 'volUp') change(setLevel(volRef.current, volRef.current.v + 5));
      else if (a === 'volDown') change(setLevel(volRef.current, volRef.current.v - 5));
      else if (a === 'back10') seekBy(-10);
      else if (a === 'fwd10') seekBy(10);
    };
    window.addEventListener('keydown', f);
    return () => window.removeEventListener('keydown', f);
  }, [active, toggle, change, seekBy]);

  const sound = useMemo<PreviewSound>(
    () => ({ level: elementLevel(readVolume(settingsRef.current)), dvr: true, onMedia: setMedia, onBlocked: () => setBlocked(true) }),
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );
  return { sound, vol, change, plan, paused, silent, nonce, clock, tracks, toggle, seekBy, goLive, nextAudio, retry, nudge, onFull, hasMedia: !!media, blocked };
}

const FullIcon = () => (
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
    <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
  </svg>
);

/** the bar. Always mounted (the sound badge is always visible); the glass bar shows on hover / focus / a recent key or tap / when something needs saying */
export function StageBar({ snd }: { snd: StageSoundApi }) {
  const [wake, setWake] = useState(false);
  const wakeT = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => {
    if (!snd.nudge) return;
    setWake(true);
    clearTimeout(wakeT.current);
    wakeT.current = setTimeout(() => setWake(false), 4000);
    return () => clearTimeout(wakeT.current);
  }, [snd.nudge]);
  // a tap / click on the picture raises the bar for a few seconds (touch has no hover)
  useEffect(() => {
    const pic = document.querySelector('[data-testid="stage-pic"]');
    if (!pic) return;
    const f = () => {
      setWake(true);
      clearTimeout(wakeT.current);
      wakeT.current = setTimeout(() => setWake(false), 4000);
    };
    pic.addEventListener('pointerdown', f);
    return () => pic.removeEventListener('pointerdown', f);
  }, []);
  const w = scrubWindow(snd.clock.hi > snd.clock.lo ? { start: snd.clock.lo, end: snd.clock.hi } : null, snd.clock.t);
  const shown = snd.vol.muted ? 0 : snd.vol.v;
  const state = snd.silent ? 'silent' : snd.plan.prompt ? 'tap' : snd.vol.muted ? 'muted' : 'on';
  const label = state === 'silent' ? 'No audio from this stream' : state === 'tap' ? 'Tap to unmute' : state === 'muted' ? 'Muted' : `${shown}%`;
  const needs = state === 'silent' || state === 'tap' || snd.paused;
  const seekTo = (frac: number) => {
    const el = document.querySelector<HTMLVideoElement>('video.lps-video[data-sound="1"]');
    if (el && w.span > 0) el.currentTime = snd.clock.lo + w.span * Math.min(1, Math.max(0, frac));
  };
  const hint = w.span > 0 ? (w.atLive ? 'LIVE' : `−${mmss(w.behind)}`) : 'LIVE';
  return (
    <>
      <button
        type="button"
        tabIndex={-1}
        className={`wc-badge wc-${state}`}
        data-testid="stage-sound-state"
        data-state={state}
        data-volume={shown}
        aria-label={state === 'tap' ? 'Tap to unmute' : label}
        onClick={() => (state === 'tap' ? snd.change({ v: snd.vol.v, muted: false }) : state === 'silent' ? snd.retry() : snd.change(toggleMute(snd.vol)))}
      >
        <Icon name={state === 'on' ? 'audio' : 'mute'} size={20} />
        <span>{label}</span>
      </button>
      {state === 'silent' && (
        <div className="wc-alert" role="alert" data-testid="stage-no-audio">
          <b>No audio from this stream</b>
          <FocusSection focusKey="STG-alert" className="wc-alert-row" row>
            <Focusable className="btn sm" onEnter={snd.retry} testId="stage-retry" label="Retry">Retry</Focusable>
            {snd.tracks.list.length > 1 && <Focusable className="btn sm" onEnter={snd.nextAudio} testId="stage-switch-audio" label="Switch audio">Switch audio</Focusable>}
          </FocusSection>
        </div>
      )}
      <div className={`wc-bar glass glass-dark${wake || needs ? ' wake' : ''}`} data-testid="stage-bar" role="group" aria-label="Stream controls">
        <FocusSection focusKey="STG-scrub" className="wc-scrubrow" row>
          <Focusable
            as="div"
            className="wc-scrub"
            role="slider"
            label="Position in the live window"
            testId="stage-scrub"
            extraProps={{ 'aria-valuemin': '0', 'aria-valuemax': String(Math.round(w.span)), 'aria-valuenow': String(Math.round(w.span - w.behind)), 'aria-valuetext': hint }}
            onEnter={snd.goLive}
            onArrow={(dir) => {
              if (dir === 'left') return snd.seekBy(-10), false;
              if (dir === 'right') return snd.seekBy(10), false;
              return true;
            }}
          >
            <span className="wc-track" onPointerDown={(e) => { const r = e.currentTarget.getBoundingClientRect(); if (r.width) seekTo((e.clientX - r.left) / r.width); }}>
              <span className="wc-fill" style={{ transform: `scaleX(${w.pos})` }} />
              <span className="wc-knob" style={{ left: `${w.pos * 100}%` }} />
            </span>
          </Focusable>
          <span className={`wc-live${w.atLive ? ' at' : ''}`} data-testid="stage-live-time">{hint}</span>
        </FocusSection>
        <FocusSection focusKey="STG-controls" className="wc-ctl" row>
          <Focusable className="btn btn-circle wc-btn" onEnter={snd.toggle} label={snd.paused ? 'Play' : 'Pause'} testId="stage-playpause">
            <Icon name={snd.paused ? 'play' : 'pause'} size={22} />
          </Focusable>
          <VolumeControl
            testId="stage-volume"
            value={snd.vol.v}
            muted={snd.vol.muted}
            slider
            keys="upDown"
            step={5}
            buttonTestId="stage-mute"
            className="wc-vol"
            onChange={(v) => snd.change(setLevel(snd.vol, clamp(v)))}
            onToggleMute={() => snd.change(toggleMute(snd.vol))}
          />
          {snd.tracks.list.length > 1 && (
            <Focusable className="btn wc-btn wc-audio" onEnter={snd.nextAudio} label={`Audio: ${snd.tracks.list[snd.tracks.cur]?.label ?? ''}. Press to switch`} testId="stage-audio">
              <Icon name="eq" size={20} /> <span>{snd.tracks.list[snd.tracks.cur]?.label ?? 'Audio'}</span>
            </Focusable>
          )}
          <span className="wc-spacer" />
          <Focusable className="btn btn-circle wc-btn" onEnter={snd.onFull} label="Full screen player: quality and captions" testId="stage-full">
            <FullIcon />
          </Focusable>
        </FocusSection>
      </div>
    </>
  );
}
