// Stylesheets fetched ahead of a press stay out of the page on screen, and count again before anything that needs them is drawn (28 Dec 2026)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class FakeLink {
  rel = 'stylesheet';
  media = '';
  sheet: { media: { mediaText: string } } | null = null;
  private onload: Array<() => void> = [];
  addEventListener(_: string, f: () => void) {
    this.onload.push(f);
  }
  arrive() {
    this.sheet = { media: { mediaText: this.media || 'all' } };
    this.onload.forEach((f) => f());
  }
}

let head: FakeLink[];
let sheets: typeof import('../../web/src/data/sheets');
const css = (link?: FakeLink) => (globalThis as unknown as { __css: (l?: FakeLink) => void }).__css(link);
const add = (link: FakeLink) => (css(link), head.push(link), link);
const counts = (link: FakeLink) => link.sheet?.media.mediaText === 'all';

beforeEach(async () => {
  head = [];
  vi.stubGlobal('document', { querySelectorAll: () => head.filter((l) => l.media === 'print') });
  vi.resetModules();
  sheets = await import('../../web/src/data/sheets');
});
afterEach(() => vi.unstubAllGlobals());

describe('stylesheets fetched ahead', () => {
  it('stay out of the page until a page is drawn', () => {
    const link = sheets.quietly(() => add(new FakeLink()));
    link.arrive();
    expect(counts(link)).toBe(false);
    sheets.wakeSheets();
    expect(counts(link)).toBe(true);
  });

  it('count as soon as they arrive when the page was opened while they were on their way', () => {
    const link = sheets.quietly(() => add(new FakeLink()));
    sheets.wakeSheets();
    link.arrive();
    expect(counts(link)).toBe(true);
  });

  it('count when a part of the page on screen asks for a stylesheet of its own', () => {
    const ahead = sheets.quietly(() => add(new FakeLink()));
    ahead.arrive();
    css(); // vite's helper, for a part with stylesheets that is wanted now
    expect(counts(ahead)).toBe(true);
  });

  it('leave a part that is wanted now, and scripts, alone', () => {
    expect(add(new FakeLink()).media).toBe('');
    const script = Object.assign(new FakeLink(), { rel: 'modulepreload' });
    sheets.quietly(() => add(script));
    expect(script.media).toBe('');
  });

  it('are wanted normally again after a part that failed to start', () => {
    expect(() => sheets.quietly(() => { throw new Error('no'); })).toThrow('no');
    expect(add(new FakeLink()).media).toBe('');
  });
});
