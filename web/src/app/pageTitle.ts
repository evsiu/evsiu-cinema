// The browser tab's name for each page: "Low Tide, evsiu Media". A page that shows one thing names it (usePageTitle); the others are known by address.
import { useEffect } from 'react';

const APP = 'evsiu Media';
const PAGES: [RegExp, string][] = [
  [/^\/search/, 'Search'], [/^\/movies/, 'Movies'], [/^\/shows/, 'Shows'], [/^\/sports/, 'Sports'], [/^\/live\/recordings/, 'Recordings'], [/^\/live/, 'Live TV'],
  [/^\/mylist/, 'My List'], [/^\/downloads/, 'Downloads'], [/^\/settings/, 'Settings'], [/^\/profiles/, 'Who’s watching?'], [/^\/invite/, 'Invite'],
  [/^\/(together|party)/, 'Watch party'], [/^\/multiview/, 'Multiview'], [/^\/browse/, 'Browse'],
];
let named: { path: string; name: string } | null = null;

export function titleFor(path: string, name?: string): string {
  const n = name ?? PAGES.find(([re]) => re.test(path))?.[1];
  return n ? `${n}, ${APP}` : APP;
}
export function applyPageTitle(): void {
  const path = location.pathname;
  const name = named?.path === path ? named.name : undefined;
  document.title = titleFor(path, name);
  // any other page (a genre, a collection, a brand): its own heading, once it is there
  if (!name && path !== '/' && !PAGES.some(([re]) => re.test(path)))
    setTimeout(() => {
      const h = document.querySelector('.main h1');
      const text = (h?.textContent || h?.querySelector('img')?.alt || '').trim();
      if (location.pathname === path && named?.path !== path && text) document.title = titleFor(path, text);
    }, 1200);
}
/** this page shows one thing: a title, a person, a team, a game */
export function usePageTitle(name: string | undefined): void {
  useEffect(() => {
    if (!name) return;
    named = { path: location.pathname, name };
    applyPageTitle();
  }, [name]);
}
