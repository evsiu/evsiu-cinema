// The oldest engine we ship to is Samsung Tizen 6.5 ≈ Chromium 85 (browserslist in package.json).
// 1. CSS: the stylesheet as the build produces it (PostCSS compat pass + esbuild lowering for chrome85) has no rule a
//    Chromium-85 parser would drop for the wrong reason, and every newer feature has a fallback.
// 2. JS APIs: eslint-plugin-compat over web/src + shared finds nothing outside Chromium 85 that isn't feature-detected.
// 3. Built bundles (when present): no post-85 builtins slipped in through dependencies.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { transform } from 'esbuild';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';
import compat, { gateHover, spellOut } from '../../web/postcss-compat.mjs';

async function builtCss(): Promise<string> {
  const src = (readdirSync('web/src', { recursive: true }) as string[]).filter((f) => f.endsWith('.css')).sort().map((f) => readFileSync(join('web/src', f), 'utf8')).join('\n');
  const out = await postcss([compat()]).process(src, { from: undefined });
  return (await transform(out.css, { loader: 'css', target: 'chrome85', minify: false })).code;
}

describe('CSS for Chromium 85 (Tizen 6.5)', () => {
  it('no :focus-visible / :is / :where / :has mixed into a selector list (one unknown pseudo drops the whole rule)', async () => {
    const root = postcss.parse(await builtCss());
    const bad: string[] = [];
    root.walkRules((r) => {
      const modern = r.selectors.filter((s) => /:(focus-visible|is\(|where\(|has\()/.test(s));
      if (modern.length && modern.length !== r.selectors.length) bad.push(r.selector);
    });
    expect(bad).toEqual([]);
  });
  it('no `inset` or logical margin/padding/inset, @layer, @container, dvh/svh/lvh; color-mix always after a plain fallback', async () => {
    const root = postcss.parse(await builtCss());
    const issues: string[] = [];
    root.walkDecls((d) => {
      if (d.prop === 'inset') issues.push(`inset in ${(d.parent as postcss.Rule).selector}`);
      if (/^(margin|padding|inset)-(inline|block)/.test(d.prop)) issues.push(`${d.prop} (Chromium 87) in ${(d.parent as postcss.Rule).selector}`);
      if (/\b\d+(dvh|svh|lvh)\b/.test(d.value)) issues.push(`${d.value} in ${(d.parent as postcss.Rule).selector}`);
      // every color-mix sits in its own @supports (the plugin's work) and the rule before it has a plain value for the same property
      if (/color-mix\(/.test(d.value)) {
        const at = (d.parent as postcss.Rule).parent as postcss.AtRule;
        const before = at.type === 'atrule' && /color-mix/.test(at.params) ? (at.prev() as postcss.Rule | undefined) : undefined;
        if (!before?.nodes?.some((x) => x.type === 'decl' && x.prop === d.prop && !/color-mix/.test(x.value))) issues.push(`color-mix without fallback in ${(d.parent as postcss.Rule).selector}`);
      }
    });
    root.walkAtRules((a) => {
      if (a.name === 'layer' || a.name === 'container') issues.push(`@${a.name}`);
    });
    expect(issues).toEqual([]);
  });
  it('every aspect-ratio has an explicit-height fallback under @supports not (aspect-ratio: 1 / 1)', async () => {
    const root = postcss.parse(await builtCss());
    const users: string[] = [];
    const fallbacks = new Set<string>();
    root.walkDecls('aspect-ratio', (d) => void (d.value !== 'auto' && users.push(...(d.parent as postcss.Rule).selectors)));
    root.walkAtRules('supports', (a) => {
      if (/not \(aspect-ratio/.test(a.params)) a.walkRules((r) => r.selectors.forEach((s) => fallbacks.add(s)));
    });
    expect(users.length).toBeGreaterThan(0);
    expect(users.filter((u) => !fallbacks.has(u))).toEqual([]);
  });
  it('a TV rule written with :is() / :where() also exists spelled out, for engines that skip it', async () => {
    expect(spellOut('html.layout-tv :is(.a, .b:not(.on)) small')).toEqual(['html.layout-tv .a small', 'html.layout-tv .b:not(.on) small'].map((x, i) => (i ? x : 'html.layout-tv .a:not(._) small')));
    expect(spellOut('.x:where(.y):is(:hover, :active)')).toEqual(['.x.y:hover', '.x.y:active']);
    expect(spellOut('.t:not(.is-focused):not(:focus-visible)')).toEqual(['.t:not(.is-focused)']);
    expect(spellOut('.a:is(b)')).toBeNull();
    const root = postcss.parse(await builtCss());
    const missing: string[] = [];
    const spelled = new Set<string>();
    root.walkAtRules('supports', (a) => {
      if (/not selector\(/.test(a.params)) a.walkRules((r) => r.selectors.forEach((s) => spelled.add(s.replace(/\s+/g, ' '))));
    });
    root.walkRules((r) => {
      for (const s of r.selectors) if (/^html\.layout-tv.*:(is|where)\(/.test(s) && !(spellOut(s) ?? ['-']).every((x) => spelled.has(x.replace(/\s+/g, ' ')))) missing.push(s);
    });
    expect(spelled.size).toBeGreaterThan(50);
    expect(missing).toEqual([]);
  });
  it('the focus ring is a shadow where an outline would be square (before Chromium 94)', async () => {
    const css = (await postcss([compat()]).process(".x[data-focused='true'] { outline: 3px solid rgba(1, 2, 3, 0.5); outline-offset: 2px; box-shadow: var(--glow); }", { from: undefined })).css.replace(/\s+/g, ' ');
    expect(css).toContain("@supports not (accent-color: auto) { .x[data-focused='true'] { outline-color: transparent !important; box-shadow: 0 0 0 3px rgba(1, 2, 3, 0.5), var(--glow) !important");
  });
  it('every :hover is off in D-pad mode (html.kbd): one highlight at a time, Chromium 85 safe', async () => {
    expect(gateHover('.card:hover .card-art')).toBe('html:not(.kbd) .card:hover .card-art');
    expect(gateHover("html.glass-lite .x:hover")).toBe('html.glass-lite:not(.kbd) .x:hover');
    expect(gateHover(":root:not([data-theme='day']) .tab:hover")).toBe(":root:not([data-theme='day']):not(.kbd) .tab:hover");
    expect(gateHover('html:not(.kbd) .tile:hover')).toBe('html:not(.kbd) .tile:hover');
    const css = ['tokens', 'app', 'appletv', 'zl-black-glass', 'brands', 'seasonal'].map((f) => readFileSync(`web/src/styles/${f}.css`, 'utf8')).join('\n');
    const root = postcss.parse((await postcss([compat()]).process(css, { from: undefined })).css);
    const open: string[] = [];
    root.walkRules((r) => r.selectors.forEach((s) => s.includes(':hover') && !/\.kbd\b/.test(s) && open.push(s)));
    expect(open).toEqual([]);
  });
});

describe('JS APIs for Chromium 85', () => {
  it('eslint-plugin-compat: no unsupported Web API without a runtime guard', async () => {
    const { ESLint } = await import('eslint');
    const eslint = new ESLint({ overrideConfigFile: 'eslint.compat.config.mjs' });
    const results = await eslint.lintFiles(['web/src', 'shared']);
    const errors = results.flatMap((r) => r.messages.filter((m) => m.severity === 2).map((m) => `${r.filePath}:${m.line} ${m.message}`));
    expect(errors).toEqual([]);
  }, 60_000);
  it('built bundles contain no post-Chromium-85 builtins (checked when dist/ exists)', () => {
    const files = [
      ...(existsSync('dist/web/assets') ? readdirSync('dist/web/assets').filter((f) => f.endsWith('.js')).map((f) => join('dist/web/assets', f)) : []),
      ...(existsSync('dist/tizen/assets') ? readdirSync('dist/tizen/assets').filter((f) => f.endsWith('.js')).map((f) => join('dist/tizen/assets', f)) : []),
    ];
    const forbidden: [string, RegExp][] = [
      ['Array.prototype.at', /(?<![.\w$])[\w$)\]]\.at\(/],
      ['structuredClone', /\bstructuredClone\(/],
      ['Object.hasOwn', /\bObject\.hasOwn\(/],
      ['findLast', /\.findLast(Index)?\(/],
      ['Element.replaceChildren', /\.replaceChildren\(/],
      ['AbortSignal.timeout', /AbortSignal\.timeout\(/],
      ['toSorted/toReversed/toSpliced', /\.to(Sorted|Reversed|Spliced)\(/],
      ['Array.fromAsync', /Array\.fromAsync\(/],
    ];
    const hits: string[] = [];
    for (const f of files) {
      const code = readFileSync(f, 'utf8');
      for (const [name, re] of forbidden) {
        // structuredClone comes from DiceBear's core; shared/structured-clone-polyfill.ts (marker in the bundle) supplies it on old engines
        if (name === 'structuredClone' && /\.structuredClone\s*=[^=]/.test(code)) continue;
        if (re.test(code)) hits.push(`${f}: ${name}`);
      }
    }
    expect(hits).toEqual([]);
  });
});

describe('every stylesheet after the compat pass (Chromium 83 on the Zidoo, 85 on Tizen)', () => {
  it('no logical margin/padding/inset properties left (Chromium 87): they would be dropped, losing centring and padding', async () => {
    const files: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) walk(join(d, e.name));
        else if (e.name.endsWith('.css')) files.push(join(d, e.name));
      }
    };
    walk('web/src');
    const left: string[] = [];
    for (const f of files) {
      const out = await postcss([compat()]).process(readFileSync(f, 'utf8'), { from: f });
      out.root.walkDecls((d) => {
        if (/^(margin|padding|inset)-(inline|block)/.test(d.prop) || d.prop === 'inset') left.push(`${f}: ${d.prop}`);
      });
    }
    expect(left).toEqual([]);
  });
});
