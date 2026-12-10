// The title page's Trailer button and its "Teasers, Clips & More" shelf for a YouTube (TMDB) video: a full-screen overlay.
// The BFF serves the whole video as one MP4 (/api/yt/:key, the preview muxer's sharpest rung this screen shows smoothly),
// played by the app's own <video>: the YouTube embed shows no picture in the Fire TV web view and caps quality elsewhere.
// When the server can't serve it (mock data, yt-dlp off, a failed resolve) a browser falls back to the privacy-enhanced
// youtube-nocookie embed. A Jellyfin local trailer plays in the app's player instead: /play/:id?extra=trailer.
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icon';
import { useApp } from '../app/context';
import { isTvLayout } from '../app/layout';
import { youtubeEmbedUrl } from '../../../shared/links';
import { noteVp9Failed, previewWant, vp9DecodeFailed } from './previewQuality';
import { Focusable, FocusSection, getCurrentFocusKey, setFocus, useBackHandler, useInitialFocus } from '../nav/spatial';

/** a TV (D-pad, no pointer): its own play bar instead of the browser's controls */
const tvView = (): boolean =>
  typeof document !== 'undefined' && (isTvLayout() || document.documentElement.classList.contains('native-tv') || /AFT\w|evsiuCinemaTV/.test(navigator.userAgent));
/** a web view where the YouTube embed can't show a picture (Fire TV / Android TV app) */
const noEmbed = (): boolean =>
  typeof document !== 'undefined' && (document.documentElement.classList.contains('native-tv') || /AFT\w|evsiuCinemaTV|; wv\)/.test(navigator.userAgent));

type Mode = { kind: 'loading' } | { kind: 'video'; url: string; codec?: string } | { kind: 'frame' } | { kind: 'none' };

const clock = (s: number): string => {
  if (!Number.isFinite(s) || s < 0) s = 0;
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
};

export function TrailerOverlay({ ytKey, title, onClose }: { ytKey: string; title: string; onClose: () => void }) {
  const { source } = useApp();
  const tv = tvView();
  const [mode, setMode] = useState<Mode>({ kind: 'loading' });
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState({ at: 0, dur: 0 });
  const [bar, setBar] = useState(true);
  const video = useRef<HTMLVideoElement>(null);
  const hideAt = useRef<number | undefined>(undefined);
  const vp9Off = useRef(false);

  useBackHandler(onClose);
  useInitialFocus(tv && mode.kind === 'video' ? 'TRAILER-play' : 'TRAILER-close', [mode.kind]);
  useEffect(() => {
    const before = getCurrentFocusKey();
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
      window.clearTimeout(hideAt.current);
      setTimeout(() => before && document.querySelector(`[data-fk="${before}"]`) && setFocus(before), 30);
    };
  }, []);

  const resolve = useCallback(async () => {
    const fallback = (): Mode => (noEmbed() ? { kind: 'none' } : { kind: 'frame' });
    if (!source.getVideoStatus) return setMode(fallback());
    const want = await previewWant('full');
    const st = await source.getVideoStatus(ytKey, { need: want.need, vp9: vp9Off.current ? 0 : want.vp9 });
    setMode(st?.ready && st.url ? { kind: 'video', url: st.url, codec: st.codec } : fallback());
  }, [source, ytKey]);
  useEffect(() => {
    let live = true;
    resolve().catch(() => live && setMode(noEmbed() ? { kind: 'none' } : { kind: 'frame' }));
    return () => {
      live = false;
    };
  }, [resolve]);

  // TV: the play bar shows on any key and while paused, and fades 4 s after the last key
  const wake = useCallback(() => {
    setBar(true);
    window.clearTimeout(hideAt.current);
    hideAt.current = window.setTimeout(() => !video.current?.paused && setBar(false), 4000);
  }, []);
  useEffect(() => {
    if (!tv || mode.kind !== 'video') return;
    window.addEventListener('keydown', wake, true);
    wake();
    return () => window.removeEventListener('keydown', wake, true);
  }, [tv, mode.kind, wake]);

  const toggle = (): void => {
    const v = video.current;
    if (!v) return;
    if (v.paused) void v.play().catch(() => undefined);
    else v.pause();
  };
  const seekBy = (d: number): void => {
    const v = video.current;
    if (v) v.currentTime = Math.max(0, Math.min((v.duration || 0) - 0.5, v.currentTime + d));
  };
  // While the server is still muxing, the video comes as one stream without byte ranges, so a jump past what has
  // arrived can't be fetched. The mux runs several times faster than real time and then sits in the server's RAM
  // with ranges, so reopen the same URL there and land on the asked time.
  const pendingSeek = useRef<number | null>(null);
  const reopened = useRef(0);
  const onSeeking = (): void => {
    const v = video.current;
    if (!v || mode.kind !== 'video' || pendingSeek.current !== null) return;
    const t = v.currentTime;
    for (let i = 0; i < v.seekable.length; i++) if (t >= v.seekable.start(i) && t <= v.seekable.end(i)) return;
    for (let i = 0; i < v.buffered.length; i++) if (t >= v.buffered.start(i) && t <= v.buffered.end(i)) return;
    pendingSeek.current = t;
    reopened.current += 1;
    const wasPaused = v.paused;
    v.src = `${mode.url}&n=${reopened.current}`;
    v.addEventListener(
      'loadedmetadata',
      () => {
        if (pendingSeek.current !== null) v.currentTime = pendingSeek.current;
        pendingSeek.current = null;
        if (!wasPaused) void v.play().catch(() => undefined);
      },
      { once: true },
    );
  };
  const onError = (): void => {
    // a VP9 copy that failed: H.264 for this video (and for good on this device when it was the decoder, not the network)
    if (mode.kind === 'video' && mode.codec === 'vp09' && !vp9Off.current) {
      if (vp9DecodeFailed(video.current)) noteVp9Failed();
      vp9Off.current = true;
      setMode({ kind: 'loading' });
      void resolve();
      return;
    }
    setMode(noEmbed() ? { kind: 'none' } : { kind: 'frame' });
  };

  const label = `${title} — trailer`;
  // on <body>: the title page's own layers (its transformed reveal) would otherwise trap it under the TV top bar
  return createPortal(
    <div className={`trailer-overlay${tv ? ' tv' : ''}${bar || !playing ? '' : ' quiet'}`} role="dialog" aria-modal="true" aria-label={label} data-testid="trailer-overlay">
      {mode.kind === 'video' && (
        <video
          ref={video}
          className="trailer-frame trailer-video"
          src={mode.url}
          autoPlay
          playsInline
          controls={!tv}
          preload="auto"
          aria-label={label}
          data-testid="trailer-video"
          data-codec={mode.codec}
          onPlay={() => setPlaying(true)}
          onPause={() => {
            setPlaying(false);
            setBar(true);
          }}
          onTimeUpdate={(e) => setTime({ at: e.currentTarget.currentTime, dur: e.currentTarget.duration || 0 })}
          onSeeking={onSeeking}
          onEnded={onClose}
          onError={onError}
        />
      )}
      {mode.kind === 'frame' && (
        <iframe
          className="trailer-frame"
          src={youtubeEmbedUrl(ytKey)}
          title={label}
          allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
          data-testid="trailer-frame"
        />
      )}
      {mode.kind === 'none' && (
        <p className="trailer-none" data-testid="trailer-none">
          This video can&rsquo;t play right now.
        </p>
      )}
      {tv && mode.kind === 'video' ? (
        <FocusSection focusKey="TRAILER" className="trailer-tvbar" row boundary>
          <div className="trailer-time" aria-hidden="true">
            <span>{clock(time.at)}</span>
            <span className="trailer-track">
              <span style={{ transform: `scaleX(${time.dur ? Math.min(1, time.at / time.dur) : 0})` }} />
            </span>
            <span>{clock(time.dur)}</span>
          </div>
          <div className="trailer-keys">
            <Focusable focusKey="TRAILER-back" className="btn btn-icon" onEnter={() => seekBy(-10)} label="Back 10 seconds" testId="trailer-back">
              <Icon name="back10" size={22} />
            </Focusable>
            <Focusable focusKey="TRAILER-play" className="btn btn-icon" onEnter={toggle} label={playing ? 'Pause' : 'Play'} testId="trailer-play">
              <Icon name={playing ? 'pause' : 'play'} size={22} />
            </Focusable>
            <Focusable focusKey="TRAILER-fwd" className="btn btn-icon" onEnter={() => seekBy(10)} label="Forward 10 seconds" testId="trailer-fwd">
              <Icon name="fwd10" size={22} />
            </Focusable>
            <Focusable focusKey="TRAILER-close" className="btn btn-pill trailer-close" onEnter={onClose} label="Close trailer" testId="trailer-close">
              <Icon name="close" size={20} /> Close
            </Focusable>
          </div>
        </FocusSection>
      ) : (
        <FocusSection focusKey="TRAILER" className="trailer-bar" row boundary>
          <Focusable focusKey="TRAILER-close" className="btn btn-pill trailer-close" onEnter={onClose} label="Close trailer" testId="trailer-close">
            <Icon name="close" size={20} /> Close
          </Focusable>
        </FocusSection>
      )}
    </div>,
    document.body,
  );
}
