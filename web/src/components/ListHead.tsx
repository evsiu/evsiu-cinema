// The one header every listing page carries (Browse, a genre, Collections, a collection, a theme, My List): the thin
// page title, at most one quiet line under it, and the page's own search as a glass capsule on the same line.
// Counts and labels stay out of it (the grid says how many there are); styles/browse-glass.css.
import type { ReactNode } from 'react';
import { FocusSection } from '../nav/spatial';
import '../styles/browse-glass.css'; // loaded with the listing pages (lazy chunks), after the base styles

export function ListHead({ title, sub, children, testId }: { title: ReactNode; sub?: ReactNode; children?: ReactNode; testId?: string }) {
  return (
    <header className="list-head" data-testid={testId}>
      <div className="lh-text">
        <h1 className="page-title">{title}</h1>
        {sub && <p className="lh-sub">{sub}</p>}
      </div>
      {children && <div className="lh-tools">{children}</div>}
    </header>
  );
}

/** a row of glass capsules that lead somewhere (genres, collection groups): one line, scrolls sideways, no tiles or icons */
export function PillLane({ label, focusKey, testId, children }: { label: string; focusKey: string; testId?: string; children: ReactNode }) {
  return (
    <FocusSection focusKey={focusKey} className="pill-lane" row testId={testId}>
      <span className="pl-label">{label}</span>
      <div className="pl-track">{children}</div>
    </FocusSection>
  );
}
