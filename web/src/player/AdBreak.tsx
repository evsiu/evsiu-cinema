// A break of your own ads, laid over the player. A film or episode gets `count` ads (Settings > Ads per break; random picks, skippable).
// A live channel's own break (`endless`) keeps playing ads back to back, each a random pick that is never the one before it, until the
// parent says `stop` (the real break ended). When the channel says how long its break runs (`until`), each ad is picked to FIT in the time
// left (ads.ts pickFit), and a gap too short for any ad holds the last frame with "Back to live in 0:0x": the channel's own ad never shows
// through and the return cuts nothing. A break that ends early (or has no length) still wins: the ad in the air fades out over the channel.
import { useEffect, useRef, useState } from 'react';
import type { AdInfo } from '../../../shared/types';
import { adClock, pickAds, pickFit } from './ads';
import { frameRect, type AdGeo } from './adCover';
import { SportsAdChrome } from './SportsAdChrome';
import { chromeScript, classifyBreak, layoutFor, pickVariant, type BannerVariant, type Layout } from '../../../shared/sports-ads';
import { LBAR_MIN_ASPECT, layoutSportsAd } from '../../../shared/sports-ad-layout';
import { isTvLayout } from '../app/layout';
import '../styles/ads.css';

/** the ad that played last, across breaks: the next break never opens with it (a folder with one ad repeats it) */
let lastShown: string | undefined;
/** the banner style shown last (sports ads), also across breaks */
let lastVariant: BannerVariant | undefined;
/** the cut at the end of a live break: the picture and sound of the channel are back at once, the ad fades out over them */
const FADE_MS = 250;
/** ads are mastered far louder than a film or a channel (about -9 LUFS against -23): they play at under half level */
const AD_VOLUME = 0.4;
/** how much of the next ad is fetched ahead while one plays */
const PREFETCH_BYTES = 4 * 1024 * 1024;

export function AdBreak({ ads, endless, skippable, stop, until, kind, onEnd, onDone, geo, main, sports, announcedSec, level = 1, count = 1 }: {
  ads: AdInfo[]; /** keep playing ads until `stop` (a live channel's break) */ endless: boolean; skippable: boolean; stop?: boolean;
  /** a live break's announced end (epoch ms) */ until?: number; kind?: 'pre' | 'mid' | 'live';
  /** the break is over (the last ad ended, was skipped, or `stop` came): the parent hands the channel back now */ onEnd: () => void;
  /** the overlay may go (after the fade-out) */ onDone: () => void;
  /** where the channel's own ad window is and which marks stay on top (null/undefined = the whole picture) */ geo?: AdGeo | null;
  /** the channel's picture, for drawing its marks back over our ad */ main?: HTMLVideoElement | null;
  /** a sports channel's break: broadcast-style parts (corner icon, lower-third, banner, L-bar squeeze-back, stinger) over the ads */ sports?: boolean;
  /** the channel's announced length (s) when the break began; picks timeout-class or break-class formats */ announcedSec?: number;
  /** the player's own volume (0 = muted): an ad follows it instead of playing at a fixed level over a turned-down film */ level?: number;
  /** a film's or episode's break: how many ads play back to back (1-3) */ count?: number;
}) {
  // (a live break holds the NEXT ad too, so it can be fetched into the cache while this one plays)
  // (a live break with a known length picks only ads that fit; the one queued after it fits in what it leaves)
  const [queue, setQueue] = useState<AdInfo[]>(() => {
    if (!endless) return pickAds(ads, Math.max(1, Math.min(3, Math.round(count))), lastShown);
    const a = pickFit(ads, announcedSec, lastShown);
    const b = a ? pickFit(ads, announcedSec !== undefined && a.durSec ? announcedSec - a.durSec : undefined, a.id) : undefined;
    return a ? (b ? [a, b] : [a]) : [];
  });
  /** the live break's time left (s) right now, when the channel says how long it runs */
  const leftNow = (): number | undefined => (until ? (until - Date.now()) / 1000 : undefined);
  /** a live break with less time left than any ad: the last frame stays up (or nothing starts), the channel is not shown early */
  const [holding, setHolding] = useState(false);
  const [i, setI] = useState(0);
  const [left, setLeft] = useState(Number.NaN); // NaN = length not known yet: the tag shows "Ad" alone, never a 0:00 countdown
  const [ms, setMs] = useState(0);
  const [muted, setMuted] = useState(false);
  const v = useRef<HTMLVideoElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const done = useRef(false);
  const tv = isTvLayout();
  const [fading, setFading] = useState(false);
  // the break is over: the channel comes back first (picture + sound), the ad fades out on top of it (a TV cannot fade a video plane: cut)
  const mainVis = useRef<string | null>(null);
  // an L-bar squeezes the channel's own picture into a corner (transform on its element); the end puts it back at once
  const squeezed = useRef<{ t: string; o: string; tr: string } | null>(null);
  const unsqueeze = () => {
    if (!squeezed.current || !main) return;
    main.style.transform = squeezed.current.t;
    main.style.transformOrigin = squeezed.current.o;
    main.style.transition = squeezed.current.tr;
    squeezed.current = null;
  };
  const finish = () => {
    if (done.current) return;
    done.current = true;
    if (mainVis.current !== null && main) main.style.visibility = mainVis.current;
    unsqueeze();
    onEnd();
    const el = v.current;
    if (!tv && el && !el.paused) {
      setFading(true);
      const v0 = el.volume;
      const t0 = performance.now();
      const ramp = () => { const k = Math.min(1, (performance.now() - t0) / FADE_MS); try { el.volume = Math.max(0, v0 * (1 - k)); } catch { /* read-only volume (iOS) */ } if (k < 1) requestAnimationFrame(ramp); };
      requestAnimationFrame(ramp);
      setTimeout(onDone, FADE_MS);
    } else onDone();
  };
  const cur = queue[i];
  const nextAd = queue[i + 1];
  // the next ad is fetched into the HTTP cache while this one plays (NOT a second <video>: a TV has few hardware decoders, and a
  // second element left the playing ad with sound and no picture)
  // (only its first few MB: an imported ad can be tens of MB, and a TV has little memory to hold a whole one in a JS buffer)
  useEffect(() => { if (nextAd) void fetch(nextAd.url, { credentials: 'same-origin', headers: { range: `bytes=0-${PREFETCH_BYTES - 1}` } }).then((r) => r.arrayBuffer()).catch(() => undefined); }, [nextAd?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!cur && !holding) finish(); }, [cur, holding]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (stop) finish(); }, [stop]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = v.current;
    if (!el || !cur) return;
    lastShown = cur.id;
    failedFor.current = undefined; // a new ad (the same one may come round again later)
    setMs(0);
    setLeft(cur.durSec ?? Number.NaN);
    el.currentTime = 0;
    el.volume = Math.max(0, Math.min(1, AD_VOLUME * level));
    if (level <= 0) { el.muted = true; setMuted(true); }
    void el.play().catch(() => { el.muted = true; setMuted(true); void el.play().catch(() => failed()); });
  }, [cur?.id, i]); // eslint-disable-line react-hooks/exhaustive-deps
  // an ad that cannot play (codec, 404) must not spin: a live break keeps appending ads, so after three failures in a row it gives up
  const errs = useRef(0);
  // one broken ad fires both the element's error and the play() rejection: counted (and skipped) once
  const failedFor = useRef<string | undefined>(undefined);
  /** ads that failed in this break: a film's break swaps a broken ad for one that is not (a live break simply moves on) */
  const broken = useRef(new Set<string>());
  const failed = () => {
    if (failedFor.current === cur?.id) return;
    failedFor.current = cur?.id;
    if (cur) broken.current.add(cur.id);
    errs.current++;
    if (errs.current >= 3) return finish();
    if (!endless) {
      const spare = pickAds(ads.filter((a) => !broken.current.has(a.id) && !queue.some((q, k) => k > i && q.id === a.id)), 1, cur?.id)[0];
      if (spare) { setQueue((q) => q.map((x, k) => (k === i ? spare : x))); return; }
    }
    next();
  };
  const next = () => {
    if (done.current) return;
    if (endless) {
      // back to back until the real break ends; never the same ad twice in a row. The ad queued ahead plays only if it still fits in the
      // time left now (the channel may have moved its end); otherwise one that fits is picked, or the break holds until the channel is back.
      const left = leftNow();
      const q = queue;
      const ahead = q[i + 1];
      const fitsAhead = ahead && (left === undefined || !ahead.durSec || ahead.durSec <= left + 0.3);
      const a = fitsAhead ? ahead : pickFit(ads, left, q[i]?.id);
      if (!a) { setHolding(true); return; }
      const after = pickFit(ads, left !== undefined && a.durSec ? left - a.durSec : undefined, a.id);
      setQueue([...q.slice(0, i + 1), a, ...(after ? [after] : [])]);
      setI(i + 1);
      return;
    }
    if (i + 1 < queue.length) { setI(i + 1); return; }
    finish();
  };
  // holding: the channel moved its end later (CUE-OUT-CONT), so an ad fits again
  useEffect(() => {
    if (!holding || done.current) return;
    const left = leftNow();
    const a = left !== undefined ? pickFit(ads, left, queue[i]?.id) : undefined;
    if (!a || !a.durSec || a.durSec > left! + 0.3) return;
    setHolding(false);
    setQueue([...queue.slice(0, i + 1), a]);
    setI(i + 1);
  }); // eslint-disable-line react-hooks/exhaustive-deps
  const [now, setNow] = useState(() => Date.now());
  // (keyed on whether there IS an end, not on its value: the player refreshes `until` every 50 ms, which restarted this timer before it ever fired
  // and froze the "Back to live in" countdown)
  const hasUntil = !!until;
  useEffect(() => { if (!hasUntil) return; const id = setInterval(() => setNow(Date.now()), holding ? 250 : 500); return () => clearInterval(id); }, [hasUntil, holding]);
  const canSkip = skippable && ms >= 5000;
  // the remote: OK / Enter / Space / play skips an ad that may be skipped. The player's own keys wait while an ad is up and the
  // spatial navigation would take the press for a button behind the ad, so this listens first and keeps the press to itself.
  const skipRef = useRef(() => {});
  skipRef.current = () => {
    if (canSkip) next();
    else if (muted) { const el = v.current; if (el) { el.muted = false; setMuted(false); } }
  };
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
  useEffect(() => {
    if (!tv || !main) return;
    const prev = main.style.visibility;
    mainVis.current = prev;
    main.style.visibility = 'hidden';
    return () => { main.style.visibility = prev; };
  }, [tv, main]);
  const boxed0 = !tv && !!b && dim.w > 0;
  // ---- sports: which layout each ad of the break gets (fixed when the ad starts), where the parts go, when they show ----
  const slots = useRef<{ layout: Layout; variant: BannerVariant }[]>([]);
  const cls = classifyBreak(announcedSec);
  let sl: { layout: Layout; variant: BannerVariant } | undefined;
  if (sports && dim.w > 0) {
    while (slots.current.length <= i) {
      const k = slots.current.length;
      const variant = pickVariant(slots.current[k - 1]?.variant ?? lastVariant, Math.random);
      slots.current.push({ layout: layoutFor(cls, { canSqueeze: !tv && !!main, landscape: dim.w / Math.max(1, dim.h) >= LBAR_MIN_ASPECT }, boxed0, k), variant });
    }
    sl = slots.current[i];
    lastVariant = sl?.variant;
  }
  const sp = sports && sl && dim.w > 0
    ? layoutSportsAd({ stage: dim, video: { w: main?.videoWidth ?? 0, h: main?.videoHeight ?? 0 }, box: b, bugs: geo?.bugs ?? [], tv, layout: sl.layout })
    : null;
  const lbar = sp?.layout === 'lbar' && !!sp.squeeze && !!main;
  const boxed = lbar ? false : boxed0;
  const sq = lbar ? sp!.squeeze : undefined;
  useEffect(() => {
    if (!sq || !main) return;
    if (!squeezed.current) squeezed.current = { t: main.style.transform, o: main.style.transformOrigin, tr: main.style.transition };
    main.style.transformOrigin = '0 0';
    main.style.transition = 'transform 300ms ease-out';
    main.style.transform = `translate(${sq.x}px, ${sq.y}px) scale(${sq.scale})`;
    return () => unsqueeze();
  }, [sq?.scale, sq?.x, sq?.y, main]); // eslint-disable-line react-hooks/exhaustive-deps
  const hole = lbar && sp?.main ? sp.main : null;
  const stageStyle = boxed ? rect : hole ? { clipPath: `polygon(evenodd, 0 0, ${dim.w}px 0, ${dim.w}px ${dim.h}px, 0 ${dim.h}px, 0 0, ${hole.x}px ${hole.y}px, ${hole.x}px ${hole.y + hole.h}px, ${hole.x + hole.w}px ${hole.y + hole.h}px, ${hole.x + hole.w}px ${hole.y}px, ${hole.x}px ${hole.y}px)` } : undefined;
  const script = sp && sl ? chromeScript(sp.layout, v.current?.duration && Number.isFinite(v.current.duration) ? v.current.duration : cur?.durSec, { first: i === 0, cls }) : null;
  // a window close to the ad's own 16:9 crops it a little to fill it; a very different one (a letterboxed 2.4:1 band, a tall column) shows the whole ad inside it
  const fit: 'cover' | 'contain' = rect.height > 0 && Math.abs(rect.width / rect.height / (16 / 9) - 1) < 0.25 ? 'cover' : 'contain';
  return (
    <div ref={wrap} className={`ad-break${boxed ? ' boxed' : ''}${lbar ? ' lbar' : ''}${fading ? ' fading' : ''}${holding ? ' holding' : ''}`} data-testid="ad-break" data-holding={holding ? '1' : undefined} data-boxed={boxed ? '1' : '0'} onClick={(e) => e.stopPropagation()}>
      <div ref={box} className="ad-stage" style={stageStyle}>
        {cur && (
          <video
            key={cur.id + i}
            ref={v}
            className="ad-video"
            style={boxed ? { objectFit: fit } : undefined}
            src={cur.url}
            playsInline
            autoPlay
            muted={muted}
            onTimeUpdate={(e) => { const t = e.currentTarget; if (t.currentTime > 0) errs.current = 0; const d = Number.isFinite(t.duration) && t.duration > 0 ? t.duration : cur.durSec; if (d) setLeft(Math.max(0, d - t.currentTime)); setMs(t.currentTime * 1000); }}
            onEnded={next}
            onError={failed}
            data-testid="ad-video"
          />
        )}
        <div className="ad-hud">
          {!holding && <span className="ad-tag glass glass-dark" data-testid="ad-counter">{`Ad${!endless && queue.length > 1 ? ` ${i + 1} of ${queue.length}` : ''}${Number.isFinite(left) ? ` · ${adClock(left)}` : ''}`}</span>}
          {muted && <button className="ad-btn glass glass-dark" onClick={() => { const el = v.current; if (el) { el.muted = false; setMuted(false); } }}>Sound on</button>}
          {canSkip && !holding && <button className="ad-btn ad-skip glass glass-dark" autoFocus onClick={next} data-testid="ad-skip">Skip ad</button>}
        </div>
        {(!boxed || holding) && (
          <div className="ad-foot glass glass-dark" data-testid="ad-foot">
            {kind === 'live' ? (until ? `Back to live in ${adClock(Math.max(0, (until - now) / 1000))}` : 'Back to live when the break ends') : kind === 'pre' ? 'Your show starts right after' : 'Back to your show right after'}
          </div>
        )}
        <div className="ad-bar"><span style={{ transform: `scaleX(${barFrac(ms, v.current?.duration, cur?.durSec)})` }} /></div>
      </div>
      {sp && sl && script && cur && (
        <SportsAdChrome out={sp} script={script} ms={ms} sponsor={cur.name || 'Sponsor'} variant={sl.variant} slotKey={`${cur.id}:${i}`} foot={kind === 'live' ? (until ? `Back to live in ${adClock(Math.max(0, (until - now) / 1000))}` : 'Back to live when the break ends') : undefined} />
      )}
      {boxed && main && (geo?.bugs ?? []).map((g, k) => <Bug key={k} g={g} fr={fr} main={main} />)}
    </div>
  );
}

/** how far through the ad (0..1) the thin bar is: drawn with a transform (no layout per frame) */
function barFrac(ms: number, dur: number | undefined, listed: number | undefined): number {
  const d = dur && Number.isFinite(dur) && dur > 0 ? dur : listed;
  return d ? Math.max(0, Math.min(1, ms / 1000 / d)) : 0;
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
