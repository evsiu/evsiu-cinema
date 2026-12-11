// Which tab presses make a history entry (web/src/nav/posStore.ts tabMove; the rule is in web/src/nav/tabs.ts).
import { describe, expect, it } from 'vitest';
import { tabMove } from '../../web/src/nav/posStore';

describe('tab presses and history', () => {
  it('the tab you are on makes no entry', () => {
    expect(tabMove('/movies', undefined, '/movies')).toEqual({ kind: 'same' });
    expect(tabMove('/live/channels', '/', '/live/channels')).toEqual({ kind: 'same' });
  });
  it('the first hop off Home pushes and remembers Home', () => {
    expect(tabMove('/', undefined, '/movies')).toEqual({ kind: 'push', base: '/' });
  });
  it('further hops replace, so Back never walks through every tab', () => {
    expect(tabMove('/movies', '/', '/shows')).toEqual({ kind: 'replace', base: '/' });
    expect(tabMove('/shows', '/', '/live/recordings')).toEqual({ kind: 'replace', base: '/' });
    expect(tabMove('/live/recordings', '/', '/search')).toEqual({ kind: 'replace', base: '/' });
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
