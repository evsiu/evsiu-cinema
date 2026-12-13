// Round 47 sports layout gate, shared by e2e/r47-sports-layout.spec.ts (the default mock day) and e47-sports-layout-quiet.spec.ts (the quiet
// day). The two days are two files so CI's shards split them: together they take ~45 min on one CI machine, which pushed a shard past 60 min.
import { expect, test } from '@playwright/test';
import { go, measure, openPage, pageDefs, pinSportsClock, setVp, signIn, VPS } from './sportsLayout';

const GATED = new Set(['overflow-x', 'safe-zone-x', 'safe-zone-y', 'overlap', 'tap-target', 'gutter', 'text-floor', 'clipped-text', 'img', 'spill', 'brand', 'heavy-type', 'collision']);
const GATE_PAGES = ['hub', 'olympics', 'nba-scores', 'nba-standings', 'nba-leaders', 'atp-scores', 'atp-standings', 'pga-scores', 'pga-standings', 'ufc-scores', 'ufc-standings', 'f1-scores', 'f1-standings', 'ncaa-bracket', 'game-nba', 'game-mlb', 'team-nba', 'player-nba', 'event-pga', 'event-ufc',
  // the views the first audit never opened: the hub's Leagues + Watch views, upcoming games (countdown line), a soccer game (charts), the F1 analytics chart
  'hub-home', 'hub-watch', 'hub-leagues', 'game-nba-pre', 'game-nfl', 'game-epl', 'game-epl-pre', 'f1-analytics',
  // batch 4: basketball / football game modules (final and in progress), team depth / injuries / rank strips, player career / log / splits, the playoff picture
  'game-nba-live', 'game-nfl-live', 'team-nfl', 'team-nfl-depth', 'team-nfl-injuries', 'team-nba-stats', 'player-nfl', 'player-nfl-career', 'player-nba-log', 'player-nba-splits', 'nfl-playoff', 'nba-playoff',
  // batch 13: per-sport game pages in progress, rugby, cricket, team and player pages of every team sport, event cutouts, odds line movement (last: the switches stay on)
  'game-mlb-live', 'game-nhl-live', 'game-epl-live', 'rugby-scores', 'rugby-standings', 'game-rugby', 'cricket', 'team-mlb', 'player-mlb', 'team-nhl', 'player-nhl', 'team-eng.1', 'player-eng.1', 'team-usa.1', 'player-usa.1', 'team-180659', 'player-180659', 'team-mlb-roster', 'player-mlb-log', 'event-atp', 'event-f1',
  'game-epl-odds', 'game-nba-pre-odds', 'game-nfl-odds'];

// the default mock keeps a game in progress by the clock; the quiet day (?mockQuiet=1) is the real-shaped off day: nothing live anywhere, no scripted guide event,
// upcoming games with broadcasts, networks the guide carries ("Watch · ESPN"), teams without a logo. Both are gated on every viewport.
const QUIET_PAGES = [...GATE_PAGES, 'nba-news', 'hub-leagues'];

export function layoutGate(quiet: boolean): void {
  for (const vp of VPS) { // all six: the 14px floor holds on a tablet and a 1920 desktop too (TV floors only where html.layout-tv)
    test(`no overflow, safe zone, overlap, text below the floor, clipped text or small tap target: ${vp.name}${quiet ? ' (quiet day)' : ''}`, async ({ browser }) => {
      test.setTimeout(400_000);
      const ctx = await browser.newContext({ viewport: { width: vp.w, height: vp.h }, hasTouch: vp.touch, isMobile: vp.touch, deviceScaleFactor: 1, serviceWorkers: 'block', baseURL: `http://127.0.0.1:${process.env.E2E_PORT ?? 4318}` });
      await pinSportsClock(ctx); // same moment every run: the gate never depends on the hour it runs
      const page = await ctx.newPage();
      await signIn(page, vp, quiet);
      await go(page, '/sports', vp); // classes first: switching the layout class after the page is up is itself a layout shift
      await setVp(page, vp);
      const bad: string[] = [];
      for (const d of pageDefs().filter((x) => (quiet ? QUIET_PAGES : GATE_PAGES).includes(x.name))) {
        await openPage(page, d, vp);
        const m = await measure(page, vp, d.name);
        for (const x of m.defects) if (GATED.has(x.kind)) bad.push(`${d.name} ${x.kind}: ${x.detail.slice(0, 300)}`);
      }
      await ctx.close();
      expect(bad, bad.join('\n')).toEqual([]);
    });
  }
}
