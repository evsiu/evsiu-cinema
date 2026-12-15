// Which tab presses make a history entry (web/src/nav/posStore.ts tabMove; the rule is in web/src/nav/tabs.ts).
import { describe, expect, it } from 'vitest';
import { tabMove } from '../../web/src/nav/posStore';

describe('tab presses and history', () => {
  it('the tab you are on makes no entry', () => {
    expect(tabMove('/movies', undefined, '/movies')).toEqual({ kind: 'same' });
    expect(tabMove('/live', '/', '/live')).toEqual({ kind: 'same' });
  });
  it('the first hop off Home pushes and remembers Home', () => {
    expect(tabMove('/', undefined, '/movies')).toEqual({ kind: 'push', base: '/' });
  });
  it('further hops replace, so Back never walks through every tab', () => {
    expect(tabMove('/movies', '/', '/shows')).toEqual({ kind: 'replace', base: '/' });
    expect(tabMove('/shows', '/', '/live')).toEqual({ kind: 'replace', base: '/' });
    expect(tabMove('/live', '/', '/search')).toEqual({ kind: 'replace', base: '/' });
  });
  it('going back to where hopping began steps back instead of pushing', () => {
    expect(tabMove('/sports', '/', '/')).toEqual({ kind: 'back' });
    expect(tabMove('/shows', '/movies', '/movies')).toEqual({ kind: 'back' });
  });
  it('from a page that is not a tab (a title, Settings) a tab is a normal forward step', () => {
    expect(tabMove('/title/movie/1', undefined, '/movies')).toEqual({ kind: 'push', base: undefined });
    expect(tabMove('/settings', '/', '/')).toEqual({ kind: 'push', base: undefined });
  });
  it('a query on the target does not count as another page', () => {
    expect(tabMove('/search', '/', '/search?q=dune')).toEqual({ kind: 'same' });
  });
});

// 15 Dec 2026, Edison: a friend searched "cnn" on Live, switched tab, came back and the search was still there. A tab press opens its page
// fresh; history Back still restores (web/src/nav/restore.ts freshTabVisit).
describe('a tab press starts its page fresh, Back restores', () => {
  it('a tab press drops the remembered find text, sub-tab and scroll; a plain forward step to the tab (no press) still restores', async () => {
    const r = await import('../../web/src/nav/restore');
    const snap = { at: Date.now(), path: '/live', y: 640, scrollers: { 'LIVE#0': [0, 300] as [number, number] }, focus: 'CHT-6', ui: { find: 'cnn', tab: 'channels' } };
    r.prepareRoute('a1', '/', 'PUSH');
    r.commitRoute('a1');
    r.store.put('t:/live', snap);
    r.freshTabVisit('/live');
    r.prepareRoute('a2', '/live', 'PUSH');
    expect(r.freshVisit()).toBe(true);
    expect(r.rememberedUi('find', '')).toBe('');
    expect(r.rememberedUi('tab', 'guide')).toBe('guide');
    expect(r.positionRemembered()).toBe(false);
    r.commitRoute('a2');
    // the mark is used once: Back to Home, then a forward step to Live that is not a tab press (TV Back, a link) restores as before
    r.prepareRoute('a3', '/', 'POP');
    r.commitRoute('a3');
    r.store.put('t:/live', snap);
    r.prepareRoute('a4', '/live', 'PUSH');
    expect(r.freshVisit()).toBe(false);
    expect(r.rememberedUi('find', '')).toBe('cnn');
  });
  it('a tab press that is a step back in history (back to where tab hopping began) is fresh too; plain Back is not', async () => {
    const r = await import('../../web/src/nav/restore');
    const home = { at: Date.now(), path: '/', y: 900, scrollers: {}, focus: 'ROW-trending-4', ui: { 'lim:ROW-trending': 16 } };
    r.store.put('h:b1', home);
    r.prepareRoute('b0', '/live', 'PUSH');
    r.commitRoute('b0');
    r.freshTabVisit('/');
    r.prepareRoute('b1', '/', 'POP');
    expect(r.freshVisit()).toBe(true);
    expect(r.rememberedUi('lim:ROW-trending', 8)).toBe(8);
    r.commitRoute('b1');
    r.prepareRoute('b2', '/live', 'PUSH');
    r.commitRoute('b2');
    r.store.put('h:b1', home);
    r.prepareRoute('b1', '/', 'POP');
    expect(r.freshVisit()).toBe(false);
    expect(r.rememberedUi('lim:ROW-trending', 8)).toBe(16);
  });
  it('a mark for another tab, or a stale one, does not reset the page reached', async () => {
    const r = await import('../../web/src/nav/restore');
    r.prepareRoute('c0', '/', 'PUSH');
    r.commitRoute('c0');
    r.freshTabVisit('/movies');
    r.prepareRoute('c1', '/title/movie/1', 'PUSH');
    expect(r.freshVisit()).toBe(false);
  });
});

describe('a switch that renders the old page again mid-way', () => {
  it('the new visit stays fresh when its record is made a second time', async () => {
    const r = await import('../../web/src/nav/restore');
    r.prepareRoute('d0', '/movies', 'PUSH');
    r.commitRoute('d0');
    r.store.put('t:/live', { at: Date.now(), path: '/live', y: 0, scrollers: {}, focus: null, ui: { find: 'cnn' } });
    r.freshTabVisit('/live');
    r.prepareRoute('d1', '/live', 'REPLACE');
    r.prepareRoute('d0', '/movies', 'PUSH'); // the old location rendered again
    r.prepareRoute('d1', '/live', 'REPLACE');
    expect(r.freshVisit()).toBe(true);
    expect(r.rememberedUi('find', '')).toBe('');
  });
});

describe('a tab press onto the page still on screen', () => {
  it('Live, then Movies before its switch committed, then Live: Live starts fresh as a new mount', async () => {
    const r = await import('../../web/src/nav/restore');
    r.freshTabVisit('/live');
    r.prepareRoute('e1', '/live', 'PUSH');
    r.commitRoute('e1');
    const first = r.routeVisitKey();
    r.prepareRoute('e1b', '/live', 'REPLACE'); // the page replacing its own address (a sub-tab link): same mount, same state
    expect(r.routeVisitKey()).toBe(first);
    r.commitRoute('e1b');
    r.freshTabVisit('/movies');
    r.freshTabVisit('/live');
    r.prepareRoute('e2', '/live', 'REPLACE');
    expect(r.freshVisit()).toBe(true);
    expect(r.routeVisitKey()).not.toBe(first);
  });
});
