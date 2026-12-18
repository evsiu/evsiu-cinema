// Round 9: motion tokens. Every transition / animation declaration in the app's stylesheets uses a duration token or a
// literal ≥ 150 ms (press feedback and 0 s visibility switches excepted), never animates a layout property, and the
// tokens themselves have the tvOS values. `INVENTORY=1` prints the full table (BENCHMARKS.md quotes it).
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import postcss from 'postcss';

const dir = new URL('../../web/src/styles/', import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith('.css'));
type Decl = { file: string; line: number; selector: string; prop: string; value: string };

function decls(): Decl[] {
  const out: Decl[] = [];
  for (const file of files) {
    const src = readFileSync(new URL(file, dir), 'utf8').replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
    const lines = src.split('\n');
    let selector = '';
    lines.forEach((l, i) => {
      const sel = l.match(/^\s*([^{}@][^{}]*)\{\s*$/);
      if (sel) selector = sel[1].trim();
      const m = l.match(/^\s*(transition|transition-duration|animation|animation-duration)\s*:\s*(.+?);?\s*$/);
      if (m) out.push({ file, line: i + 1, selector, prop: m[1], value: m[2].replace(/;$/, '') });
    });
  }
  return out;
}

const TOKENS = readFileSync(new URL('round9.css', dir), 'utf8');
const token = (name: string) => TOKENS.match(new RegExp(`--${name}:\\s*([^;]+);`))?.[1].trim();

describe('motion tokens', () => {
  it('have the tvOS values', () => {
    expect(token('t-focus-in')).toBe('300ms');
    expect(token('t-focus-out')).toBe('200ms');
    expect(token('t-page')).toBe('400ms');
    expect(token('t-hero')).toBe('800ms');
    expect(token('t-backdrop')).toBe('600ms');
    expect(token('t-sheet')).toBe('400ms');
    expect(token('ease-out')).toBe('cubic-bezier(0.2, 0.8, 0.2, 1)');
  });

  const all = decls();
  it('no literal duration under 150 ms (press feedback, 0 s switches and infinite loops excepted)', () => {
    const bad: string[] = [];
    for (const d of all) {
      if (/press/.test(d.selector)) continue;
      for (const m of d.value.matchAll(/(?<![\w-])(\d*\.?\d+)(ms|s)\b/g)) {
        const ms = m[2] === 's' ? Number(m[1]) * 1000 : Number(m[1]);
        if (ms === 0) continue;
        // delays inside a shorthand (the 2nd time value) are not durations
        const before = d.value.slice(0, m.index);
        const segment = before.split(',').pop() ?? '';
        if (/(\d*\.?\d+)(ms|s)\b/.test(segment)) continue;
        if (ms < 150) bad.push(`${d.file}:${d.line} ${d.selector} { ${d.prop}: ${d.value} }`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('no stylesheet transitions a layout property (width / height / top / left / margin / padding): bars fill by transform', () => {
    // one-line rules too (the line scan above only sees multi-line ones). Known, left on purpose: the hero dots (round9.css
    // overrides that transition) and the volume slider's expand / knob.
    const layout = /(^|[\s,])(width|height|(min|max)-(width|height)|top|left|right|bottom|inset|margin(-[a-z]+)?|padding(-[a-z]+)?|flex-basis|all)(?=[\s,]|$)/;
    const known = new Set(['apple.css .hero-dots button', 'round10.css .vol-track-wrap', 'round10.css .vol-knob']);
    const bad: string[] = [];
    for (const file of files) {
      postcss.parse(readFileSync(new URL(file, dir), 'utf8')).walkDecls(/^transition(-property)?$/, (d) => {
        const sel = (d.parent as { selector?: string } | undefined)?.selector ?? '';
        if (layout.test(d.value) && !known.has(`${file} ${sel}`)) bad.push(`${file}:${d.source?.start?.line} ${sel} { ${d.prop}: ${d.value} }`);
      });
    }
    expect(bad).toEqual([]);
  });

  it('inventory', () => {
    if (process.env.INVENTORY) for (const d of all) console.log(`| ${d.file}:${d.line} | \`${d.selector.slice(0, 70)}\` | ${d.prop} | ${d.value} |`);
    expect(all.length).toBeGreaterThan(50);
  });
});
