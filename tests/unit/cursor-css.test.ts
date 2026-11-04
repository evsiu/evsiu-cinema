// The D-pad focus of the player bars (web/src/styles/player-glass.css) must not be overridable by an older / later rule.
// Owner request 2026-11-03: the "circle in circle" look (ring + dark gap + disc) is gone everywhere EXCEPT the play-bar scrub thumb
// (web .vp-head, native ScrubBar ring + dot); every other control gets a lit glass capsule. The rules below are pinned:
//  - every control that can take focus in a player bar has a rule in player-glass.css with the lit-glass-capsule stack (no ring / gap),
//  - no other stylesheet styles the focus state of those controls (the old cream-pill rules are gone),
//  - nothing sets those box-shadows with !important, and nothing in a TV layout puts a filter on the cursor,
//  - the focused scrubber never scales the track (the playhead and the time bubble are its children and were stretched).
import { readFileSync, readdirSync } from 'node:fs';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const dir = 'web/src/styles/';
const files = readdirSync(dir).filter((f) => f.endsWith('.css'));
const css = (f: string) => readFileSync(dir + f, 'utf8');
type R = { file: string; selector: string; decls: Map<string, { value: string; important: boolean }>; order: number };
const rules: R[] = [];
let order = 0;
for (const f of files) {
  postcss.parse(css(f)).walkRules((r) => {
    if (r.parent && r.parent.type === 'atrule' && /keyframes/.test((r.parent as postcss.AtRule).name)) return;
    const decls = new Map<string, { value: string; important: boolean }>();
    r.walkDecls((d) => void decls.set(d.prop, { value: d.value, important: d.important }));
    for (const selector of r.selectors) rules.push({ file: f, selector: selector.replace(/\s+/g, ' ').trim(), decls, order: order++ });
  });
}

/** [ids, classes/attrs/pseudo-classes, elements] */
function specificity(sel: string): [number, number, number] {
  const s = sel.replace(/::?[\w-]+\([^)]*\)/g, (m) => (/^:not\(/.test(m) ? m.slice(5, -1).replace(/^/, '.') : '.x'));
  const ids = (s.match(/#[\w-]+/g) ?? []).length;
  const cls = (s.match(/\.[\w-]+|\[[^\]]+\]|:(?!:)[\w-]+/g) ?? []).length;
  const el = (s.match(/(^|[\s>+~])[a-z][\w-]*/g) ?? []).length + (s.match(/::[\w-]+/g) ?? []).length;
  return [ids, cls, el];
}
const gte = (a: number[], b: number[]) => a[0] > b[0] || (a[0] === b[0] && (a[1] > b[1] || (a[1] === b[1] && a[2] >= b[2])));
const layers = (v: string) => v.split(/,(?![^(]*\))/).map((x) => x.trim()).filter(Boolean);

const CONTROLS = ['vp-btn', 'vp-strip-tab', 'vp-skip', 'vp-opt', 'vp-scrubber', 'vp-cast-item'];
const focusRule = (cls: string) => rules.filter((r) => r.file === 'player-glass.css' && r.selector.includes(`.${cls}`) && r.selector.includes('.is-focused') && !r.selector.includes('::') && r.decls.has('box-shadow') && !/layout-tv|glass-lite|:not\(/.test(r.selector));

describe('player focus CSS (lit glass capsule; only the scrub head keeps ring + dot)', () => {
  it.each(CONTROLS.filter((c) => c !== 'vp-scrubber'))('%s: focused rule in player-glass.css with the lit edge + lift and the glass fill, no ring / gap / halo', (c) => {
    const r = focusRule(c);
    expect(r.length, `no focus rule for .${c}`).toBeGreaterThan(0);
    const bs = r[0]!.decls.get('box-shadow')!.value;
    expect(bs).toContain('--pg-edge');
    expect(bs).not.toMatch(/--pg-(gap|ring|halo|r1|r2)\b/);
    expect(r[0]!.decls.get('background')!.value).toContain('--pg-focus-fill');
  });

  it('no concentric tokens left outside the scrub head: --pg-gap / --pg-r1 / --pg-r2 / --pg-bezel are gone, --pg-ring(-w) / --pg-halo are used by .vp-head only', () => {
    const all = css('player-glass.css');
    expect(all).not.toMatch(/--pg-(gap|gap-w|r1|r2|bezel)\b/);
    const users = rules.filter((r) => r.file === 'player-glass.css' && [...r.decls.values()].some((d) => /--pg-(ring|halo)/.test(d.value)));
    for (const u of users) expect(u.selector, u.selector).toMatch(/vp-head/);
    for (const m of all.matchAll(/--pg-ring-w:\s*(\d+)px/g)) expect(Number(m[1])).toBeGreaterThanOrEqual(3);
  });

  it('the scrub head is a ring around a dot: focused head has opacity 1, a >= 3px border and an inner dot pseudo-element', () => {
    const head = rules.filter((r) => r.file === 'player-glass.css' && /is-focused \.vp-head$/.test(r.selector));
    expect(head.length).toBeGreaterThan(0);
    const d = head[0]!.decls;
    expect(d.get('opacity')?.value).toBe('1');
    expect(d.get('border')?.value).toMatch(/var\(--pg-ring-w\)|[3-9]px/);
    expect(d.get('transform')?.value).toMatch(/scale\(1\.[3-9]/);
    expect(rules.some((r) => r.file === 'player-glass.css' && /\.vp-head::before$/.test(r.selector) && r.decls.has('position'))).toBe(true);
  });

  it('TV layouts: the scrub head is one slim pill (taller than wide), no inner dot, no accent colour', () => {
    const tvHead = rules.filter((r) => r.file === 'player-glass.css' && /^html\.layout-tv \.vp \.vp-head$/.test(r.selector)).pop();
    expect(tvHead).toBeTruthy();
    expect(parseFloat(tvHead!.decls.get('height')!.value)).toBeGreaterThan(parseFloat(tvHead!.decls.get('width')!.value));
    expect(tvHead!.decls.get('border-radius')!.value).toMatch(/\dpx/);
    const dot = rules.filter((r) => r.file === 'player-glass.css' && /layout-tv.*\.vp-head::before$/.test(r.selector));
    expect(dot.some((r) => r.decls.get('display')?.value === 'none')).toBe(true);
  });

  it('no other stylesheet styles the focus state of these controls (old cream-pill rules are gone)', () => {
    const stray = rules.filter((r) => r.file !== 'player-glass.css' && !r.selector.includes('::') && CONTROLS.some((c) => r.selector.includes(`.${c}`)) && /\.is-focused|\.focused/.test(r.selector) && /\.vp-(btn|strip-tab|skip|opt|cast-item|scrubber)(\.is-focused|\.focused)/.test(r.selector) && [...r.decls.keys()].some((p) => /^(background|background-color|box-shadow|color|transform|outline)$/.test(p)));
    expect(stray.map((r) => `${r.file}: ${r.selector}`)).toEqual([]);
  });

  it('nothing sets box-shadow / background / transform with !important on a focusable player control', () => {
    const bad = rules.filter((r) => CONTROLS.some((c) => r.selector.includes(`.${c}`)) && [...r.decls.entries()].some(([p, v]) => v.important && /^(box-shadow|background|background-image|transform|opacity)$/.test(p)));
    expect(bad.map((r) => `${r.file}: ${r.selector}`)).toEqual([]);
  });

  it('every focus selector out-ranks the generic .focusable.is-focused / .btn.is-focused rules', () => {
    for (const c of CONTROLS.filter((x) => x !== 'vp-scrubber')) {
      const r = focusRule(c)[0]!;
      expect(gte(specificity(r.selector), [0, 4, 1]), r.selector).toBe(true);
      const rivals = rules.filter((x) => x.file !== 'player-glass.css' && x.decls.has('box-shadow') && /\.is-focused/.test(x.selector) && x.selector.includes(`.${c}`));
      for (const x of rivals) expect(gte(specificity(r.selector), specificity(x.selector)), `${x.file}: ${x.selector}`).toBe(true);
    }
  });

  it('the focused scrubber never scales its track (the head and the time bubble are children of the track)', () => {
    const bad = rules.filter((r) => /vp-scrubber[^,]*\.vp-track$/.test(r.selector) && /is-focused/.test(r.selector) && r.decls.get('transform') && !/^none$/.test(r.decls.get('transform')!.value));
    expect(bad.map((r) => `${r.file}: ${r.selector} ${r.decls.get('transform')!.value}`)).toEqual([]);
  });

  it('TV layout and glass-lite: no filter / backdrop-filter on the cursor, no :is / :where / :has / inset / aspect-ratio / dvh in player-glass.css', () => {
    const pg = postcss.parse(css('player-glass.css'));
    const bad: string[] = [];
    pg.walkRules((r) => {
      const sel = r.selector;
      r.walkDecls((d) => {
        if (/:(is|where|has)\(/.test(sel)) bad.push(`modern pseudo in ${sel}`);
        if (d.prop === 'inset' || d.prop === 'aspect-ratio' || /\b\d+(dvh|svh|lvh)\b/.test(d.value)) bad.push(`${d.prop} in ${sel}`);
        if (/backdrop-filter|^filter$/.test(d.prop) && d.value !== 'none' && /focusable|is-focused/.test(sel) && !/:not\(\.layout-tv\)/.test(sel) && /layout-tv/.test(sel)) bad.push(`${d.prop} on ${sel}`);
      });
    });
    expect(bad).toEqual([]);
    // the playhead has no backdrop-filter on TV layouts
    expect(rules.some((r) => r.file === 'player-glass.css' && /layout-tv \.vp \.vp-head/.test(r.selector) && r.decls.get('backdrop-filter')?.value === 'none')).toBe(true);
  });

  it('the Live bar and Multiview reuse the same controls (.vp-btn) and so the same cursor', () => {
    const live = readFileSync('web/src/player/LiveBar.tsx', 'utf8');
    const mv = readFileSync('web/src/pages/extras.tsx', 'utf8');
    expect(live).toContain('className="vp-btn"');
    expect(mv).toContain('className="vp-btn"');
    // not scoped under .vp: Multiview's bar is outside the player root
    expect(focusRule('vp-btn')[0]!.selector.startsWith('html.kbd .vp-btn')).toBe(true);
  });
});

describe('native Fire TV / Android TV focus (clients/android-tv)', () => {
  const res = 'clients/android-tv/app/src/main/res/';
  it('icon buttons and capsules have a focused state that is ONE lit glass shape: no ring, no gap layer', () => {
    for (const f of ['icon_button.xml', 'capsule.xml']) {
      const x = readFileSync(res + 'drawable/' + f, 'utf8');
      const focused = x.slice(x.indexOf('state_focused="true"'), x.indexOf('</item>', x.indexOf('state_focused="true"')));
      expect(focused).not.toContain('layer-list');
      expect(focused).not.toContain('@color/cursor_gap');
      expect((focused.match(/<shape/g) ?? []).length).toBe(1);
      expect(focused).toMatch(/<stroke android:width="1dp"/);
    }
    expect(readFileSync(res + 'values/themes.xml', 'utf8')).toMatch(/Evsiu\.IconButton[\s\S]*?@drawable\/icon_button/);
  });
  it('the scrub bar thumb is ONE glass pill (no ring, no dot, no accent colour) whenever it has focus', () => {
    const k = readFileSync('clients/android-tv/app/src/main/java/com/evsiu/cinema/tv/ScrubBar.kt', 'utf8');
    expect(k).toContain('thumbPill');
    expect(k).not.toContain('thumbRing');
    expect(k).not.toContain('thumbDot');
    expect(k).not.toContain('drawCircle');
    expect(k).not.toContain('R.color.seal');
    expect(k).toMatch(/grow > 0f \|\| s != null/);
  });
});
