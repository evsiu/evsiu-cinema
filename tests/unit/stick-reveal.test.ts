// Fire TV app pages come in as one piece (12 Dec 2026, "it loads in component by component, not seamless").
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

const css = (f: string) => readFileSync(new URL(`../../web/src/styles/${f}`, import.meta.url), 'utf8');

describe('Fire TV app page reveal', () => {
  it('a page in the app keeps an (invisible) entry animation, so art/reveal.ts can tell a new page and hold it for its pictures', () => {
    const tv = css('tv.css');
    // the app (html.native-tv) used to strip every page animation: freshPage() then saw no new page and never held one
    expect(tv).not.toMatch(/html\.native-tv \.page,\s*\n?\s*html\.native-tv \.card/);
    const rule = /html\.native-tv \.page \{ animation: ([\w-]+) 1ms linear !important; \}/.exec(tv);
    expect(rule?.[1]).toBe('rv-mark');
    // the marker changes nothing on screen
    expect(tv).toMatch(/@keyframes rv-mark \{ from \{ --rv-mark: 0; \} to \{ --rv-mark: 1; \} \}/);
    expect(tv).toMatch(/html\.native-tv \.page\.no-enter \{ animation: none !important; \}/);
  });

  it('a page replacing its own peek never fades in again, whatever the TV glass rules say', () => {
    const r9 = css('round9.css');
    // html.glass-lite .page { animation-name: page-in } (every TV) outranks a plain .page.no-enter rule
    expect(r9).toMatch(/\.page\.no-enter,\s*\n\.page\.title-peek\.no-enter \{\s*\n\s*animation: none !important;/);
  });
});

describe('season tiles from the last answer', () => {
  const store = new Map<string, string>();
  beforeAll(() => {
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
  });
  beforeEach(() => store.clear());

  it('draws with the answer kept for the same profile and day, before the server answers', async () => {
    const { keptFilled: seasonalFilledNow, keepFilled } = await import('../../web/src/data/seasonalKept');
    keepFilled('p1|2026-12-12', ['christmas', 'hanukkah']);
    expect([...(seasonalFilledNow('p1|2026-12-12') ?? [])]).toEqual(['christmas', 'hanukkah']);
  });

  it('a kept answer for another day or profile is not used', async () => {
    const { keptFilled: seasonalFilledNow, keepFilled } = await import('../../web/src/data/seasonalKept');
    keepFilled('p1|2026-12-11', ['christmas']);
    expect(seasonalFilledNow('p1|2026-12-12')).toBeUndefined();
    expect(seasonalFilledNow('p2|2026-12-11')).toBeUndefined();
  });
});
