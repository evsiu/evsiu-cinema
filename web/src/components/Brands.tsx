// The brand shelf (Home, under the hero) and the brand pages (/brand/:id).
//
// A Disney+-style row of tiles — the in-season tile first (an illustrated scene), then
// the houses and services, each with its own logo over art drawn in that house's own visual language (BrandScene), finished with a glass rim and sheen — and a page per tile that keeps the Apple TV frame (hero, rows,
// glass capsules) but dresses it differently: a tinted wash, a motif, the brand's lettering. Registry and art sources:
// shared/catalog/brands.ts; the artwork itself arrives from GET /api/brands (signed proxy URLs).
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { imgUrl } from './imgUrl';
import { useLocation, useNavigate } from 'react-router-dom';
import { readSceneTone, toneVars } from './seasonTone';
import { familyOf, seasonTiles, setAddedTiles, shelfBrands, type BrandDef, type SeasonTile } from '../../../shared/catalog/brands';
import type { BrandArt, ImageRef } from '../../../shared/types';
import { useApp } from '../app/context';
import { Focusable, FocusSection } from '../nav/spatial';
import { useSubtiles } from './useSubtiles';
import { Art, sizedUrl } from './art';
import { useCollectionsDate, useSeasonalFilledWait } from './SeasonalDecor';
import { SeasonScene } from './SeasonSceneLazy';
import { BrandScene } from './BrandSceneLazy';
import { fitLabel } from './seasonFit';
import { liftDarkLettering } from './logoLift';
import { seasonFixtures } from './seasonFixtures';

// ---------- artwork (one fetch per session; absent in sources without it → wordmarks and plain glass) ----------

let artNow: BrandArt | null = null;
let artFetch: Promise<void> | null = null;
let artTries = 0;
const artSubs = new Set<(a: BrandArt | null) => void>();
/** one fetch per session, plus up to three more (4 s apart) while the BFF says some marks are still being looked up */
function loadArt(source: ReturnType<typeof useApp>['source']): void {
  if (artFetch || !source.getBrandArt) return;
  artFetch = source
    .getBrandArt()
    .then((a) => {
      // tiles the server added on its own become tiles here too (their pages are collections the BFF serves)
      setAddedTiles(a.added ?? []);
      artNow = a;
      artSubs.forEach((f) => f(a));
      if (a.pending?.length && artTries++ < 3) setTimeout(() => ((artFetch = null), loadArt(source)), 4000);
    })
    .catch(() => {
      artFetch = null; // offline / hiccup: the next shelf mount tries again
    });
}
export function useBrandArt(): BrandArt | null {
  const { source } = useApp();
  const [art, setArt] = useState<BrandArt | null>(artNow);
  useEffect(() => {
    artSubs.add(setArt);
    setArt(artNow);
    loadArt(source);
    return () => void artSubs.delete(setArt);
  }, [source]);
  return art;
}

// ---------- the mark: the logo itself, in its own colours when it has them ----------

type LogoKind = 'color' | 'white';
const kinds = new Map<string, LogoKind>();
/** colour logos whose small read found black lettering on transparency (see logoLift.ts): only these get a lifted copy */
const darkLettering = new Set<string>();
/** the lifted copy made from that same read: what a shelf tile shows, at no extra request */
const liftedSmall = new Map<string, HTMLCanvasElement>();

/**
 * TMDB logos are transparent PNGs: wordmarks in one flat colour (black, grey …) read best as a white silhouette on glass,
 * but a logo with its own solid plate or real colours (Marvel's red box, Netflix red, Hulu green) must keep them — as a
 * silhouette it turns into a white rectangle. Decided from the pixels: how much of its bounding box is opaque, and how
 * saturated the opaque pixels are.
 */
function useLogoKind(url: string | undefined, asked: MutableRefObject<string | undefined>, force?: LogoKind): LogoKind | undefined {
  const [kind, setKind] = useState<LogoKind | undefined>(force ?? (url ? kinds.get(url) : undefined));
  useEffect(() => {
    if (!url || force) return;
    const known = kinds.get(url);
    if (known) return setKind(known);
    let live = true;
    const img = new Image();
    img.onload = () => {
      let k: LogoKind = 'white';
      try {
        const c = document.createElement('canvas');
        const W = 64;
        c.width = W;
        c.height = Math.max(8, Math.round((W * img.naturalHeight) / (img.naturalWidth || 1)));
        const g = c.getContext('2d', { willReadFrequently: true })!;
        g.drawImage(img, 0, 0, c.width, c.height);
        const d = g.getImageData(0, 0, c.width, c.height).data;
        let n = 0, sat = 0, lsum = 0, lsq = 0, x0 = c.width, x1 = 0, y0 = c.height, y1 = 0;
        for (let i = 0; i < d.length; i += 4) {
          if (d[i + 3] < 60) continue;
          const px = (i / 4) % c.width, py = Math.floor(i / 4 / c.width);
          x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
          const mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]);
          sat += mx ? (mx - mn) / mx : 0;
          const lum = 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2];
          lsum += lum; lsq += lum * lum;
          n++;
        }
        const box = n ? (x1 - x0 + 1) * (y1 - y0 + 1) : 1;
        // only a logo with its own plate (it fills its box) keeps its colours; coloured lettering on transparency (Disney+ blue on dark glass) goes white so it reads
        // …and only if it actually has colour: a flat black wordmark that fills its box (FX, 20th Century) is black-on-dark, i.e. invisible, so it goes white too
        if (n && n / box > 0.6 && sat / n > 0.25) k = 'color';
        // a rendered, shaded logo (MGM's gold lion and ribbon) has all its detail in the colour and tone INSIDE the shape: as a white
        // silhouette it is a blob. Rich colour plus a wide tonal range keeps it as it is; flat single-colour lettering has neither.
        else if (n && n / box > 0.2 && sat / n > 0.35 && Math.sqrt(Math.max(0, lsq / n - (lsum / n) ** 2)) > 38) k = 'color';
        // same pixels, one more question: does it carry black lettering on transparency? (a copy: this read is only a test)
        if (k === 'color' && liftDarkLettering(new Uint8ClampedArray(d), c.width)) {
          darkLettering.add(url);
          const big = document.createElement('canvas');
          big.width = img.naturalWidth || 160;
          big.height = img.naturalHeight || 40;
          const bg = big.getContext('2d', { willReadFrequently: true })!;
          bg.drawImage(img, 0, 0);
          const px = bg.getImageData(0, 0, big.width, big.height);
          if (liftDarkLettering(px.data, big.width)) {
            bg.putImageData(px, 0, 0);
            liftedSmall.set(url, big);
          }
        }
      } catch {
        /* unreadable pixels (cross-origin): keep the silhouette */
      }
      kinds.set(url, k);
      if (live) setKind(k);
    };
    img.onerror = () => live && setKind('white');
    // the very picture the tile shows (its Art has just asked for it): every logo used to come twice, 160 px to be read and its own size to be
    // shown, 8 more requests at the first start (27 Dec 2026)
    img.src = asked.current ?? sizedUrl(url, 160);
    return () => {
      live = false;
    };
  }, [url]);
  return kind;
}

const lifted = new Map<string, HTMLCanvasElement | null>();

/** a colour logo with black lettering on transparency, with that lettering turned white (data: URL), or undefined when it has none */
function useLiftedLogo(url: string | undefined, on: boolean, big: boolean): HTMLCanvasElement | undefined {
  const [out, setOut] = useState<HTMLCanvasElement | null | undefined>(url ? lifted.get(url) : undefined);
  useEffect(() => {
    // only a logo whose first read found such lettering, shown big (the brand page's own mark), is read again at its shown size;
    // a shelf tile uses the copy lifted from the first read (no extra request: Home's request budget, b9-perf)
    if (!url || !on || !big || !darkLettering.has(url)) return;
    if (lifted.has(url)) return setOut(lifted.get(url));
    let live = true;
    const img = new Image();
    img.onload = () => {
      let r: HTMLCanvasElement | null = null;
      try {
        const c = document.createElement('canvas');
        c.width = img.naturalWidth || 320;
        c.height = Math.max(8, Math.round((c.width * img.naturalHeight) / (img.naturalWidth || 1)));
        const g = c.getContext('2d', { willReadFrequently: true })!;
        g.drawImage(img, 0, 0, c.width, c.height);
        const px = g.getImageData(0, 0, c.width, c.height);
        if (liftDarkLettering(px.data, c.width)) {
          g.putImageData(px, 0, 0);
          r = c;
        }
      } catch {
        /* unreadable pixels: keep the logo as it is */
      }
      lifted.set(url, r);
      if (live) setOut(r);
    };
    img.onerror = () => lifted.set(url, null);
    // the size the mark is drawn at (BrandMark's Art w=320)
    img.src = sizedUrl(url, 320);
    return () => {
      live = false;
    };
  }, [url, on, big]);
  return out ?? (url && on ? liftedSmall.get(url) : undefined);
}

function CanvasLogo({ src, alt, className }: { src: HTMLCanvasElement; alt: string; className: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const c = ref.current;
    if (!c) return;
    c.width = src.width;
    c.height = src.height;
    c.getContext('2d')?.drawImage(src, 0, 0);
  }, [src]);
  return <canvas ref={ref} role="img" aria-label={alt} className={className} />;
}

/** the brand's logo (its own colours, or a white silhouette for flat wordmarks); its name in the brand's lettering when it can't load */
export function BrandMark({ brand, image, className = '' }: { brand: BrandDef; image?: ImageRef; className?: string }) {
  const { theme } = useApp();
  const url = image?.kind === 'url' ? image.url : undefined;
  const asked = useRef<string>();
  const kind = useLogoKind(url, asked, brand.fullColor ? 'color' : undefined);
  // on dark glass a colour logo's black lettering (Marvel Studios' "STUDIOS") turns white; a day page keeps it black
  const lift = useLiftedLogo(url, kind === 'color' && theme !== 'day', className.includes('bs-mark'));
  if (!image) return <span className={`brand-word brand-lt-${brand.look.lettering} ${className}`}>{brand.label}</span>;
  // the lifted copy is drawn straight from its canvas: no data: URL, so no extra request on Home (b9-perf's budget)
  if (lift && theme !== 'day') return <CanvasLogo src={lift} alt={brand.label} className={`art art-logo brand-logo logo-color ${className}`} />;
  return <Art image={image} alt={brand.label} className={`brand-logo ${kind ? `logo-${kind}` : image.kind === 'url' ? 'logo-wait' : ''} ${className}`} fb="text" eager w={320} asked={asked} />;
}

export const styleOf = (b: BrandDef) => ({ ['--b-accent' as string]: b.look.accent, ['--b-deep' as string]: b.look.deep });

// ---------- the shelf ----------

function SeasonTileView({ tile, focusKey }: { tile: SeasonTile; focusKey: string }) {
  const nav = useNavigate();
  const hold = useSubtiles('season', { key: tile.key, label: tile.label }, tile.label);
  const fit = fitLabel(tile.label); // font-size as a share of the tile's width, by the name's length and words (seasonal-tiles.css multiplies it by the tile width)
  // every holiday card counts down to its own day (Christmas: the 25th), whether its collections are open yet or not; none on the day
  const soon = tile.inDays === 1 ? 'Tomorrow' : tile.inDays ? `In ${tile.inDays} days` : tile.live ? '' : 'Soon';
  /** the picture is read once (per theme) and the label's scrim set to what THIS art needs; until then the scrim is the one that is safe on anything */
  const readTone = (svg: SVGSVGElement) => {
    void readSceneTone(svg, tile.theme).then((t) => {
      const host = svg.closest('.brand-tile') as HTMLElement | null;
      if (t && host) for (const [k, v] of Object.entries(toneVars(t))) host.style.setProperty(k, v);
    });
  };
  return (
    <Focusable
      as="div"
      focusKey={focusKey}
      extraProps={hold}
      className={`brand-tile brand-tile-season season-${tile.theme}${tile.live ? ' live' : ' upcoming'}${tile.kind === 'season' ? ' wide' : ''}`}
      style={{ ['--bt-r' as string]: fit.ratio }}
      title={tile.label}
      to={`/brand/${tile.key}`}
      onEnter={() => nav(`/brand/${tile.key}`)}
      label={`${tile.label} — ${tile.line}`}
      testId={tile.key === 'season' ? 'brand-tile-season' : `brand-tile-${tile.key}`}
    >
      <SeasonScene theme={tile.theme} className="bt-photo" onReady={readTone} />
      <span className="bt-text">
        <span className="bt-title" data-lines={fit.lines}>{tile.label}</span>
        {tile.live && !soon && <span className="bt-sub visually-hidden" data-testid="season-line">{tile.line}</span>}
      </span>
      {soon && <span className="bt-soon" data-testid="season-line">{soon}</span>}
    </Focusable>
  );
}

export function BrandTileView({ brand, art, focusKey }: { brand: BrandDef; art: BrandArt | null; focusKey: string }) {
  const nav = useNavigate();
  const hold = useSubtiles('brand', { brand }, brand.label);
  return (
    <Focusable
      as="div"
      focusKey={focusKey}
      extraProps={hold}
      className={`brand-tile has-art brand-${brand.id} bm-${brand.look.motif}`}
      style={styleOf(brand)}
      to={`/brand/${brand.id}`}
      onEnter={() => nav(`/brand/${brand.id}`)}
      label={brand.label}
      testId={`brand-tile-${brand.id}`}
    >
      {imgUrl(art?.backgrounds?.[brand.id]) ? <img className="bt-art bt-art-img" src={imgUrl(art?.backgrounds?.[brand.id])} alt="" decoding="async" /> : <BrandScene id={brand.id} className="bt-art" look={brand.look} />}
      <span className="bt-sheen" aria-hidden="true" />
      <BrandMark brand={brand} image={art?.logos[brand.id]} className="bt-mark" />
    </Focusable>
  );
}

/** a house's own sub-tiles (Disney+ → Pixar, Marvel, Star Wars …): the same tiles as the shelf, under the page header */
export function BrandFamily({ brand }: { brand: BrandDef }) {
  const { profile } = useApp();
  const art = useBrandArt();
  const kids = !!profile?.isKids;
  const { at } = useCollectionsDate();
  // worked out from who owns what on that day (shared/catalog/owners.ts), never a typed list
  const retired = art?.retired;
  const members = useMemo(() => familyOf(brand.id, at, { kids, hidden: new Set(retired) }), [brand.id, at, kids, retired]);
  if (!members.length) return null;
  return (
    <FocusSection as="section" focusKey={`FAMILY-${brand.id}`} className="row row-brands row-family" row testId="brand-family" ariaLabel={`Inside ${brand.label}`}>
      <div className="row-head"><h2 className="row-title">Inside {brand.label}</h2></div>
      <div className="row-track brand-track">
        {members.map((b, i) => <BrandTileView key={b.id} brand={b} art={art} focusKey={`FAMILY-${brand.id}-${i}`} />)}
      </div>
    </FocusSection>
  );
}

/**
 * Seasons and holidays have a row of their own, above the brands (what is in season is what changes; the brands never do).
 * The rule behind it (shared/catalog/brands.ts seasonTiles): the season card first (Fall / Winter / Spring / Summer, always on);
 * then each holiday or observance whose window is open, most specific first (a holiday week before a month-long observance);
 * and the next major holiday as a "Coming up" card when it starts within 45 days. Major holidays open 2 weeks ahead
 * (Thanksgiving) or 3-4 (Christmas / Halloween), minor ones about a week; none stays past its day.
 */
export function SeasonShelf() {
  const { profile, source } = useApp();
  const { at } = useCollectionsDate();
  const loc = useLocation();
  const kids = !!profile?.isKids;
  const { filled, waiting } = useSeasonalFilledWait();
  const fx = source.getSeasonalFilled ? undefined : seasonFixtures(loc.search); // ?seasonFx=n: synthetic names for the e2e (mock source only)
  const seasons = useMemo(() => fx ?? seasonTiles(at, { kids, only: filled }), [fx, at, kids, filled]);
  if (!seasons.length) return null;
  // until the server says which occasions have titles, the shelf holds its height unseen (and unfocusable): the tiles then
  // appear in their final places instead of sliding when an empty occasion drops out
  return (
    <FocusSection as="section" focusKey="SEASONS" className="row row-brands row-seasons" row testId="season-shelf" ariaLabel="Seasons and holidays" style={waiting ? { visibility: 'hidden' } : undefined} focusable={!waiting}>
      <div className="row-track brand-track">
        {/* the focus key follows the tile, not its place: when the server's answer drops an empty occasion the cards move up, and a key by
            index handed "SEASONS-0" to another card while the focus engine still held it (that card never showed the focus, and the
            unmounted one sent the focus elsewhere a moment later) */}
        {seasons.map((t) => <SeasonTileView key={t.key} tile={t} focusKey={`SEASONS-${t.key}`} />)}
      </div>
    </FocusSection>
  );
}

export function BrandShelf() {
  const { profile } = useApp();
  const art = useBrandArt();
  const kids = !!profile?.isKids;
  const { at } = useCollectionsDate();
  const retired = art?.retired;
  const brands = useMemo(() => shelfBrands({ kids, at, hidden: new Set(retired) }), [kids, at, retired]);
  return (
    <>
      <SeasonShelf />
      <FocusSection as="section" focusKey="BRANDS" className="row row-brands" row testId="brand-shelf" ariaLabel="Brands">
        <div className="row-track brand-track">
          {brands.map((b, i) => (
            <BrandTileView key={b.id} brand={b} art={art} focusKey={`BRANDS-${i}`} />
          ))}
        </div>
      </FocusSection>
    </>
  );
}
