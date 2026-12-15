// The action band under a catalog page's banner: Browse all · Language · Search, one glass capsule. Movies, TV Shows and every
// tile page with a banner (a studio / service / franchise / holiday tile, a service page) use this one band, so it sits in the
// same place, at the same size, with the same three controls everywhere (Edison, 15 Dec 2026: "the tile search bars are not
// placed like the Movies and Shows one; shouldn't they have Browse all and Language too?"). Browse all opens the whole of what
// the page is about as a grid with filters; Language opens that grid with its language list already open.
// the segmented-glass look (.sg-seg / .glass-seg / .kind-actions .seg) lives in sports.css: Movies / Shows load it too, so every page's band is the same size
import '../styles/sports.css';
import { useNavigate } from 'react-router-dom';
import { Focusable, FocusSection } from '../nav/spatial';
import { Icon } from './Icon';
import { PageFind, type PageFindProps } from './PageFind';

export interface CatalogActionsProps {
  /** focus keys start with this (`KIND-movie` → KIND-movie-browse / -lang / -find) */
  keyBase: string;
  /** the Browse link for everything this page is about, without `pick` (`/browse?kind=movie`, `/browse?tile=marvel`) */
  browse: string;
  /** what Browse all reads out ("Browse all movies", "Browse all of Marvel Studios") */
  browseLabel: string;
  /** the visible words on the Browse button */
  browseText?: string;
  testIds?: { browse?: string; lang?: string };
  find: Omit<PageFindProps, 'focusKey'>;
}

export function CatalogActions({ keyBase, browse, browseLabel, browseText = 'Browse all', testIds, find }: CatalogActionsProps) {
  const nav = useNavigate();
  const lang = `${browse}${browse.includes('?') ? '&' : '?'}pick=language`;
  return (
    <FocusSection focusKey={`${keyBase}-actions`} className="kind-actions sg-seg glass-seg" row testId={`${keyBase.toLowerCase()}-actions`}>
      <Focusable className="seg" focusKey={`${keyBase}-browse`} onEnter={() => nav(browse)} testId={testIds?.browse ?? 'browse-all'} label={browseLabel}>
        <Icon name="grid" size={18} /> <span className="seg-label">{browseText}</span>
      </Focusable>
      <Focusable className="seg" focusKey={`${keyBase}-lang`} onEnter={() => nav(lang)} testId={testIds?.lang ?? 'catalog-language'} label="Filter by language">
        <Icon name="filter" size={18} /> <span className="seg-label">Language</span>
      </Focusable>
      <PageFind {...find} focusKey={`${keyBase}-find`} />
    </FocusSection>
  );
}
