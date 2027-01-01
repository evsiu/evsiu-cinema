// Which presses make a new history entry (a new "page" for Back) and which only switch what is on screen. The rule (11 Dec 2026, Edison:
// "not everything should be a new url for tabs or subtabs"):
//
//  - Every top-level tab keeps its own address (/movies, /live...): a reload, a shared link or a bookmark opens the same tab.
//  - Switching between top-level tabs does NOT stack history (Apple TV app, iOS / Android tab bars): the first hop off a page pushes one
//    entry, every further hop replaces it, and going back to the tab you started from steps back instead of pushing. So browser / phone
//    Back from any tab returns to where tab hopping began (usually Home), never through every tab you passed.
//  - Pressing the tab you are already on makes no entry: it scrolls the page back to the top.
//  - Pressing another tab opens it FRESH (15 Dec 2026, Edison: a friend searched "cnn" on Live, switched tab, came back and the search was
//    still there): no find text, filter, sub-tab, scroll or cursor carried over, even when the press is a step back in history. Browser /
//    phone Back and TV Back (to Home) still put the page back the way it was left: Back means "where I was", a tab press means "this tab".
//  - Views inside a page have NO address of their own (Live guide / channels / recordings, team / game / league / player
//    tabs, a season, the Sports hub view): they are page state (nav/restore.ts usePageState), kept on Back.
//  - Filters and typed text that describe a listing (Search text, Browse / Person filters) stay in the query so a reload keeps them,
//    always replaced in place, never a history entry.
//  - Opening something (a title, a person, a game, a collection, Settings, the player) pushes: Back returns to the page it was opened from.
import type { NavigateFunction } from 'react-router-dom';
import { scrollHow } from '../app/fast';
import { captureNow, freshTabVisit } from './restore';
import { tabMove } from './posStore';
import { fadePendingLocation } from './pageFade';

/** stored on a tab entry that was pushed by a tab hop: the page the hop started from (the entry right behind it) */
export interface TabHopState {
  tabBase?: string;
}

type At = { pathname: string; state: unknown };
let historyAt: () => At | null = () => null;
/** set by the app: the page the browser's history is on (null without URL routing) */
export function setHistoryAt(fn: () => At | null): void {
  historyAt = fn;
}

/** go to a top-level tab (TabBar, phone bar, TV Back to Home). `back`: the Back key brought us here, so the page is restored, not reset */
export function goTab(nav: NavigateFunction, loc: { pathname: string; state: unknown }, root: string, back = false): void {
  const to = root;
  // a switch is in the history at once and on screen a moment later: the next press moves from there, not from the page still on screen (else
  // Movies then Sports pushed twice and Home stepped back to Movies, and Live, Movies, Live did nothing on the second Live). A page getting ready
  // (nav/pageFade.ts) was covered; the 0.1 to 0.5 s a slow engine takes to draw it was not (Safari, 24 Dec 2026)
  const at = historyAt() ?? fadePendingLocation() ?? loc;
  const st = (at.state ?? null) as TabHopState | null;
  const m = tabMove(at.pathname, st?.tabBase, to);
  if (m.kind === 'same') {
    window.scrollTo({ top: 0, behavior: scrollHow() });
    return;
  }
  if (!back) freshTabVisit(to);
  // only step back when the entry behind really is the base (a deep link opened straight on a tab has nothing behind it)
  const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
  if (m.kind === 'back' && idx > 0) return void nav(-1);
  if (m.kind === 'replace' || m.kind === 'back') {
    captureNow(); // the tab being left keeps its exact position for the next return (replaceState is not hooked like pushState)
    nav(to, { replace: true, state: m.kind === 'replace' ? { tabBase: m.base } : null });
    return;
  }
  nav(to, { state: m.base !== undefined ? { tabBase: m.base } : null });
}

/** a page that swaps its own address in place (Live sub-tabs, Search text) keeps the tab-hop mark, so Back still works the same */
export function keepHop(state: unknown): TabHopState | null {
  const b = (state as TabHopState | null)?.tabBase;
  return b !== undefined ? { tabBase: b } : null;
}
