// How a pick formed, shown on the Map (Edison, 12 Dec: "show which nodes contribute to it ... the known nodes transition into forming
// the recommendation node ... a cool bubble effect like the bubble loader"). Pure timing and geometry here, shared by the 2D canvas and
// the 3D scene, so both tell the same story and it can be tested without a screen:
//  - on a pick: small bubbles in each contributing title's colour leave it, travel its link and merge into the pick (the reason it's here)
//  - on one of yours: its bubbles travel out to the picks it helped form
//  - when the Map opens: the picks form one after another, each fed by its titles' bubbles, then settle
import type { TasteMapData } from '../../../shared/types';

export interface Flow {
  /** node the bubbles leave */
  from: number;
  /** node they merge into */
  to: number;
  /** the link's strength 0..1 (a stronger reason sends bigger bubbles) */
  w: number;
}

/** the links that explain the selected node: into a pick from the titles behind it, out of one of yours to the picks it formed */
export function flowsFor(data: TasteMapData, sel: number, max = 8): Flow[] {
  const n = data.nodes[sel];
  if (!n) return [];
  const pick = n.role === 'pick';
  // only the links that formed a pick: one of yours -> a pick (links between two of yours, or two picks, show nearness, not cause)
  const forming = (e: TasteMapData['edges'][number]) => data.nodes[e.a]?.role === 'seed' && data.nodes[e.b]?.role === 'pick';
  return data.edges
    .filter((e) => forming(e) && (pick ? e.b === sel : e.a === sel))
    .sort((x, y) => y.w - x.w)
    .slice(0, max)
    .map((e) => ({ from: e.a, to: e.b, w: e.w }));
}

/** the nodes that take part in the selected node's story (it, and both ends of its flows) */
export function involved(data: TasteMapData, sel: number): Set<number> {
  const out = new Set<number>([sel]);
  for (const f of flowsFor(data, sel)) {
    out.add(f.from);
    out.add(f.to);
  }
  return out;
}

export const FLOW_MS = 1500;
const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

/**
 * The bubbles on one flow at time `t` (ms): `per` bubbles spaced along the link, each eased from start to end, growing as it leaves
 * and shrinking as it merges. k = the flow's index (staggers the flows so they don't move in lockstep).
 */
export function bubblesOn(t: number, k: number, per: number): { p: number; s: number }[] {
  const out: { p: number; s: number }[] = [];
  for (let j = 0; j < per; j++) {
    const ph = (((t / FLOW_MS + j / per + k * 0.17) % 1) + 1) % 1;
    const p = ease(ph);
    // swell out of the source, full in the middle, melt into the target
    const s = Math.sin(Math.PI * Math.min(1, ph * 1.15)) ** 0.7;
    out.push({ p, s });
  }
  return out;
}

/** when the Map opens: the order picks form in (best first) and when each starts, ms after opening; yours are there from the start */
export function formationPlan(data: TasteMapData, spanMs = 1800): Map<number, number> {
  const picks = data.nodes.map((n, i) => ({ n, i })).filter((x) => x.n.role === 'pick').sort((a, b) => b.n.score - a.n.score || a.i - b.i);
  const step = picks.length > 1 ? Math.min(90, spanMs / picks.length) : 0;
  return new Map(picks.map((x, r) => [x.i, 250 + r * step]));
}

export const FORM_MS = 700;
/** a pick's formation 0..1 at `t` ms after opening (1 = formed; nodes not in the plan are always 1) */
export function formed(plan: Map<number, number>, i: number, t: number): number {
  const at = plan.get(i);
  if (at === undefined) return 1;
  return Math.max(0, Math.min(1, (t - at) / FORM_MS));
}

/** scale with a small overshoot as a pick forms (it "pops" into being, like the loader's bubbles joining) */
export function popScale(f: number): number {
  if (f <= 0) return 0;
  if (f >= 1) return 1;
  const c = 1.9;
  const x = f - 1;
  return 1 + (c + 1) * x ** 3 + c * x ** 2;
}

/** the time the whole opening formation takes (after it, nothing animates unless a node is selected) */
export function formationEnd(plan: Map<number, number>): number {
  let end = 0;
  for (const at of plan.values()) end = Math.max(end, at + FORM_MS);
  return end;
}
