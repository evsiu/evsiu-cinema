// Artwork: procedural SVG (mock) or proxied images (live) at the exact display width, with a BlurHash placeholder,
// lazy loading and a global cap on concurrent image downloads so a TV's network/decoder isn't flooded.
import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';
import type { ImageRef } from '../../../shared/types';
import { hash, imageUrl } from '../art/procedural';
import { fastMode } from '../app/fast';
import { currentCaps } from '../quality/detect';
import { displayScale, measureWidth, requestWidth, tvWidth } from '../art/sizes';
import { decodedLru, imageQueue, scrollGate, startRowPrefetch, startScrollWatch, syncQueueToLayout } from '../art/loader';
import { watch } from '../art/observe';
import { blurhashColor } from '../art/placeholder';
import { artPriority } from '../art/priority';
import { focalPos, stampFit } from '../art/fit';
import { linkSampler } from '../data/link';
import { noteLeft, noteLeftApart } from '../art/quiet';
import { loadApart } from '../art/apart';
import { endLead, takeLead } from '../art/lead';
import { atLaunch, HEAVY_W, holdReveal, isDecoded, isHeld, logoWidth, noteDecoded, noteTitleArtWidth, noteTitleLogoWidth, revealDone } from '../art/reveal';

startScrollWatch();
// the row below / above a D-pad focus move is warmed in the cache (priority 3): sized as its own cards will ask, from the placeholder cards' final size
startRowPrefetch((url, row) => sizedUrl(url, measureWidth(row.querySelector<HTMLElement>('.card-art'), 220)));

const hashCache = new Map<string, string>();
/** soft blurred stand-ins are drawn when the page is idle (never while it is being flung past), a few per slice: a canvas + PNG encode per card on the scroll path was main-thread time a TV cannot spare */
const blurTodo: { hash: string; done: (u: string | undefined) => void }[] = [];
let blurPumping = false;
type IdleDeadline = { timeRemaining(): number };
const whenIdle = (fn: (d?: IdleDeadline) => void) => {
  const ric = (window as unknown as { requestIdleCallback?: (f: (d: IdleDeadline) => void, o?: { timeout: number }) => void }).requestIdleCallback;
  if (ric) ric(fn, { timeout: 1500 });
  else setTimeout(() => fn(), 120);
};
function pumpBlur() {
  if (blurPumping || !blurTodo.length) return;
  blurPumping = true;
  whenIdle((d) => {
    blurPumping = false;
    if (scrollGate.fast) return void setTimeout(pumpBlur, 200);
    void import('blurhash').then(({ decode }) => {
      let n = 0;
      while (blurTodo.length && n < 6 && (!d || d.timeRemaining() > 2 || n === 0)) {
        const t = blurTodo.shift()!;
        n++;
        const hit = hashCache.get(t.hash);
        if (hit) { t.done(hit); continue; }
        try {
          // 16x16 is plenty for a blur (the browser scales it up smoothly); 32x32 cost four times the decode and PNG encode
          const px = decode(t.hash, 16, 16);
          const c = document.createElement('canvas');
          c.width = c.height = 16;
          const ctx = c.getContext('2d')!;
          const img = ctx.createImageData(16, 16);
          img.data.set(px);
          ctx.putImageData(img, 0, 0);
          const url = c.toDataURL();
          if (hashCache.size > 400) hashCache.delete(hashCache.keys().next().value as string);
          hashCache.set(t.hash, url);
          t.done(url);
        } catch {
          t.done(undefined);
        }
      }
      pumpBlur();
    }, () => { blurTodo.length = 0; });
  });
}
function blurhashUrl(hash: string): Promise<string | undefined> {
  const hit = hashCache.get(hash);
  if (hit) return Promise.resolve(hit);
  return new Promise((res) => {
    blurTodo.push({ hash, done: res });
    pumpBlur();
  });
}

/**
 * TV boxes ask for WebP explicitly. Samsung TVs: their Chromium 85-based engine has no AVIF decoder even if a server would offer it.
 * The Fire TV / Android TV app (speed pass, 8 Dec 2026): AVIF decodes about 1.6x slower than WebP (q85, the same visually lossless
 * look) for ~15 % fewer bytes, and on a stick's small ARM cores that decode time is what a fast row scroll waits for; on the LAN the
 * bytes are free. Computers and phones keep AVIF.
 */
let webpTv = false;
export function prefersWebp(): boolean {
  if (!webpTv) webpTv = currentCaps().cls === 'tizen' || (typeof navigator !== 'undefined' && /AFT\w|evsiuCinemaTV/.test(navigator.userAgent)) || (typeof document !== 'undefined' && document.documentElement.classList.contains('native-tv'));
  return webpTv;
}

/** The proxied URL at an exact width class (art/sizes.ts), WebP on TV boxes (prefersWebp). `w` is in device pixels already. */
export function sizedUrl(url: string, w?: number): string {
  if (!url.includes('/api/img?')) return url;
  const tv = prefersWebp() ? '&f=webp' : '';
  if (!w) return url + tv;
  return `${url}&w=${w}${tv}`;
}

export { measureWidth };

/**
 * A picture is asked for at its slot's WIDTH before its shape is known. A cover fit scales it until its short side fills the slot, so a square poster in a 2:3 tile
 * (or a 2.39:1 still in a 16:9 one) is shown at max(slot width, slot height x its own aspect) and the width-sized copy is soft. Once it has loaded, the width it
 * really needs is known: returns the better-sized URL (proxy size class, a TV never above its screen) when the current copy is too small and the source has more, else undefined.
 */
export function fitUpgrade(im: HTMLImageElement, raw: string): string | undefined {
  if (fastMode() || !raw.includes('/api/img?') || !im.naturalWidth || !im.naturalHeight) return undefined;
  const m = /[?&]w=(\d+)/.exec(im.currentSrc || im.src);
  if (!m) return undefined;
  const asked = Number(m[1]);
  if (im.naturalWidth < asked - 1) return undefined; // the source has no more to give
  const bw = im.offsetWidth;
  const bh = im.offsetHeight;
  if (bw < 2 || bh < 2 || getComputedStyle(im).objectFit !== 'cover') return undefined;
  const need = Math.max(bw, (bh * im.naturalWidth) / im.naturalHeight);
  if (need <= bw * 1.06) return undefined; // the usual case: the shape fits its slot
  const tv = document.documentElement.classList.contains('layout-tv');
  const w = tv ? tvWidth(need) : requestWidth(need, window.devicePixelRatio, displayScale(im));
  return w > asked ? sizedUrl(raw, w) : undefined;
}

/** the usual case, told without asking the browser: the slot's size is known from when the picture was asked for, and the picture's shape fits it.
 *  Asking again as each picture came in laid the page out once more for every one of them (31 Dec 2026: 20-45 ms of a Fire TV's time per page) */
export const fitsSlot = (slot: { w: number; h: number } | undefined, nw: number, nh: number): boolean =>
  !!slot && slot.w > 1 && slot.h > 1 && nw > 0 && nh > 0 && Math.max(slot.w, (slot.h * nw) / nh) <= slot.w * 1.06;

/** batch 9: the first Home hero picture's exact URL is kept for the next launch (public/boot-hints.js preloads it before the bundle has parsed). Only within 6 s of the launch: that is the first slide, before the hero rotates */
function rememberHero(img: HTMLImageElement | null, url: string): void {
  try {
    if (!img || performance.now() > 6000 || location.pathname !== '/' || !url.startsWith('/api/img?')) return;
    // (its logo too, 31 Dec 2026: the page shows once both are decoded)
    const key = img.closest('.hero-logo') ? 'herologo.' : img.classList.contains('in') && img.closest('.hero-art') ? 'hero.' : '';
    if (!key) return;
    const p = JSON.parse(localStorage.getItem('evsiu.cinema.live.profile') || 'null') as { id?: string } | null;
    if (p?.id) localStorage.setItem('evsiu.cinema.' + key + p.id, url);
  } catch {
    /* storage unavailable */
  }
}

/** what each remote picture last showed on screen (its sized URL, so the browser has it): a page that replaces this art by a sharper copy keeps it underneath until the copy has loaded */
export const shownArt = new Map<string, string>();
/** the size each big picture was last asked for in, by its unsized address. The title page's backdrop is a little wider than the one behind the Preparing
 *  screen, so pressing Play on a slow line fetched the same picture again (28 Dec 2026: 5 MB of pictures while the film waited) */
const askedAt = new Map<string, number>();
/** `w`, or the somewhat larger size already here or on its way */
function sizeInHand(raw: string, w: number): number {
  const had = askedAt.get(raw) ?? 0;
  if (had > w && had <= w * 1.5) return had;
  askedAt.delete(raw);
  askedAt.set(raw, w);
  if (askedAt.size > 60) askedAt.delete(askedAt.keys().next().value as string);
  return w;
}
export const artRaw = (image?: ImageRef): string | undefined => imageUrl(image);

/** the most a picture may sit on its BlurHash, across BOTH tries: the first try gets the whole budget, the cache-busted retry what is
 *  left of it (at least RETRY_MIN_MS), then procedural art shows. Worst case ~7 s. It used to be 6 s per try, so a stalled image
 *  stayed blank for up to 12 s (and the flaky-proxy e2e, which allows 8 s, failed now and then). */
const IMAGE_BUDGET_MS = 5000;
const RETRY_MIN_MS = 2000;
/** on a slow line a picture that takes over 5 s is on its way, not stuck: starting it again threw away what had arrived, and the second try had
 *  even less time (a phone away from home, 27 Dec 2026: the same 870 KB twice, 7.6 s) */
const SLOW_BUDGET_MS = 20_000;
/** after the placeholder shows, the real picture is tried again in the background (8 s, 30 s, 90 s, 5 min) with a long timeout, so a
 *  slow link still gets it; the placeholder stays until it has fully loaded (never back to a blank) */
const HEAL_MS = [8_000, 30_000, 90_000, 300_000];
const HEAL_TIMEOUT_MS = 20_000;

type Fallback = Extract<ImageRef, { kind: 'proc' }>['variant'] | 'text' | 'none';

/**
 * Artwork. Remote images (round 9, after "most images never loaded" on a live show page):
 *  - loading is driven by our own IntersectionObserver, with the row's horizontal scroller as the root and a margin
 *    ahead of the scroll direction — the old native `loading=lazy` + download queue let off-screen images hold all 6
 *    slots without ever loading, so everything queued behind them stayed on its BlurHash forever;
 *  - on-screen images jump the queue; eager art (hero, backdrops, logos) goes first with fetchpriority=high;
 *  - an image that errors or stalls is retried once (cache-busted) inside one 5 s budget (worst case ~7 s), then replaced by
 *    procedural art (or the alt text for logos) — never a blank or stuck placeholder;
 *  - the BlurHash shows while it loads; the request width is measured (never a small image upscaled).
 */
export function Art({ image, alt = '', className = '', eager, w, fb = 'still', under, onFallback, asked }: { /** eager art: the address it asked for, for code that reads the same picture (one request, not two) */ asked?: MutableRefObject<string | undefined>; image?: ImageRef; /** called with true when the picture failed and the placeholder is showing, false when the real one is back */ onFallback?: (placeholder: boolean) => void; alt?: string; className?: string; eager?: boolean; w?: number; fb?: Fallback; /** a picture already on screen to keep showing until this one has loaded */ under?: string }) {
  const raw = imageUrl(image);
  const remote = !!raw && image?.kind === 'url';
  const [src, setSrc] = useState<string | undefined>(remote ? undefined : raw);
  const [loaded, setLoaded] = useState(!remote);
  const [failed, setFailed] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const [ph, setPh] = useState<string | undefined>(() => (remote && image?.kind === 'url' && image.blurhash ? hashCache.get(image.blurhash) : undefined));
  const release = useRef<() => void>();
  const attempt = useRef(0);
  const rounds = useRef(0);
  const heal = useRef<ReturnType<typeof setTimeout>>();
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const el = useRef<HTMLImageElement>(null);
  /** this eager picture holds its page's reveal (art/reveal.ts) until it has decoded */
  const holding = useRef(false);
  const holdTok = useRef({});
  const warm = useRef(false);
  const letGo = (): boolean => {
    if (!holding.current) return false;
    holding.current = false;
    return revealDone(holdTok.current);
  };

  const upgraded = useRef(false);
  /** the slot's size when the picture was asked for (read right after its width was: nothing has moved, so it costs nothing) */
  const slot = useRef<{ w: number; h: number }>();
  const slotWidth = (): number => {
    const mw = measureWidth(el.current, w);
    if (el.current) slot.current = { w: el.current.offsetWidth, h: el.current.offsetHeight };
    return mw;
  };
  const firstAt = useRef(0);
  const plainUrl = useRef<string>();
  /** the picture is loading in a frame of its own (Safari, art/apart.ts): the call that says it is not needed any more */
  const apart = useRef<() => void>();
  const dropApart = (left?: boolean) => {
    if (!apart.current) return;
    apart.current();
    apart.current = undefined;
    if (left) noteLeftApart();
  };
  const start = (url: string) => {
    upgraded.current = false;
    clearTimeout(timer.current);
    dropApart();
    if (!isDecoded(url) && !atLaunch(url)) {
      apart.current = loadApart(url, { backdrop: !!el.current?.closest('.title-backdrop'), first: eager }, () => { apart.current = undefined; setSrc(url); }, () => { apart.current = undefined; fail(); });
    }
    setSrc(apart.current ? undefined : url);
    const now = performance.now();
    if (attempt.current === 0) { firstAt.current = now; plainUrl.current = url; }
    const first = attempt.current === 0;
    const budget = first ? IMAGE_BUDGET_MS : Math.max(RETRY_MIN_MS, IMAGE_BUDGET_MS - (now - firstAt.current));
    // (whether the line is slow is asked when the time is up: a picture that started with the page knew nothing about the line yet)
    timer.current = setTimeout(() => {
      if (first && linkSampler.slow) timer.current = setTimeout(() => fail(), SLOW_BUDGET_MS - budget);
      else fail();
    }, budget);
  };
  const healProbe = useRef<HTMLImageElement>();
  const scheduleHeal = () => {
    // self-healing: the placeholder is only a stand-in. The real picture is fetched again in the background after a pause; only once it has
    // loaded (so it is in the HTTP cache) does the tile swap back, which then paints at once instead of going blank while it downloads
    const wait = HEAL_MS[rounds.current];
    if (wait === undefined || !plainUrl.current) return;
    rounds.current++;
    clearTimeout(heal.current);
    heal.current = setTimeout(() => {
      const probe = new Image();
      healProbe.current = probe;
      const give = setTimeout(() => { probe.src = ''; if (healProbe.current === probe) scheduleHeal(); }, HEAL_TIMEOUT_MS);
      probe.onload = () => { clearTimeout(give); if (healProbe.current !== probe) return; attempt.current = 0; setFailed(false); setEpoch((n) => n + 1); };
      probe.onerror = () => { clearTimeout(give); if (healProbe.current === probe) scheduleHeal(); };
      probe.src = plainUrl.current!;
    }, wait);
  };
  const fail = () => {
    clearTimeout(timer.current);
    if (!raw) return;
    askedAt.delete(raw);
    if (attempt.current === 0) {
      letGo();
      endLead(holdTok.current);
      attempt.current = 1;
      // once more, past any cached failure (proxy / CDN / browser), inside what is left of the budget
      const u = sizedUrl(raw, measureWidth(el.current, w));
      start(`${u}${u.includes('?') ? '&' : '?'}r=${Date.now() % 100000}`);
      return;
    }
    release.current?.();
    setFailed(true);
    scheduleHeal();
  };

  useEffect(() => {
    rounds.current = 0;
    const online = () => { if (failedRef.current) { clearTimeout(heal.current); healProbe.current = undefined; attempt.current = 0; setFailed(false); setEpoch((n) => n + 1); } };
    window.addEventListener('online', online);
    return () => { window.removeEventListener('online', online); clearTimeout(heal.current); healProbe.current = undefined; };
  }, [raw]);
  const failedRef = useRef(false);
  failedRef.current = failed;
  // a card tells its title layer when this picture has been replaced by the placeholder (see FxArt)
  const told = useRef(false);
  useEffect(() => {
    if (!onFallback) return;
    if (failed !== told.current) { told.current = failed; onFallback(failed); }
  }, [failed]); // eslint-disable-line react-hooks/exhaustive-deps

  // eager art (heroes, backdrops, logos) is measured and requested before the first paint. Already decoded (a peek's backdrop and
  // logo, a prefetched title, a warmed hero slide): it paints in this first frame. Otherwise its page holds its reveal for it (art/reveal.ts).
  useLayoutEffect(() => {
    if (!raw || !remote || !eager) return;
    attempt.current = 0;
    setFailed(false);
    const mw = slotWidth();
    const first = sizedUrl(raw, fb === 'text' ? mw : sizeInHand(raw, mw));
    if (asked) asked.current = first;
    if (fb === 'text' && el.current) {
      if (el.current.closest('.title-logo')) noteTitleLogoWidth(mw);
      else if (el.current.closest('.hero-logo')) logoWidth.hero = mw;
    }
    else if (el.current?.closest('.title-backdrop')) noteTitleArtWidth(mw);
    rememberHero(el.current, first);
    warm.current = isDecoded(first);
    setLoaded(warm.current);
    // (a title's big picture on a slow line is 0.5-2.5 s away: its page would wait its whole hold for nothing. The picture eases in on its own, as it
    // always did when the details came after the press; with them in hand before it, the page came 0.35 s later than without, 31 Dec 2026)
    const hopeless = mw > HEAVY_W && linkSampler.slow && !!el.current?.closest('.title-page:not(.title-peek) .title-backdrop');
    if (!warm.current && !holding.current && !hopeless) {
      holding.current = true;
      holdReveal(holdTok.current, el.current);
    }
    // the banner's picture has the line before the posters (art/lead.ts)
    if (!warm.current && el.current?.matches('.hero-img.in')) takeLead(holdTok.current);
    start(first);
    return () => {
      letGo();
      endLead(holdTok.current);
      dropApart(true);
    };
  }, [raw, epoch]); // eslint-disable-line react-hooks/exhaustive-deps

  // its page was left while it was still loading: the browser would finish it anyway (art/quiet.ts)
  useEffect(() => {
    const im = el.current;
    return () => noteLeft(im);
  }, [src]);

  const token = useRef({ near: false });
  const startedAt = useRef(0);
  const fade = useRef(false);
  useEffect(() => {
    if (!raw || !remote) {
      setSrc(raw);
      setFailed(false);
      return;
    }
    // (Fast mode: the picture's one average colour, no drawing)
    if (image?.kind === 'url' && image.blurhash && !ph && fb !== 'text' && !fastMode()) void blurhashUrl(image.blurhash).then(setPh);
    if (eager) return () => clearTimeout(timer.current);
    attempt.current = 0;
    setFailed(false);
    setLoaded(false);
    const img = el.current;
    let unwatch: (() => void) | undefined;
    let prio = 9;
    let started = false;
    const cancel = () => {
      release.current?.();
      release.current = undefined;
      prio = 9;
      started = false;
    };
    const go = (p: number, order: number) => {
      if (release.current && (started || p >= prio)) return; // already queued at this priority or better
      if (release.current) cancel(); // queued behind: this tile is now closer to the viewport
      prio = p;
      syncQueueToLayout();
      release.current = imageQueue.request(() => {
        started = true;
        startedAt.current = performance.now();
        start(sizedUrl(raw, slotWidth()));
      }, p, order, () => {
        // where the card is now (the page may have been flung past it since it asked)
        const im = el.current;
        if (!im || !im.isConnected) return undefined;
        return artPriority(im.getBoundingClientRect(), window.innerWidth, window.innerHeight, scrollGate.dirX, scrollGate.dirY);
      });
    };
    if (!img || typeof IntersectionObserver === 'undefined') go(1, 0);
    else {
      // the row's own scroller is the root: horizontally off-screen cards load one screen ahead, not never
      const root = img.closest('.row-track, [data-scroll]') as HTMLElement | null;
      unwatch = watch(img, root, root ? '0px 100% 0px 50%' : '50% 0px 50% 0px', (e) => {
        token.current.near = e.isIntersecting;
        if (!e.isIntersecting) {
          // flung past before its turn (or while downloading): give the slot back; it asks again if it comes back
          if (release.current && !loadedRef.current) {
            cancel();
            if (started) { clearTimeout(timer.current); dropApart(); setSrc(undefined); }
          }
          return;
        }
        if (loadedRef.current) { if (decodedLru.max !== Infinity) touchLru(); return; }
        const q = artPriority(e.boundingClientRect, window.innerWidth, window.innerHeight, scrollGate.dirX, scrollGate.dirY);
        go(q.prio, q.order);
      });
    }
    return () => {
      unwatch?.();
      clearTimeout(timer.current);
      dropApart(true);
      release.current?.();
      release.current = undefined;
      decodedLru.delete(token.current);
    };
  }, [raw, epoch]); // eslint-disable-line react-hooks/exhaustive-deps
  const loadedRef = useRef(false);
  loadedRef.current = loaded;

  // Low-RAM clients (TV layouts, <= 2 GB): a Fire Stick's WebView renderer is killed ("webpage crashed") when decoded images pile up as you scroll.
  // The decoded pictures kept are bounded (least recently seen go first, never one that is on or next to the screen): the evicted one gives its bitmap back
  // (src removed) and reloads from the HTTP cache on return.
  const touchLru = () => {
    decodedLru.touch(
      token.current,
      () => {
        setSrc(undefined);
        setLoaded(false);
        setEpoch((n) => n + 1);
      },
      (k) => (k as { near: boolean }).near,
    );
  };

  // a person without a photo: their own procedural portrait (seeded by the name), never an empty circle
  if (!raw && fb === 'person' && alt) return <Art image={{ kind: 'proc', seed: alt, label: alt, variant: 'person' }} alt={alt} className={className} />;
  if (!raw || (failed && fb === 'none')) return <div className={`art art-empty ${className}`} aria-hidden="true" />;
  if (failed && fb === 'text') return <span className={`art art-text ${className}`}>{alt}</span>;
  if (failed) return <Art image={{ kind: 'proc', seed: String(hash(raw)), label: alt, variant: fb as Exclude<Fallback, 'text' | 'none'> }} alt={alt} className={className} />;
  const done = () => {
    const im = el.current;
    clearTimeout(timer.current);
    release.current?.(); // the download is over: its slot is free while the picture decodes
    release.current = undefined;
    if (eager) endLead(holdTok.current);
    const reveal = () => {
      if (im && !im.getAttribute('src')) return; // flung past while it decoded: nothing to show
      if (im) {
        stampFit(im);
        const up = !upgraded.current && !fitsSlot(slot.current, im.naturalWidth, im.naturalHeight) ? fitUpgrade(im, raw ?? '') : undefined;
        if (up) {
          upgraded.current = true;
          const probe = new Image();
          probe.decoding = 'async';
          probe.onload = () => { if (el.current === im && im.isConnected) { shownArt.set(raw ?? '', up); setSrc(up); } };
          probe.src = up;
        }
      }
      // eager art that decoded while its page was held shows with the page; one that missed the hold (or had none) eases in on its own
      // its page unhides in this same call when this was the last picture it waited for (art/reveal.ts release), while React only
      // re-renders this img (dropping art-loading) a moment later: under load that showed the page with its logo missing for ~0.1 s
      // (12 Dec 2026, Fire TV app Home). Drop the loading look now so the picture shows in the same frame as its page.
      if (im && eager && isHeld(im)) im.classList.remove('art-loading');
      const withPage = letGo();
      if (!eager && performance.now() - startedAt.current > 60) fade.current = true;
      else if (eager) fade.current = !withPage && !warm.current;
      warm.current = false;
      noteDecoded(im?.getAttribute('src') || undefined);
      setLoaded(true);
      if (!eager && decodedLru.max !== Infinity) touchLru();
      if (raw && src) { shownArt.set(raw, src); if (shownArt.size > 80) shownArt.delete(shownArt.keys().next().value as string); }
    };
    // decode off the main thread before the swap, so the first paint of a picture doesn't stall the frame
    if (im && typeof im.decode === 'function') im.decode().then(reveal, reveal);
    else reveal();
  };
  // a logo (text fallback) is a transparent cut-out: no placeholder box behind it while it loads (the BlurHash tint drew a visible
  // rectangle over the hero for a moment); it stays invisible until decoded, then eases in
  const logo = fb === 'text';
  return (
    <img
      ref={el}
      className={`art ${className}${logo ? ' art-logo' : ''}${loaded ? (fade.current ? ' art-fade' : '') : ' art-loading'}`}
      src={src || undefined}
      alt={alt}
      decoding="async"
      draggable={false}
      {...({ fetchpriority: eager ? 'high' : 'auto' } as Record<string, string>)}
      style={image?.kind === 'url' && image.focal ? { objectPosition: focalPos(image.focal) } : !loaded && under ? { backgroundImage: `url(${under})`, backgroundSize: 'cover', backgroundPosition: 'center' } : !loaded && !logo && remote && image?.kind === 'url' && image.blurhash ? { backgroundColor: blurhashColor(image.blurhash), ...(ph ? { backgroundImage: `url(${ph})`, backgroundSize: 'cover' } : null) } : undefined}
      onLoad={src ? done : undefined}
      onError={src ? fail : undefined}
    />
  );
}
