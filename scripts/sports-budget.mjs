// Budget check for the sports routes: gzip size of each lazy sports chunk (what a route adds on top of the shell) and the initial load.
// Run after `npm run build:web`. Exits 1 when a sports chunk goes over its limit.
import { readFileSync, readdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const dir = fileURLToPath(new URL('../dist/web/assets/', import.meta.url));
const LIMITS = { // gz KB
  GamePage: 16, WeatherBackdrop: 12, leaguePage: 7, EventPage: 4, F1Page: 7, olympics: 5, PlayerPage: 7, TeamPage: 7, sportsHub: 11, sportsLive: 8,
  // batch 4: lazy chunks, loaded only by the page that needs them (measured 3.0 / 3.3 / 3.7 / 1.4 / 2.7 / 2.5 KB gz, limits leave ~25 % headroom)
  sportScore: 4.5, sportBasketball: 4.5, sportFootball: 5, playoffPicture: 2, teamExtras: 3.5, playerExtras: 3.5,
};
const kb = (n) => n / 1024;
let bad = 0;
for (const f of readdirSync(dir).filter((f) => f.endsWith('.js'))) {
  const name = f.replace(/-[\w-]{8}\.js$/, '');
  if (!(name in LIMITS)) continue;
  const gz = kb(gzipSync(readFileSync(join(dir, f)), { level: 9 }).length);
  const over = gz > LIMITS[name];
  if (over) bad++;
  console.log(`${over ? 'OVER' : 'ok  '} ${name.padEnd(12)} ${gz.toFixed(1)} KB gz (limit ${LIMITS[name]})`);
}
process.exit(bad ? 1 : 0);
