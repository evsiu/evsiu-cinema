// A long job's progress, as the server reports it and the WorkBar (web/src/components/WorkBar.tsx) draws it.
// Honest by construction: `frac` is only ever a measured share (image layers pulled, build steps finished, services
// connected); a step we can't measure has no `frac` and the bar shows that step as working instead of a made-up number.

export interface JobProgress {
  /** 1-based step now running */
  step: number;
  steps: number;
  /** a few words: "Downloading", "Building", "Connecting the services" */
  label: string;
  /** the measured share of this step that is done (0-1); left out when it can't be measured */
  frac?: number;
}

/** what the bar shows: the filled share, and the stretch still running (shown as moving light) when it isn't measured */
export function barFill(p: { step?: number; steps?: number; frac?: number } | undefined): { fill: number; run?: [number, number] } {
  const c = (x: number) => Math.max(0, Math.min(1, x));
  if (!p) return { fill: 0, run: [0, 1] };
  const steps = Math.max(1, Math.floor(p.steps ?? 1));
  const step = Math.max(1, Math.min(steps, Math.floor(p.step ?? 1)));
  const base = (step - 1) / steps;
  const seg = 1 / steps;
  if (typeof p.frac === 'number' && Number.isFinite(p.frac)) return { fill: c(base + seg * c(p.frac)) };
  return { fill: base, run: [base, base + seg] };
}

/** a progress file the updater wrote: checked field by field, stale after `maxAgeMs` (an updater that died mid-job) */
export function parseProgress(raw: unknown, now = Date.now(), maxAgeMs = 20 * 60_000): JobProgress | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const n = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);
  const step = n(r.step);
  const steps = n(r.steps);
  const at = n(r.at);
  if (!step || !steps || step < 1 || steps < 1 || step > steps || steps > 20) return undefined;
  if (at === undefined || now - at > maxAgeMs) return undefined;
  const label = typeof r.label === 'string' ? r.label.replace(/[^\w .,'’()-]/g, '').slice(0, 60) : '';
  const frac = n(r.frac);
  return { step, steps, label, ...(frac !== undefined && frac >= 0 && frac <= 1 ? { frac } : {}) };
}
