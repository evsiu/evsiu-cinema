// Turns the output of GET /api/admin/prepare-timings (saved to a file on the NAS) into the numbers the progress model should seed from.
// Pure; used by scripts/derive-prepare-weights.ts and tests/unit/prepare-weights-report.test.ts. It invents nothing: a kind with fewer than
// `minSamples` finished preparations is reported as "keep the seed", and the seed values are only replaced by medians of real records.
import { WORK_STAGES, seedWeights, weightsFromTimings, type PrepareKind, type StageWeights, type TimingLike } from './prepare-progress';

export interface KindReport {
  kind: PrepareKind;
  weights: StageWeights;
  /** finished records of this kind that were usable (before the minimum) */
  usable: number;
  /** the seed would be replaced */
  replaces: boolean;
  /** seconds per stage that differ from the current seed: stage -> [seed, derived] */
  changes: Partial<Record<string, [number, number]>>;
}

export const KINDS: readonly PrepareKind[] = ['movie', 'episode', 'season', 'show'];

/** accepts the endpoint's JSON body ({records: [...]}) or a bare array of records */
export function recordsOf(json: unknown): TimingLike[] {
  const rows = Array.isArray(json) ? json : (json as { records?: unknown })?.records;
  if (!Array.isArray(rows)) throw new Error('expected the JSON of GET /api/admin/prepare-timings ({ "records": [...] }) or an array of records');
  return rows.filter((r): r is TimingLike => !!r && typeof r === 'object' && 'stages' in r && 'kind' in r);
}

export function deriveReport(json: unknown, minSamples = 3): KindReport[] {
  const records = recordsOf(json);
  return KINDS.map((kind) => {
    const weights = weightsFromTimings(records, kind, minSamples);
    // season / show have no seed of their own (they share the episode one) and are never written back into the seed table
    const seed = seedWeights(kind).sec;
    const changes: KindReport['changes'] = {};
    if (weights.from === 'history') for (const s of WORK_STAGES) if (Math.abs(weights.sec[s] - seed[s]) >= 0.05) changes[s] = [seed[s], Math.round(weights.sec[s] * 10) / 10];
    const ofKind = (r: TimingLike): boolean => (kind === 'movie' ? r.kind === 'movie' : kind === 'episode' ? r.kind === 'episode' && !!r.episodeId : r.kind === 'episode' && !r.episodeId);
    const usable = weights.from === 'history' ? weights.samples : records.filter((r) => ofKind(r) && r.outcome === 'ready' && r.stages.ready !== undefined).length;
    return { kind, weights, usable, replaces: weights.from === 'history' && (kind === 'movie' || kind === 'episode'), changes };
  });
}

const r1 = (n: number): number => Math.round(n * 10) / 10;

/** the text the script prints */
export function formatReport(rep: KindReport[], minSamples = 3): string {
  const out: string[] = [];
  for (const k of rep) {
    const w = k.weights;
    if (w.from !== 'history') {
      out.push(`${k.kind}: KEEP THE SEED (${k.usable} finished record${k.usable === 1 ? '' : 's'} usable, ${minSamples} needed)`);
      continue;
    }
    out.push(`${k.kind}: ${w.samples} finished preparations${w.totalP50Sec !== undefined ? `, total p50 ${r1(w.totalP50Sec)} s` : ''}${w.totalP90Sec !== undefined ? `, p90 ${r1(w.totalP90Sec)} s` : ''}`);
    out.push(`  ${WORK_STAGES.map((s) => `${s} ${r1(w.sec[s])}`).join(', ')}`);
    const ch = Object.entries(k.changes).map(([s, v]) => `${s} ${v![0]} -> ${v![1]}`);
    out.push(ch.length ? `  differs from the seed: ${ch.join(', ')}` : '  matches the seed');
  }
  const paste = rep.filter((k) => k.replaces);
  if (paste.length) {
    out.push('', '// paste into SEED in shared/prepare-progress.ts, and replace SEED_BASIS with: "median of N finished preparations, <date>"');
    for (const k of paste) out.push(`  ${k.kind}: { ${WORK_STAGES.map((s) => `${s}: ${r1(k.weights.sec[s])}`).join(', ')} },`);
    out.push('// request keeps its seed (the records cannot separate it); importing / library / verifying are the records\' refresh -> ready span split by the seed shares.');
  } else out.push('', 'Nothing to paste: keep the seed until the NAS has >= ' + minSamples + ' finished preparations per kind.');
  return out.join('\n');
}
