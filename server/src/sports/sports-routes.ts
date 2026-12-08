// Sports data routes (batch 1) on top of the existing hub routes in app.ts. EVERY route is guarded by `sportsOk` (kids profiles get nothing:
// empty data, or 403 where the existing routes answer 403), and every module is behind a kill switch + health state (server/src/sports/source-health.ts).
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { API } from '../../../shared/api';
import { leagueById } from '../../../shared/sports';
import { HttpError } from '../errors';
import type { EspnSports } from './espn';
import { HealthBook, probeAll } from './source-health';
import type { RateLimiter } from './sports-infra';
import { eloTable } from './models/elo';

export interface SportsRouteDeps {
  espn: EspnSports;
  /** the same guard as the existing hub routes: false for a kids profile */
  sportsOk: (req: FastifyRequest) => boolean;
  /** headshot proxying for adult responses */
  px: <T>(league: string, data: T) => T;
  health: HealthBook;
  limiter: RateLimiter;
  fetchImpl: typeof fetch;
  /** open-data modules (server/src/sports/open/index.ts) when enabled */
  open?: { handle: (kind: string, q: Record<string, string | undefined>) => Promise<unknown> };
}

const LG = /^[a-z0-9.-]{1,32}$/i;
const ID = /^\d{1,12}$/;
const TID = /^[a-z0-9-]{1,12}$/i;

export function registerSportsDataRoutes(app: FastifyInstance, d: SportsRouteDeps): void {
  const need = (req: FastifyRequest): void => { if (!d.sportsOk(req)) throw new HttpError(403, 'Not available on this profile'); };
  const league = (q: { league?: string }): string => {
    const l = String(q.league ?? '');
    if (!LG.test(l) || !leagueById(l)) throw new HttpError(400, 'Unknown league');
    return l;
  };
  type Q = { Querystring: { league?: string; id?: string; season?: string } };
  const fail = (what: string) => () => { throw new HttpError(502, `${what} is unavailable right now`); };

  app.get<Q>(API.sportsPlayerCareer, async (req) => {
    const l = league(req.query);
    if (!ID.test(String(req.query.id ?? ''))) throw new HttpError(400, 'Unknown player');
    need(req);
    return d.espn.playerCareer(l, String(req.query.id)).catch(fail('Career stats'));
  });
  app.get<Q>(API.sportsPlayerSplits, async (req) => {
    const l = league(req.query);
    if (!ID.test(String(req.query.id ?? ''))) throw new HttpError(400, 'Unknown player');
    need(req);
    return d.espn.playerSplits(l, String(req.query.id)).catch(fail('Splits'));
  });
  app.get<Q>(API.sportsPlayerGameLog, async (req) => {
    const l = league(req.query);
    if (!ID.test(String(req.query.id ?? ''))) throw new HttpError(400, 'Unknown player');
    need(req);
    const season = /^\d{4}$/.test(String(req.query.season ?? '')) ? Number(req.query.season) : undefined;
    return d.espn.playerGameLog(l, String(req.query.id), season).catch(fail('The game log'));
  });
  app.get<Q>(API.sportsTeamDepth, async (req) => {
    const l = league(req.query);
    if (!TID.test(String(req.query.id ?? ''))) throw new HttpError(400, 'Unknown team');
    need(req);
    return d.espn.depth(l, String(req.query.id)).then((x) => d.px(l, x)).catch(fail('The depth chart'));
  });
  app.get<Q>(API.sportsTeamInjuries, async (req) => {
    const l = league(req.query);
    if (!TID.test(String(req.query.id ?? ''))) throw new HttpError(400, 'Unknown team');
    need(req);
    return d.espn.teamInjuries(l, String(req.query.id)).catch(fail('The injury report'));
  });
  app.get<Q>(API.sportsLeagueTeamStats, async (req) => {
    const l = league(req.query);
    if (!d.sportsOk(req)) return { league: l, columns: [], teams: [], asOf: Date.now(), source: 'espn' };
    const r = await d.espn.leagueTeamStats(l).catch(fail('Team statistics'));
    return r ?? { league: l, columns: [], teams: [], asOf: Date.now(), source: 'espn' };
  });
  app.get<Q>(API.sportsRatings, async (req) => {
    const l = league(req.query);
    if (!d.sportsOk(req)) return { league: l, ratings: [] };
    return eloTable(l);
  });
  // adult profiles only; shows which outside sources feed which panels (no scores, no market data)
  app.get(API.sportsSourceHealth, async (req) => {
    need(req);
    return d.health.report();
  });
  app.get<{ Querystring: Record<string, string | undefined> & { kind?: string } }>(API.sportsOpen, async (req) => {
    need(req);
    if (!d.open) return { kind: req.query.kind ?? '', available: false };
    return d.open.handle(String(req.query.kind ?? ''), req.query).catch((e) => { if (e instanceof HttpError) throw e; return fail('That data')(); });
  });

  // probe the canaries a minute after boot and then every night at about 03:10 server time (never in tests)
  if (process.env.NODE_ENV !== 'test') {
    let lastDay = '';
    const run = () => void probeAll(d.health, d.fetchImpl, d.limiter).then((r) => app.log.info({ sources: r.sources.map((s) => `${s.id}:${s.state}`) }, 'sports source probe')).catch(() => undefined);
    const first = setTimeout(run, 60_000);
    first.unref();
    const nightly = setInterval(() => { const t = new Date(); const day = t.toDateString(); if (t.getHours() === 3 && day !== lastDay) { lastDay = day; run(); } }, 20 * 60_000);
    nightly.unref();
    app.addHook('onClose', async () => { clearTimeout(first); clearInterval(nightly); });
  }
}
