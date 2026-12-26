// The silent sport clip on the right of Sports → Leagues. One clip at a time, for the lit row's league (its sport's when it has none):
// it changes only after the row has stayed lit for DWELL_MS, then cross-fades in once its first frame plays, so scrolling past rows
// never strobes. Muted, no captions, at most 480p, buffer kept short. Nothing on phones, with reduced motion, or while the tab is hidden.
// Clips come from the BFF (server/src/sports/clips.ts); with scores hidden it only sends footage at least a day old.
import { useEffect, useRef, useState } from 'react';
import { useApp } from '../app/context';
import { tvEngine } from '../player/engineFacts';
import { attachStream } from '../player/hls';
import type { SportClip } from '../../../shared/sports';

export const DWELL_MS = 700;
const FADE_MS = 700;
/** clips per league for this page view (the BFF caches 30 min; a page view never asks twice) */
const cache = new Map<string, Promise<SportClip[]>>();

const wanted = () =>
  typeof window !== 'undefined' &&
  !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches &&
  !window.matchMedia?.('(max-width: 700px)').matches;

function Layer({ clip, onReady, shown }: { clip: SportClip; onReady: () => void; shown: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    // skip the opening seconds (title card) and loop from there
    const from = Math.min(8, (clip.duration ?? 30) * 0.15);
    const detach = attachStream(v, clip.hls, 'hls', {
      startSec: from,
      config: {
        capLevelToPlayerSize: true,
        maxBufferLength: 10,
        maxMaxBufferLength: 16,
        backBufferLength: 0,
        startLevel: 0,
        enableWebVTT: false,
      },
      onHls: (h, Ctor) => {
        h.subtitleDisplay = false;
        // a background picture never needs more than 480p
        h.on(Ctor.Events.MANIFEST_PARSED, (_e, d) => {
          let cap = -1;
          d.levels.forEach((l, i) => { if ((l.height || 0) <= 480) cap = i; });
          if (cap >= 0) h.autoLevelCapping = cap;
        });
      },
      onFatal: () => v.removeAttribute('src'),
    });
    const meta = () => {
      for (const t of Array.from(v.textTracks ?? [])) t.mode = 'disabled';
      if (v.currentTime < from - 1 && v.duration > from + 4) v.currentTime = from;
    };
    const ended = () => { v.currentTime = from; void v.play().catch(() => {}); };
    const vis = () => (document.hidden ? v.pause() : void v.play().catch(() => {}));
    v.addEventListener('loadedmetadata', meta);
    v.addEventListener('ended', ended);
    v.addEventListener('playing', onReady, { once: true });
    document.addEventListener('visibilitychange', vis);
    void v.play().catch(() => {});
    return () => {
      v.removeEventListener('loadedmetadata', meta);
      v.removeEventListener('ended', ended);
      v.removeEventListener('playing', onReady);
      document.removeEventListener('visibilitychange', vis);
      detach();
      v.removeAttribute('src');
      v.load();
    };
  }, [clip, onReady]);
  return <video ref={ref} className={`lr-vid${shown ? ' on' : ''}`} muted playsInline autoPlay preload="auto" disablePictureInPicture aria-hidden="true" tabIndex={-1} data-testid="lr-video" data-clip={clip.id} />;
}

export function SportReel({ league, settled }: { league: string | undefined; settled: boolean }) {
  const { source } = useApp();
  const [on] = useState(wanted);
  // the clip asked for (after the dwell), and the layers on screen: the newest fades in over the one before once it plays
  const [layers, setLayers] = useState<{ clip: SportClip; ready: boolean }[]>([]);
  const want = useRef<string | undefined>(undefined);
  // stable per clip, so a re-render never re-attaches a playing stream
  const readyFns = useRef(new Map<string, () => void>());
  const readyFor = (hls: string) => {
    let f = readyFns.current.get(hls);
    if (!f) {
      f = () => setLayers((ls) => ls.map((l) => (l.clip.hls === hls ? { ...l, ready: true } : l)));
      readyFns.current.set(hls, f);
    }
    return f;
  };
  useEffect(() => {
    if (!on || !league) return;
    want.current = league;
    const t = setTimeout(() => {
      const key = `${league}:${settled ? 1 : 0}`;
      if (!cache.has(key)) cache.set(key, source.getSportsClips(league, settled).catch(() => (cache.delete(key), [])));
      void cache.get(key)!.then((clips) => {
        if (want.current !== league) return;
        const clip = clips[0];
        setLayers((ls) => {
          const top = ls[ls.length - 1];
          if (!clip) return top ? [{ ...top, ready: false }] : []; // a league with no footage: the last clip fades away
          if (top?.clip.hls === clip.hls) return top.ready ? ls : [...ls.slice(0, -1), { ...top, ready: true }];
          // (a TV that plays one video at a time cuts: the clip before it would stop the new one, or be stopped by it)
          return [...(tvEngine() ? [] : ls.filter((l) => l.ready).slice(-1)), { clip, ready: false }];
        });
      });
    }, DWELL_MS);
    return () => clearTimeout(t);
  }, [league, settled, on, source]);
  // once the newest layer plays, the older ones go after the fade
  const top = layers[layers.length - 1];
  useEffect(() => {
    if (!top?.ready || layers.length < 2) return;
    const t = setTimeout(() => setLayers((ls) => ls.slice(-1)), FADE_MS + 50);
    return () => clearTimeout(t);
  }, [top?.ready, layers.length]);
  // a faded-out lone layer (no footage for this league) is removed after its fade
  useEffect(() => {
    if (layers.length !== 1 || layers[0]!.ready) return;
    const id = layers[0]!.clip.id;
    const t = setTimeout(() => setLayers((ls) => (ls.length === 1 && ls[0]!.clip.id === id && !ls[0]!.ready ? [] : ls)), FADE_MS + 1500);
    return () => clearTimeout(t);
  }, [layers]);
  if (!on) return null;
  return (
    <div className="lr-reel" aria-hidden="true" data-testid="lr-reel">
      {layers.map((l, i) => (
        <Layer
          key={l.clip.id + ':' + l.clip.hls}
          clip={l.clip}
          shown={l.ready && (i === layers.length - 1 || !layers[layers.length - 1]!.ready)}
          onReady={readyFor(l.clip.hls)}
        />
      ))}
      <i className="lr-reel-shade" />
    </div>
  );
}
