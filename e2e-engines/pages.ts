// The pages engines.spec.ts opens on Gecko (the Zidoo's app) and Chromium 83. Every <Route> in web/src/App.tsx needs a page here
// (tests/unit/every-device.test.ts), so a new page can't ship without having been opened on the Zidoo's engine.
export const PAGES = [
  '/', '/movies', '/shows', '/sports', '/live', '/live/channels', '/live/recordings', '/mylist', '/search', '/browse', '/collections',
  '/genre/scifi', '/brand/marvel', '/service/netflix', '/title/movie/m-meridian', '/title/show/s-lowtide', '/person/p-elias',
  '/settings', '/settings/playback', '/settings/appearance', '/settings/about', '/settings/install', '/settings/stats', '/settings/server', '/settings/picture', '/settings/setup', '/settings/update',
  '/sports/f1', '/sports/olympics', '/sports/cricket', '/sports/league/nba', '/sports/event/f1/f1-1', '/sports/game/nhl/nhl-2026-10-25-0',
  '/sports/team/nba/1', '/sports/player/nba/100001', '/downloads', '/multiview', '/remote', '/theme/reality', '/collection/c-1', '/collections/anime',
  '/profiles', '/profiles/new', '/profiles/edit/edison', '/profiles/manage', '/invite', '/invite/ABCD', '/together/join', '/together/tv', '/party/none',
];

/** routes with nothing to look at: they hand over to another page */
export const NOT_PAGES: Record<string, string> = {
  '/play/:id': 'the player: native on TVs (clients/android-tv), opened by the play tests',
  '/voice': 'turns a spoken link into a page or a play and leaves',
  '*': 'unknown addresses go Home',
};
