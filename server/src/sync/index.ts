// Nightly sync of the sources that are files, not per-request APIs (nflverse). 03:40 server time, and once a minute and a half after boot when the table is empty or older than a day. Never in tests.
import type { FastifyBaseLogger } from 'fastify';
import type { OpenCtx } from '../open/ctx';
import type { HealthBook } from '../source-health';
import { NflverseStore, syncNflverse } from './nflverse';

export function startNightlySync(o: { ctx: OpenCtx; nfl: NflverseStore; health: HealthBook; log: FastifyBaseLogger; now?: () => number }): () => void {
  const now = o.now ?? Date.now;
  const run = () => void syncNflverse(o.ctx, o.nfl, o.health).then((n) => o.log.info({ rows: n }, 'nflverse synced')).catch((e) => o.log.warn({ err: String(e?.message ?? e) }, 'nflverse sync skipped'));
  const boot = setTimeout(() => { const m = o.nfl.meta(); if (!m.syncedAt || now() - m.syncedAt > 24 * 3600_000) run(); }, 90_000);
  boot.unref();
  let lastDay = '';
  const tick = setInterval(() => { const t = new Date(now()); const day = t.toDateString(); if (t.getHours() === 3 && t.getMinutes() >= 40 && day !== lastDay) { lastDay = day; run(); } }, 5 * 60_000);
  tick.unref();
  return () => { clearTimeout(boot); clearInterval(tick); };
}
