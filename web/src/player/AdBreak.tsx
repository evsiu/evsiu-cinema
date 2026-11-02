// A break of your own ads, laid over the player. `count` ads play one after the other (random picks from the ads folder);
// count 0 = keep going until the parent says `stop` (a live channel's own ad break: your ads stand in for it until it ends).
import { useEffect, useRef, useState } from 'react';
import type { AdInfo } from '../../../shared/types';
import { adClock, pickAds } from './ads';
import { frameRect, type AdGeo } from './adCover';

let lastShown: string | undefined;
/** ads are mastered far louder than a film or a channel (about -9 LUFS against -23): they play at under half level */
const AD_VOLUME = 0.4;

export function AdBreak({ ads, count, skippable, stop, until, kind, onDone, geo, main }: {
  ads: AdInfo[]; count: number; skippable: boolean; stop?: boolean;
  /** a live break's announced end (epoch ms) */ until?: number; kind?: 'pre' | 'mid' | 'live'; onDone: () => void;
  /** where the channel's own ad window is and which marks stay on top (null/undefined = the whole picture) */ geo?: AdGeo | null;
  /** the channel's picture, for drawing its marks back over our ad */ main?: HTMLVideoElement | null;
}) {
  const [queue, setQueue] = useState<AdInfo[]>(() => pickAds(ads, count || 1, lastShown));
  const [i, setI] = useState(0);
  const [left, setLeft] = useState(0);
  const [ms, setMs] = useState(0);
  const [muted, setMuted] = useState(false);
  const v = useRef<HTMLVideoElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const done = useRef(false);
  const finish = () => { if (!done.current) { done.current = true; onDone(); } };
  const cur = queue[i];
  const nextAd = queue[i + 1];
  // the next ad is fetched into the HTTP cache while this one plays (NOT a second <video>: a TV has few hardware decoders, and a
  // second element left the playing ad with sound and no picture)
  useEffect(() => { if (nextAd) void fetch(nextAd.url, { credentials: 'same-origin' }).then((r) => r.arrayBuffer()).catch(() => undefined); }, [nextAd?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!cur) finish(); }, [cur]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (stop) finish(); }, [stop]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = v.current;
    if (!el || !cur) return;
    lastShown = cur.id;
    setMs(0);
    el.currentTime = 0;
    el.volume = AD_VOLUME;
    void el.play().catch(() => { el.muted = true; setMuted(true); void el.play().catch(() => failed()); });
  }, [cur?.id, i]); // eslint-disable-line react-hooks/exhaustive-deps
  // an ad that cannot play (codec, 404) must not spin: a live break keeps appending ads, so after three failures in a row it gives up
  const errs = useRef(0);
  const failed = () => { errs.current++; if (errs.current >= 3) finish(); else next(); };
  const next = () => {
    if (count === 0) { setQueue((q) => [...q, ...pickAds(ads, 1, q[q.length - 1]?.id)]); setI((x) => x + 1); return; }
    if (i + 1 >= queue.length) finish();
    else setI(i + 1);
  };
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { if (!until) return; const id = setInterval(() => setNow(Date.now()), 500); return () => clearInterval(id); }, [until]);
  const total = count || undefined;
  const canSkip = skippable && ms >= 5000;
  // the remote: OK / Enter / Space / play skips an ad that may be skipped. The player's own keys wait while an ad is up and the
  // spatial navigation would take the press for a button behind the ad, so this listens first and keeps the press to itself.
  const skipRef = useRef(() => {});
  skipRef.current = () => { if (canSkip) next(); };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'MediaPlayPause' || e.key === 'MediaPlay' || e.key === 'Select') {
        e.preventDefault();
        e.stopImmediatePropagation();
        skipRef.current();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  // the ad window: the whole picture until the channel's own is known, then it settles into it (the frame around stays the channel's)
  const wrap = useRef<HTMLDivElement>(null);
  const [dim, setDim] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const read = () => setDim({ w: el.clientWidth, h: el.clientHeight });
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const fr = frameRect(dim.w, dim.h, main?.videoWidth ?? 0, main?.videoHeight ?? 0);
  const b = geo?.box ?? null;
  const rect = b
    ? { left: fr.x + b.x * fr.w, top: fr.y + b.y * fr.h, width: b.w * fr.w, height: b.h * fr.h }
    : { left: 0, top: 0, width: dim.w, height: dim.h };
  // a TV draws each <video> on its own hardware plane and has room for one that is visible: with the channel's picture still shown
  // the ad had sound and no picture. So on a TV the channel's picture is hidden for the length of the break (it keeps playing
  // underneath) and the ad takes the whole screen; the boxed window with the channel's own frame is for phones and computers.
  const tv = typeof document !== 'undefined' && document.documentElement.classList.contains('layout-tv');
  useEffect(() => {
    if (!tv || !main) return;
    const prev = main.style.visibility;
    main.style.visibility = 'hidden';
    return () => { main.style.visibility = prev; };
  }, [tv, main]);
  const boxed = !tv && !!b && dim.w > 0;
  return (
    <div ref={wrap} className={`ad-break${boxed ? ' boxed' : ''}`} data-testid="ad-break" data-boxed={boxed ? '1' : '0'} onClick={(e) => e.stopPropagation()}>
      <div ref={box} className="ad-stage" style={boxed ? rect : undefined}>
        {cur && (
          <video
            key={cur.id + i}
            ref={v}
            className="ad-video"
            src={cur.url}
            playsInline
            autoPlay
            muted={muted}
            onTimeUpdate={(e) => { const t = e.currentTarget; if (t.currentTime > 0) errs.current = 0; setLeft(Math.max(0, (t.duration || 0) - t.currentTime)); setMs(t.currentTime * 1000); }}
            onEnded={next}
            onError={failed}
            data-testid="ad-video"
          />
        )}
        <div className="ad-hud">
          <span className="ad-tag glass glass-dark" data-testid="ad-counter"><i className="ad-dot" />Ad{total ? ` ${i + 1} of ${total}` : ''} · {adClock(left)}</span>
          {muted && <button className="ad-btn glass glass-dark" onClick={() => { const el = v.current; if (el) { el.muted = false; setMuted(false); } }}>Sound on</button>}
          {canSkip && <button className="ad-btn ad-skip glass glass-dark" autoFocus onClick={next} data-testid="ad-skip">Skip ad</button>}
        </div>
        {!boxed && (
          <div className="ad-foot glass glass-dark" data-testid="ad-foot">
            {kind === 'live' ? (until ? `Back to live in ${adClock(Math.max(0, (until - now) / 1000))}` : 'Back to live when the break ends') : kind === 'pre' ? 'Your show starts right after' : 'Back to your show right after'}
          </div>
        )}
        <div className="ad-bar"><span style={{ width: `${v.current?.duration ? Math.min(100, (ms / 1000 / v.current.duration) * 100) : 0}%` }} /></div>
      </div>
      {boxed && main && (geo?.bugs ?? []).map((g, k) => <Bug key={k} g={g} fr={fr} main={main} />)}
    </div>
  );
}

/** a mark of the channel's (logo, tag) drawn live from its own picture on top of our ad, exactly where it is on air */
function Bug({ g, fr, main }: { g: { x: number; y: number; w: number; h: number }; fr: { x: number; y: number; w: number; h: number }; main: HTMLVideoElement }) {
  const c = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let raf = 0;
    let last = 0;
    const loop = (t: number) => {
      raf = requestAnimationFrame(loop);
      if (t - last < 66) return; // 15 fps is plenty for a logo
      last = t;
      const el = c.current;
      if (!el || main.readyState < 2) return;
      const vw = main.videoWidth;
      const vh = main.videoHeight;
      const sx = g.x * vw, sy = g.y * vh, sw = g.w * vw, sh = g.h * vh;
      if (el.width !== Math.round(sw) || el.height !== Math.round(sh)) { el.width = Math.max(1, Math.round(sw)); el.height = Math.max(1, Math.round(sh)); }
      try { el.getContext('2d')?.drawImage(main, sx, sy, sw, sh, 0, 0, el.width, el.height); } catch { /* unreadable picture: no marks */ }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [g.x, g.y, g.w, g.h, main]);
  return <canvas ref={c} className="ad-bug" style={{ left: fr.x + g.x * fr.w, top: fr.y + g.y * fr.h, width: g.w * fr.w, height: g.h * fr.h }} />;
}
