// The one search bar every "tile" page carries (a brand, a service, a genre, a collection): the same glass capsule as the
// Movies / Shows bar, on its own band under the page header. It narrows what the page already shows; Enter with nothing
// left opens the full Search.
import { FocusSection } from '../nav/spatial';
import type { HomeData } from '../../../shared/types';
import { PageFind, matchesAll } from './PageFind';

export function FindBand({ value, onChange, placeholder, focusKey, testId, global }: { value: string; onChange: (v: string) => void; placeholder: string; focusKey: string; testId: string; global?: boolean }) {
  return (
    <FocusSection focusKey={`${focusKey}-band`} className="find-band sg-seg glass-seg" row>
      <PageFind value={value} onChange={onChange} placeholder={placeholder} focusKey={focusKey} testId={testId} global={global} />
    </FocusSection>
  );
}

/** the rows of a page narrowed to the titles that match `q` (rows left empty are dropped) */
export function narrowRows(data: HomeData, q: string): HomeData {
  const t = q.trim();
  if (!t) return data;
  // each match once, in the first row that has it (a search for "toy" is not the same two posters under five headings)
  const hit = data.rows.map((r) => ({ ...r, items: r.items.filter((i) => matchesAll(t, i.title.title)) })).filter((r) => r.items.length);
  const seen = new Set<string>();
  const once = hit.map((r) => ({ ...r, items: r.items.filter((i) => !seen.has(i.title.id) && !!seen.add(i.title.id)) })).filter((r) => r.items.length);
  return { ...data, rows: once };
}
