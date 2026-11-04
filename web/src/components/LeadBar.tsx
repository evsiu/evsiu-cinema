// The lead bar of a score card: two team-coloured halves split by the score (transform-only, no width animation).
// Hidden when scores are hidden, for games not started, and for results that are not a plain two-number score (sets, fields, bouts).
import type { SportGame } from '../../../shared/sports';
import { scoreShare } from '../../../shared/sports-ui';

export function leadShare(g: SportGame, hide: boolean): number | undefined {
  if (hide || g.state === 'pre' || !g.sides || g.sides[0].sets?.length || g.sides[1].sets?.length) return undefined;
  return scoreShare(g.sides[0].score, g.sides[1].score);
}

export function LeadBar({ g, hide }: { g: SportGame; hide: boolean }) {
  const s = leadShare(g, hide);
  if (s === undefined) return null;
  return (
    <span className="sx-lead" data-testid="lead-bar" aria-hidden="true">
      <i style={{ transform: `scaleX(${s.toFixed(3)})` }} />
    </span>
  );
}
