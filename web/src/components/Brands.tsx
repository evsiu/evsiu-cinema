// The brand shelf (Home, under the hero) and the brand pages (/brand/:id).
//
// A Disney+-style row of frosted-glass tiles — the in-season tile first (a real film frame, not generated art), then
// the houses and services, each with its own mark — and a page per tile that keeps the Apple TV frame (hero, rows,
// glass capsules) but dresses it differently: a tinted wash, a motif, the brand's lettering. Registry and art sources:
// shared/catalog/brands.ts; the artwork itself arrives from GET /api/brands (signed proxy URLs).
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { seasonTile, shelfBrands, type BrandDef, type SeasonTile } from '../../../shared/catalog/brands';
import type { BrandArt, ImageRef } from '../../../shared/types';
import { useApp } from '../app/context';
import { Focusable, FocusSection } from '../nav/spatial';
import { Art } from './art';
import { SeasonOrnament, useCollectionsDate, useSeasonalOn } from './SeasonalDecor';

// ---------- artwork (one fetch per session; absent in sources without it → wordmarks and plain glass) ----------

let artPromise: Promise<BrandArt | null> | null = null;
export function useBrandArt(): BrandArt | null {
  const { source } = useApp();
  const [art, setArt] = useState<BrandArt | null>(null);
  useEffect(() => {
    if (!source.getBrandArt) return;
    let live = true;
    if (!artPromise) artPromise = source.getBrandArt().catch(() => ((artPromise = null), null));
    void artPromise.then((a) => live && setArt(a));
    return () => {
      live = false;
    };
  }, [source]);
  return art;
}

/** the brand's mark as a white silhouette on glass; its name in the brand's lettering when the mark can't load */
export function BrandMark({ brand, image, className = '' }: { brand: BrandDef; image?: ImageRef; className?: string }) {
  if (!image) return <span className={`brand-word brand-lt-${brand.look.lettering} ${className}`}>{brand.label}</span>;
  return <Art image={image} alt={brand.label} className={`brand-logo ${className}`} fb="text" eager w={320} />;
}

export const styleOf = (b: BrandDef) => ({ ['--b-accent' as string]: b.look.accent, ['--b-deep' as string]: b.look.deep });

// ---------- the shelf ----------

function SeasonTileView({ tile, art, focusKey }: { tile: SeasonTile; art: BrandArt | null; focusKey: string }) {
  const nav = useNavigate();
  const decor = useSeasonalOn();
  const frame = art?.seasons[tile.theme]?.find((s) => s.film === tile.art.film) ?? art?.seasons[tile.theme]?.[0];
  return (
    <Focusable
      as="div"
      focusKey={focusKey}
      className={`brand-tile brand-tile-season season-${tile.theme}${tile.live ? ' live' : ' upcoming'}`}
      onEnter={() => nav('/brand/season')}
      label={`${tile.label} — ${tile.line}`}
      testId="brand-tile-season"
    >
      {frame ? <Art image={frame.image} alt="" className="bt-photo" w={480} fb="none" /> : <span className="bt-photo bt-photo-none" aria-hidden="true" />}
      <span className="bt-shade" aria-hidden="true" />
      <span className="bt-plate">
        {decor && <SeasonOrnament theme={tile.theme} size={26} className="bt-orn" />}
        <span className="bt-text">
          <span className="bt-title">{tile.label}</span>
          <span className="bt-sub" data-testid="season-line">{tile.line}</span>
        </span>
      </span>
    </Focusable>
  );
}

function BrandTileView({ brand, art, focusKey }: { brand: BrandDef; art: BrandArt | null; focusKey: string }) {
  const nav = useNavigate();
  return (
    <Focusable
      as="div"
      focusKey={focusKey}
      className={`brand-tile brand-${brand.id} bm-${brand.look.motif}`}
      style={styleOf(brand)}
      onEnter={() => nav(`/brand/${brand.id}`)}
      label={brand.label}
      testId={`brand-tile-${brand.id}`}
    >
      <span className="bt-motif" aria-hidden="true" />
      <BrandMark brand={brand} image={art?.logos[brand.id]} className="bt-mark" />
    </Focusable>
  );
}

export function BrandShelf() {
  const { profile } = useApp();
  const { at } = useCollectionsDate();
  const art = useBrandArt();
  const kids = !!profile?.isKids;
  const season = useMemo(() => seasonTile(at, { kids }), [at, kids]);
  const brands = useMemo(() => shelfBrands({ kids }), [kids]);
  return (
    <FocusSection as="section" focusKey="BRANDS" className="row row-brands" row testId="brand-shelf" ariaLabel="Brands and seasons">
      <div className="row-track brand-track">
        <SeasonTileView tile={season} art={art} focusKey="BRANDS-0" />
        {brands.map((b, i) => (
          <BrandTileView key={b.id} brand={b} art={art} focusKey={`BRANDS-${i + 1}`} />
        ))}
      </div>
    </FocusSection>
  );
}
