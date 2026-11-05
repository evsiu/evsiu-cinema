// ESPN → shared/odds.ts. Reads the `pickcenter` (lines), `predictor` (pre-game projection) and `winprobability` (live line) blocks of a game summary.
// Deliberately drops everything that is not a number or a provider name: ESPN's `link` / `links` / hrefs to sportsbooks are never copied.
// TTL: the parsed summary lives in EspnSports' SwrCache for 30 s (game summaries), so `asOf` is the time the feed was last read, and the page's stale marker is honest.
import { fromMoneylines, type GameOdds, type WinProbSeries } from '../../shared/odds';

type J = Record<string, any>; // ESPN's JSON is untyped; every access below is optional-chained
const arr = (x: unknown): J[] => (Array.isArray(x) ? (x as J[]) : []);
const num = (x: unknown): number | undefined => {
  if (x == null || x === '') return undefined;
  const t = String(x).replace('−', '-').replace(/^[ou]/i, '').trim();
  if (/^(ev|even|pk|pick)/i.test(t)) return 0;
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
};
const dec = (american: unknown): number | undefined => {
  const a = num(american);
  if (a === undefined || Math.abs(a) < 100) return undefined;
  return a > 0 ? 1 + a / 100 : 1 + 100 / -a;
};
const round2 = (n: number) => Math.round(n * 100) / 100;

/** the spread as the HOME side's number. ESPN's `details` reads "CHI -3.5" (the team that gives the points), which is trusted over the bare `spread` field. */
function homeSpread(pick: J, sides: { away: string; home: string }): number | undefined {
  const d = String(pick.details ?? '').trim();
  const m = /^([A-Za-z.]{2,6})\s+([-+−]?\d+(?:\.\d+)?)$/.exec(d);
  if (m) {
    const n = num(m[2]);
    if (n === undefined) return undefined;
    const who = m[1]!.toUpperCase();
    if (who === sides.home.toUpperCase()) return n;
    if (who === sides.away.toUpperCase()) return -n;
  }
  if (/^(ev|even|pk)/i.test(d)) return 0;
  return num(pick.spread); // ESPN's bare field is from the home view
}

/** the draw price (American) of a three-way market: the summary's `drawOdds.moneyLine`, else the scoreboard's `moneyline.draw.close/open.odds` */
export function drawPrice(pick: J): number | undefined {
  return num(pick.drawOdds?.moneyLine ?? pick.moneyline?.draw?.close?.odds ?? pick.moneyline?.draw?.current?.odds ?? pick.moneyline?.draw?.open?.odds);
}

/** `threeWay`: the sport has a draw (soccer). Without a draw price such a market gets raw implied chances and `partial: true`, never a fair line. */
export function parseEspnOdds(j: J, sides: { away: string; home: string }, now: number, threeWay = false): GameOdds | undefined {
  const pick = arr(j.pickcenter).find((p) => p.awayTeamOdds || p.homeTeamOdds || p.overUnder != null || p.details) ?? arr(j.odds)[0];
  if (!pick) return undefined;
  const out: GameOdds = { asOf: now };
  const provider = typeof pick.provider?.name === 'string' ? pick.provider.name : undefined;
  if (provider) out.provider = provider;
  const hOdds = pick.homeTeamOdds ?? {}, aOdds = pick.awayTeamOdds ?? {};
  const raw = homeSpread(pick, sides);
  // no real handicap is this large; ESPN fills the bare `spread` of some sports (NHL) with the moneyline, so such a number is dropped, not shown as a spread
  const line = raw !== undefined && Math.abs(raw) <= 60 ? raw : undefined;
  if (line !== undefined) {
    const sp: NonNullable<GameOdds['spread']> = { line };
    const hp = dec(hOdds.spreadOdds ?? hOdds.current?.pointSpread?.american), ap = dec(aOdds.spreadOdds ?? aOdds.current?.pointSpread?.american);
    if (hp) sp.homePrice = round2(hp);
    if (ap) sp.awayPrice = round2(ap);
    out.spread = sp;
  }
  const total = num(pick.overUnder ?? pick.total?.over?.current?.line ?? pick.total?.over?.close?.line);
  if (total !== undefined && total > 0) {
    const t: NonNullable<GameOdds['total']> = { line: total };
    const o = dec(pick.overOdds ?? pick.total?.over?.current?.odds), u = dec(pick.underOdds ?? pick.total?.under?.current?.odds);
    if (o) t.overPrice = round2(o);
    if (u) t.underPrice = round2(u);
    out.total = t;
  }
  const mlH = num(hOdds.moneyLine ?? hOdds.current?.moneyLine?.american ?? hOdds.moneyline), mlA = num(aOdds.moneyLine ?? aOdds.current?.moneyLine?.american ?? aOdds.moneyline);
  if (mlH !== undefined && mlA !== undefined) {
    const f = fromMoneylines(mlH, mlA, drawPrice(pick), threeWay);
    if (f) Object.assign(out, f);
  }
  // opening line → now, where the feed reports the open (a newer ESPN shape: pointSpread.home.open.line, total.over.open.line)
  const so = num(pick.pointSpread?.home?.open?.line), to = num(pick.total?.over?.open?.line);
  const mv: NonNullable<GameOdds['movement']> = {};
  if (so !== undefined && line !== undefined && so !== line) mv.spread = { open: so, now: line };
  if (to !== undefined && total !== undefined && to !== total) mv.total = { open: to, now: total };
  const mho = num(pick.moneyline?.home?.open?.odds), mao = num(pick.moneyline?.away?.open?.odds);
  if (mho !== undefined && mao !== undefined && mlH !== undefined && mlA !== undefined && (mho !== mlH || mao !== mlA)) mv.moneyline = { open: { home: mho, away: mao }, now: { home: mlH, away: mlA } };
  if (mv.spread || mv.total || mv.moneyline) out.movement = mv;
  return out.spread || out.total || out.moneyline ? out : undefined;
}

/** the pre-game predictor and the live win-probability line (home side, 0..1). Needs at least one of them. */
export function parseEspnWinProb(j: J, state: 'pre' | 'in' | 'post', now: number): WinProbSeries | undefined {
  const ph = num(j.predictor?.homeTeam?.gameProjection), pa = num(j.predictor?.awayTeam?.gameProjection);
  const predictor = ph !== undefined && pa !== undefined && ph + pa > 0 ? { home: ph / (ph + pa), away: pa / (ph + pa) } : undefined;
  const wp = arr(j.winprobability);
  if (wp.length > 3 && state !== 'pre') {
    const step = Math.max(1, Math.ceil(wp.length / 140));
    const points = wp.filter((_, i) => i % step === 0 || i === wp.length - 1).map((w) => Math.max(0, Math.min(1, Number(w.homeWinPercentage ?? 0.5))));
    return { source: 'live', asOf: now, points, ...(predictor ? { predictor } : {}) };
  }
  return predictor ? { source: 'predictor', asOf: now, points: [predictor.home], predictor } : undefined;
}
