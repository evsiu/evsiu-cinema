// The Play button's wheel. One component for every Play / Resume / Watch again control (title page, hero, Up Next and Continue cards,
// posters in My List, episode tiles): the label, ring and time left all come from shared/resume.ts playCta, the same thresholds the
// server uses to decide where Play starts. The ring is an SVG circle lit with stroke-dasharray (pathLength 100, so the dash IS the
// percentage); it never animates its length, only the wheel's arrival (opacity + transform), and it takes its colour from the button
// (currentColor), so it follows the TV focus ring (ink on focus) and the day theme without extra rules.
import { playCta, type PlayCta } from '../../../shared/resume';

export interface PlayCtaInput {
  progress?: number;
  played?: boolean;
  runtimeSec?: number;
  /** rule hook: a profile or surface that must not reveal how far someone is (no ring, no "time left"): the button still says Resume */
  hideProgress?: boolean;
}

export function useCta(i: PlayCtaInput): PlayCta {
  const c = playCta(i);
  return i.hideProgress ? { ...c, fraction: c.kind === 'resume' ? 0 : c.fraction, left: '' } : c;
}

/** the wheel: a track, the lit arc and a glyph (play triangle, or the restart arrow once finished) */
export function PlayWheel({ cta, size = 26, className = '' }: { cta: PlayCta; size?: number; className?: string }) {
  const lit = Math.round(Math.max(0, Math.min(1, cta.fraction)) * 1000) / 10;
  return (
    <svg className={`pw pw-${cta.kind} ${className}`} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false" data-testid="play-wheel" data-kind={cta.kind} data-pct={Math.round(lit)}>
      <circle className="pw-track" cx="12" cy="12" r="10" fill="none" strokeWidth="2.4" />
      {cta.kind !== 'play' && <circle className="pw-arc" cx="12" cy="12" r="10" fill="none" strokeWidth="2.4" strokeLinecap="round" pathLength={100} strokeDasharray={`${lit} 100`} transform="rotate(-90 12 12)" />}
      {cta.kind === 'again' ? <path className="pw-glyph" d="M8.2 12a3.8 3.8 0 103.8-3.8H10M10 6.4v3.6h3.6" fill="none" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /> : <path className="pw-tri" d={cta.kind === 'play' ? 'M7.4 5.4L18 12 7.4 18.6z' : 'M9.5 7.1l6.9 4.9-6.9 4.9z'} fill="currentColor" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />}
    </svg>
  );
}

/** the label for a button: "Resume", "Play", "Watch again", with an optional suffix such as "S2 E4" */
export const ctaLabel = (cta: PlayCta, suffix = ''): string => (suffix ? `${cta.label} ${suffix}` : cta.label);
