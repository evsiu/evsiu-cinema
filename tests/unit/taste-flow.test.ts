// How a pick formed (12 Dec): which links tell the story, the bubbles' motion, and the opening formation order.
import { describe, expect, it } from 'vitest';
import { bubblesOn, flowsFor, formationEnd, formationPlan, formed, involved, popScale } from '../../web/src/components/tasteFlow';
import type { TasteMapData, TitleSummary } from '../../shared/types';

const T = (id: string) => ({ id, title: id, kind: 'movie' } as unknown as TitleSummary);
const data: TasteMapData = {
  ready: true,
  nodes: [
    { title: T('s0'), role: 'seed', score: 1, pos: [0, 0, 0] },
    { title: T('s1'), role: 'seed', score: 0.8, pos: [1, 0, 0] },
    { title: T('p2'), role: 'pick', score: 0.9, pos: [0, 1, 0] },
    { title: T('p3'), role: 'pick', score: 0.5, pos: [0, 0, 1] },
  ],
  edges: [{ a: 0, b: 2, w: 0.4, why: 'x' }, { a: 1, b: 2, w: 0.9, why: 'y' }, { a: 0, b: 3, w: 0.7, why: 'z' }, { a: 0, b: 1, w: 0.9, why: 'yours' }, { a: 3, b: 2, w: 0.9, why: 'picks' }],
};

describe('how a pick formed', () => {
  it('a pick is fed by the titles behind it, strongest first; one of yours feeds the picks it formed', () => {
    expect(flowsFor(data, 2)).toEqual([{ from: 1, to: 2, w: 0.9 }, { from: 0, to: 2, w: 0.4 }]);
    expect(flowsFor(data, 0)).toEqual([{ from: 0, to: 3, w: 0.7 }, { from: 0, to: 2, w: 0.4 }]);
    expect(flowsFor(data, 9)).toEqual([]);
    expect([...involved(data, 2)].sort()).toEqual([0, 1, 2]);
  });
  it('bubbles stay on the link, swell out of the source and melt into the target', () => {
    for (let t = 0; t < 6000; t += 37) {
      for (const b of bubblesOn(t, 1, 3)) {
        expect(b.p).toBeGreaterThanOrEqual(0);
        expect(b.p).toBeLessThanOrEqual(1);
        expect(b.s).toBeGreaterThanOrEqual(0);
        expect(b.s).toBeLessThanOrEqual(1);
      }
    }
    expect(bubblesOn(0, 0, 3).map((b) => b.p)).not.toEqual(bubblesOn(400, 0, 3).map((b) => b.p));
  });
  it('picks form best first, each popping from nothing to full size, and the opening ends', () => {
    const plan = formationPlan(data);
    expect([...plan.keys()]).toEqual([2, 3]);
    expect(plan.get(2)!).toBeLessThan(plan.get(3)!);
    expect(formed(plan, 0, 0)).toBe(1);
    expect(formed(plan, 2, 0)).toBe(0);
    expect(formed(plan, 3, formationEnd(plan))).toBe(1);
    expect(popScale(0)).toBe(0);
    expect(popScale(1)).toBe(1);
    expect(Math.max(...[0.6, 0.7, 0.8, 0.9].map(popScale))).toBeGreaterThan(1);
    expect(formationEnd(plan)).toBeLessThan(3000);
  });
});
