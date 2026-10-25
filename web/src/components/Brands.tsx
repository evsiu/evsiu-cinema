// The brand shelf (Home, under the hero) and the brand pages (/brand/:id).
//
// A Disney+-style row of frosted-glass tiles — the in-season tile first (an illustrated scene), then
// the houses and services, each with its own mark over a real still from one of its titles — and a page per tile that keeps the Apple TV frame (hero, rows,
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
import { SeasonScene } from './SeasonScene';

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

// ---------- a real still behind each tile: the first title of the brand's own service page or collection ----------

const stills = new Map<string, ImageRef | null>();
type StillSource = ReturnType<typeof useApp>['source'];

async function stillFor(source: StillSource, brand: BrandDef): Promise<ImageRef | null> {
  try {
    if (brand.service) {
      const svc = await source.getService(brand.service);
      return svc.hero[0]?.backdrop ?? svc.rows.find((r) => r.items.length)?.items[0]?.title.backdrop ?? null;
    }
    const id = brand.collections[0];
    if (!id || !source.getCuratedCollection) return null;
    const r = await source.getCuratedCollection(id, { limit: 6 });
    return r.row?.items[0]?.title.backdrop ?? null;
  } catch {
    return null;
  }
}

/** brandId → still, filled in as the answers arrive (three at a time, nothing waits on them; tiles keep their gradient until then) */
function useBrandStills(brands: BrandDef[], profileId: string | undefined): Record<string, ImageRef> {
  const { source } = useApp();
  const [, bump] = useState(0);
  useEffect(() => {
    let live = true;
    const todo = brands.filter((b) => !stills.has(`${profileId}:${b.id}`));
    const worker = async () => {
      for (let b = todo.shift(); b && live; b = todo.shift()) {
        stills.set(`${profileId}:${b.id}`, await stillFor(source, b));
        if (live) bump((n) => n + 1);
      }
    };
    void Promise.all([worker(), worker(), worker()]);
    return () => {
      live = false;
    };
  }, [source, profileId, brands]);
  const out: Record<string, ImageRef> = {};
  for (const b of brands) {
    const im = stills.get(`${profileId}:${b.id}`);
    if (im) out[b.id] = im;
  }
  return out;
}

// ---------- the shelf ----------

function SeasonTileView({ tile, focusKey }: { tile: SeasonTile; focusKey: string }) {
  const nav = useNavigate();
  const decor = useSeasonalOn();
  return (
    <Focusable
      as="div"
      focusKey={focusKey}
      className={`brand-tile brand-tile-season season-${tile.theme}${tile.live ? ' live' : ' upcoming'}`}
      onEnter={() => nav('/brand/season')}
      label={`${tile.label} — ${tile.line}`}
      testId="brand-tile-season"
    >
      <SeasonScene theme={tile.theme} className="bt-photo" />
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

function BrandTileView({ brand, art, still, focusKey }: { brand: BrandDef; art: BrandArt | null; still?: ImageRef; focusKey: string }) {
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
      {still && <Art image={still} className="bt-still" fb="none" w={480} />}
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
  const stillOf = useBrandStills(brands, profile?.id);
  return (
    <FocusSection as="section" focusKey="BRANDS" className="row row-brands" row testId="brand-shelf" ariaLabel="Brands and seasons">
      <div className="row-track brand-track">
        <SeasonTileView tile={season} focusKey="BRANDS-0" />
        {brands.map((b, i) => (
          <BrandTileView key={b.id} brand={b} art={art} still={stillOf[b.id]} focusKey={`BRANDS-${i + 1}`} />
        ))}
      </div>
    </FocusSection>
  );
}
