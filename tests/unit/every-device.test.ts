// "If I say we need a new feature, it's for all devices" (Edison, 21 Dec 2026). The web app is one build for every device, so a page
// or feature made there reaches them all. These checks hold the places where a device could be left out without anyone noticing:
// the bridge to the native apps (three copies: page, Android app, the Zidoo's GeckoView) and the pages opened on the Zidoo's engine.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { matchPath } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { NOT_PAGES, PAGES } from '../../e2e-engines/pages';

const read = (p: string) => readFileSync(resolve(__dirname, '../..', p), 'utf8');
const APP = 'clients/android-tv/app/src';
const kotlin = read(`${APP}/main/java/com/evsiu/cinema/tv/NativeBridge.kt`);
const gecko = read(`${APP}/gecko/assets/evsiu-bridge/bridge.js`);

/** `name?(args): type;` members of a TypeScript type, from its first line to the closing brace */
function members(src: string, head: string): { name: string; optional: boolean; returns: string }[] {
  const at = src.indexOf(head);
  expect(at, `${head} not found`).toBeGreaterThan(-1);
  const body = src.slice(at, src.indexOf('\n}', at));
  return [...body.matchAll(/^ {2}(\w+)(\??)\([^)]*\): ([^;]+);/gm)].map((m) => ({ name: m[1], optional: m[2] === '?', returns: m[3] }));
}
const list = (src: string, name: string) => [...(new RegExp(`const ${name} = [[{]([\\s\\S]*?)[\\]}];`).exec(src)?.[1] ?? '').matchAll(/'(\w+)'|(\w+):/g)].map((m) => m[1] ?? m[2]);

const page = [...members(read('web/src/native/bridge.ts'), 'interface EvsiuNative {'), ...members(read('web/src/native/nativePreview.ts'), 'type PvNative = {')];
/** answered by the Gecko bridge itself */
const called = page.filter((m) => m.name !== 'ready');

describe('native bridge: a method the page uses exists on every Android TV app, the Zidoo included', () => {
  const annotated = [...kotlin.matchAll(/@JavascriptInterface\s+fun (\w+)\(/g)].map((m) => m[1]);
  const dispatched = [...kotlin.slice(kotlin.indexOf('fun call(')).matchAll(/^\s+"(\w+)" -> /gm)].map((m) => m[1]);
  const methods = list(gecko, 'METHODS');

  it('reads all four lists', () => {
    for (const l of [called, annotated, dispatched, methods]) expect(l.length).toBeGreaterThan(20);
  });

  it.each(called.map((m) => m.name))('%s', (name) => {
    expect(annotated, `${name}() is missing in NativeBridge.kt (Fire TV, Google TV)`).toContain(name);
    expect(dispatched, `${name}() is missing in NativeBridge.call() (the Zidoo)`).toContain(name);
    expect(methods, `${name}() is missing in METHODS of gecko/assets/evsiu-bridge/bridge.js (the Zidoo)`).toContain(name);
  });

  it('the app offers nothing the Zidoo lacks', () => {
    expect([...annotated].sort()).toEqual([...dispatched].sort());
    expect([...annotated].sort()).toEqual([...methods].sort());
  });

  it('a method that answers has an answer in the Zidoo bridge, which can only answer from a copy', () => {
    const answers = [...list(gecko, 'SNAPSHOT'), ...list(gecko, 'OPTIMISTIC'), 'dlState'];
    for (const m of called.filter((x) => x.returns !== 'void')) expect(answers, `${m.name}() returns undefined on the Zidoo: add it to SNAPSHOT or OPTIMISTIC in bridge.js`).toContain(m.name);
  });

  it('newer methods are optional: apps already installed do not have them', () => {
    expect([...new Set(page.filter((m) => !m.optional).map((m) => m.name))].sort()).toEqual(['capabilities', 'play', 'version']);
  });

  it('a feature flag left out of the Zidoo app is a decision written down here', () => {
    const left = [...(/fun features\(\).*/.exec(kotlin)?.[0] ?? '').matchAll(/"[^"]*?(\w+):\d+"/g)].map((m) => m[1]);
    // pv: trailers play in the page there (Gecko decodes them in hardware), nothing is missing
    expect(left.filter((f) => f !== 'pv')).toEqual([]);
  });
});

describe('every page is opened on the Zidoo engine (e2e-engines)', () => {
  const app = read('web/src/App.tsx');
  const routes = [...app.matchAll(/<Route path="([^"]+)"/g)].map((m) => m[1]);
  /** the route a page lands on: the one with the fewest parameters wins, as in the router */
  const landing = (p: string) => routes.filter((r) => r !== '*' && matchPath(r, p)).sort((a, b) => (a.match(/:/g)?.length ?? 0) - (b.match(/:/g)?.length ?? 0))[0];

  it.each(routes)('%s', (route) => {
    if (route in NOT_PAGES) return;
    expect(PAGES.map(landing), `add a page for ${route} to e2e-engines/pages.ts`).toContain(route);
  });

  it('has no page or exception for a route that is gone', () => {
    for (const p of PAGES) expect(landing(p), `${p} has no route any more`).toBeDefined();
    for (const r of Object.keys(NOT_PAGES)) expect(routes).toContain(r);
  });
});
