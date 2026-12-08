// Live check of the three batch-17 sports modules against the real hosts (needs outbound HTTPS). Not part of the test suite:
//   npx tsx scripts/live-verify-sports-gaps.ts
import { OpenData } from '../server/src/sports/open';
import { OpenCtx } from '../server/src/sports/open/ctx';

const o = new OpenData(new OpenCtx({ f: fetch }));
const show = (label: string, r: any): void => {
  const d = r.data;
  const brief = !r.available ? r : d?.matches ? { matches: d.matches.length, live: d.live, first: d.matches[0]?.name } : d?.bouts ? { event: d.event, bouts: d.bouts.length, sample: d.bouts[0] } : d?.rows ? { games: d.games.label, rows: d.rows.length, top: d.rows.slice(0, 3), totals: d.totals } : d?.days ? { days: d.days.length, events: d.totalEvents, sports: d.sports.length, first: d.days[0] } : r;
  console.log(label, JSON.stringify(brief).slice(0, 600));
};
show('cricket-live', await o.handle('cricket-live', {}));
show('mma-card post', await o.handle('mma-card', { date: '2026-10-31', id: '600061420' }));
show('mma-card pre', await o.handle('mma-card', { date: '2026-11-07' }));
show('medals default', await o.handle('olympics-medals', {}));
show('medals paris', await o.handle('olympics-medals', { id: 'paris-2024' }));
show('la28', await o.handle('olympics-schedule', {}));
