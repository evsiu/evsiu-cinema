// The D-pad crawler over every page (TV layout, mock server). One test per route; DPAD_GROUP=<group> narrows the run (one group at a time on a loaded machine).
// Hard defects (lost / hidden / offscreen / unreachable / noinitial / stuck / double) must be zero; the rest is written to test-results/dpad-crawl/<route>.json.
import { expect, test } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { crawl, openRoute, type DefectKind } from './support/dpadCrawl';

export const GROUPS: Record<string, [string, string][]> = {
  home: [['Home', '/'], ['Movies', '/movies'], ['Shows', '/shows']],
  browse: [['Browse', '/browse'], ['Genre', '/genre/scifi'], ['Service', '/service/netflix'], ['Brand', '/brand/netflix'], ['Collections', '/collections'], ['Collection', '/collection/c-1']],
  title: [['Title movie', '/title/movie/m-meridian'], ['Title show', '/title/show/s-lowtide'], ['Person', '/person/p-1'], ['Missing title', '/title/movie/zzz-missing'], ['Missing person', '/person/zzz-missing']],
  sports: [['Sports', '/sports'], ['League nba', '/sports/league/nba'], ['League nfl', '/sports/league/nfl'], ['Olympics', '/sports/olympics'], ['Cricket', '/sports/cricket'], ['Game', '/sports/game/nhl/nhl-2026-10-25-0'], ['Team', '/sports/team/nba/BOS'], ['Athlete', '/sports/player/nba/100001'], ['F1', '/sports/f1'], ['Event', '/sports/event/f1/f1-1'], ['Missing game', '/sports/game/nba/zzz-missing'], ['Missing league', '/sports/league/zzz-missing']],
  live: [['Live guide', '/live'], ['Live channels', '/live/channels'], ['Live recordings', '/live/recordings']],
  search: [['Search', '/search'], ['Search q', '/search?q=meridian'], ['Voice', '/voice']],
  lists: [['My List', '/mylist'], ['Downloads', '/downloads']],
  settings: [['Settings', '/settings'], ['Settings playback', '/settings/playback'], ['Settings family', '/settings/family'], ['Settings stats', '/settings/stats'], ['Settings server', '/settings/server'], ['Change picture', '/settings/picture'], ['Remote', '/remote']],
  profiles: [['Profiles', '/profiles'], ['New profile', '/profiles/new'], ['Manage profiles', '/profiles/manage'], ['Invite', '/invite'], ['Not found', '/nope']],
};
const HARD: DefectKind[] = ['lost', 'hidden', 'offscreen', 'unreachable', 'noinitial', 'stuck', 'double'];
const only = (process.env.DPAD_GROUP ?? '').split(',').filter(Boolean);

for (const [group, routes] of Object.entries(GROUPS)) {
  if (only.length && !only.includes(group)) continue;
  test.describe(`crawl ${group}`, () => {
    test.setTimeout(420_000);
    for (const [name, route] of routes) {
      test(`${name} ${route}`, async ({ page }) => {
        await openRoute(page, route);
        const res = await crawl(page, route, { maxNodes: Number(process.env.DPAD_MAX ?? 80), walk: Number(process.env.DPAD_WALK ?? 24), reopen: () => openRoute(page, route) });
        mkdirSync('test-results/dpad-crawl', { recursive: true });
        writeFileSync(`test-results/dpad-crawl/${group}--${name.replace(/\W+/g, '_')}.json`, JSON.stringify({ name, ...res }, null, 1));
        const hard = res.defects.filter((d) => HARD.includes(d.kind));
        // eslint-disable-next-line no-console
        console.log(`${name}: ${res.reachable}/${res.total} reachable, ${res.nodes} nodes, defects ${res.defects.length} (hard ${hard.length}) p95 ${res.msPerPress.p95} ms`);
        expect(hard, JSON.stringify(hard.slice(0, 8))).toEqual([]);
      });
    }
  });
}
