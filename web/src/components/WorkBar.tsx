// The one progress bar for long jobs (Settings › Setup: updates, provider and storage changes, tests, restarts; Watch
// replay). Thin Liquid Glass track, white fill, no border, no numbers.
// Honest: the fill is only ever a measured share (shared/progress.ts barFill): a step that can't be measured shows as a
// soft light moving through that step's stretch instead of a made-up percentage. With no progress at all (a quick call)
// the light moves through the whole track. Transform and opacity only, so it costs the Fire TV nothing but compositing.
import type { CSSProperties } from 'react';
import { barFill, type JobProgress } from '../../../shared/progress';
import '../styles/work-bar.css';

export function WorkBar({ progress, label, className = '', testId }: { progress?: Partial<JobProgress>; label?: string; className?: string; testId?: string }) {
  const { fill, run } = barFill(progress);
  const text = label ?? progress?.label ?? 'Working';
  const measured = !run;
  return (
    <span
      className={`work-bar ${className}`.trim()}
      role="progressbar"
      aria-label={text}
      aria-valuemin={measured ? 0 : undefined}
      aria-valuemax={measured ? 100 : undefined}
      aria-valuenow={measured ? Math.round(fill * 100) : undefined}
      aria-valuetext={progress?.steps && progress.steps > 1 ? `${text}, step ${progress.step} of ${progress.steps}` : text}
      data-testid={testId}
    >
      <span className="work-bar-fill" style={{ transform: `scaleX(${fill})` }} />
      {run && (
        <span className="work-bar-run" style={{ left: `${run[0] * 100}%`, width: `${(run[1] - run[0]) * 100}%` } as CSSProperties}>
          <span />
        </span>
      )}
    </span>
  );
}

/** the label under a running job: its words, and where it is when it has several steps ("Building · 3 of 6") */
export function workLine(p: Partial<JobProgress> | undefined, fallback: string): string {
  if (!p?.label) return fallback;
  return p.steps && p.steps > 1 ? `${p.label} · ${p.step} of ${p.steps}` : p.label;
}
