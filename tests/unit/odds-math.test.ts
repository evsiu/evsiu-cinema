import { describe, it, expect } from 'vitest';
import cases from '../fixtures/models/odds_cases.json';
import { americanToDecimal, decimalToAmerican, fractionalToDecimal, devig, fromMoneylines2, fromMoneylines3, bookSum, fairDecimal, fairAmerican } from '../../shared/odds-math';

const near = (a: number, b: number, e = 1e-9) => expect(Math.abs(a - b)).toBeLessThan(e);

describe('price conversion (hand-derivable published values)', () => {
  it('American <-> decimal', () => {
    near(americanToDecimal(150)!, 2.5); near(americanToDecimal(-200)!, 1.5); near(americanToDecimal(-110)!, 1.9090909090909092); near(americanToDecimal(100)!, 2); near(americanToDecimal(-100)!, 2);
    expect(decimalToAmerican(2.5)).toBe(150); expect(decimalToAmerican(1.5)).toBe(-200); expect(decimalToAmerican(1.9090909)).toBe(-110);
  });
  it('rejects non-prices', () => { for (const x of [0, 50, -99, NaN, Infinity]) expect(americanToDecimal(x)).toBeUndefined(); expect(decimalToAmerican(1)).toBeUndefined(); });
  it('fractional', () => { near(fractionalToDecimal('5/2')!, 3.5); near(fractionalToDecimal('1/2')!, 1.5); near(fractionalToDecimal(11, 10)!, 2.1); expect(fractionalToDecimal('x')).toBeUndefined(); expect(fractionalToDecimal(1, 0)).toBeUndefined(); });
  it('round trip within rounding', () => { for (const a of [-1000, -250, -110, -105, 100, 105, 130, 275, 900]) near(decimalToAmerican(americanToDecimal(a)!)!, a, 1.0001); });
  it('fair odds', () => { near(fairDecimal(0.5)!, 2); expect(fairAmerican(0.4)).toBe(150); expect(fairAmerican(0.75)).toBe(-300); expect(fairDecimal(0)).toBeUndefined(); });
});

describe('-110 / -110 standard vig', () => {
  const m = fromMoneylines2(-110, -110)!;
  it('52.38% each, 4.76% overround, 50/50 fair', () => { near(m.implied[0]!, 0.5238095238095238); near(m.margin, 0.0476190476190476, 1e-12); near(m.fair[0]!, 0.5); near(m.fair[1]!, 0.5); });
});

describe('two-way: one side -150 / +130', () => {
  it('multiplicative by hand: 0.6/(0.6+0.43478)=0.58003', () => { const m = fromMoneylines2(-150, 130, 'multiplicative')!; near(m.implied[0]!, 0.6); near(m.implied[1]!, 100 / 230); near(m.fair[0]!, 0.6 / (0.6 + 100 / 230)); near(m.margin, 0.6 + 100 / 230 - 1); });
});

describe('three-way (soccer 1X2) regression for the old two-way bug', () => {
  const home = -125, draw = 310, away = 330; // shaped like an MLS price set
  it('draw is in the market and probabilities sum to 1', () => {
    const m = fromMoneylines3(home, draw, away)!;
    near(m.fair.reduce((a, b) => a + b, 0), 1, 1e-12);
    expect(m.fair.length).toBe(3);
    expect(m.fair[1]!).toBeGreaterThan(0.15);
  });
  it('the old two-way home chance is wrong by >5 points', () => {
    const two = fromMoneylines2(home, away)!; const three = fromMoneylines3(home, draw, away, 'multiplicative')!;
    expect(two.fair[0]! - three.fair[0]!).toBeGreaterThan(0.05);
  });
});

describe('cross-language agreement with the Python reference (60 random 2/3/4-way markets)', () => {
  for (const [i, c] of (cases as any[]).entries()) {
    it(`case ${i}`, () => {
      const raw = c.decimal.map((d: number) => 1 / d);
      const mu = devig(raw, 'multiplicative')!; const po = devig(raw, 'power')!; const sh = devig(raw, 'shin')!; const ad = devig(raw, 'additive')!;
      c.mult.forEach((v: number, j: number) => near(mu.fair[j]!, v, 1e-12));
      c.power.forEach((v: number, j: number) => near(po.fair[j]!, v, 1e-9));
      c.shin.forEach((v: number, j: number) => near(sh.fair[j]!, v, 1e-9));
      near(po.param!, c.k, 1e-7); near(sh.param!, c.z, 1e-7);
      if (c.add) c.add.forEach((v: number, j: number) => near(ad.fair[j]!, v, 1e-12)); else expect(ad.fellBackTo).toBe('multiplicative');
    });
  }
});

describe('property tests (seeded)', () => {
  let seed = 12345; const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  it('every method sums to 1 within 1e-9, stays in (0,1), preserves order', () => {
    for (let t = 0; t < 2000; t++) {
      const n = 2 + Math.floor(rnd() * 3); const w = Array.from({ length: n }, () => 0.05 + rnd()); const s = w.reduce((a, b) => a + b, 0); const mg = 0.005 + rnd() * 0.15;
      const raw = w.map((x) => (x / s) * (1 + mg)); if (Math.max(...raw) >= 0.999) continue;
      for (const meth of ['multiplicative', 'additive', 'power', 'shin'] as const) {
        const d = devig(raw, meth)!; near(d.fair.reduce((a, b) => a + b, 0), 1, 1e-9);
        d.fair.forEach((q) => { expect(q).toBeGreaterThan(0); expect(q).toBeLessThan(1); });
        for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (raw[i]! > raw[j]!) expect(d.fair[i]!).toBeGreaterThanOrEqual(d.fair[j]!);
        near(d.margin, bookSum(raw) - 1, 1e-12);
      }
    }
  });
  it('a fair book (no margin) is unchanged by every method', () => { const raw = [0.5, 0.3, 0.2]; for (const m of ['multiplicative', 'additive', 'power', 'shin'] as const) devig(raw, m)!.fair.forEach((v, i) => near(v, raw[i]!, 1e-9)); });
  it('bad input -> undefined', () => { expect(devig([0.5])).toBeUndefined(); expect(devig([0.5, -0.1])).toBeUndefined(); expect(devig([NaN, 0.5])).toBeUndefined(); expect(fromMoneylines2(0, -110)).toBeUndefined(); });
  it('shin shifts probability from long shot to favourite relative to multiplicative (favourite-longshot)', () => {
    const raw = [0.7, 0.2, 0.14]; const a = devig(raw, 'multiplicative')!.fair, b = devig(raw, 'shin')!.fair; expect(b[0]!).toBeGreaterThan(a[0]!); expect(b[2]!).toBeLessThan(a[2]!);
  });
});
