// Batch 17: the three sports data gaps closed with free, keyless sources: live cricket (ESPN scoreboard header feed), UFC round state (ESPN scoreboard + core
// status), Olympic medal tables and the LA 2028 schedule (Wikipedia wikitext). Parsers run on REAL captured answers (tests/fixtures/open/espn_*, wikipedia_*,
// taken 2026-11-05); the contract tests fake fetch. The one shape no real answer could give (a UFC bout in progress) uses a synthetic fixture, marked as such.
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HealthBook } from '../../server/src/sports/source-health';
import { DiskCache, UpstreamError } from '../../server/src/sports/sports-infra';
import { OpenCtx } from '../../server/src/sports/open/ctx';
import { OpenData } from '../../server/src/sports/open';
import { parseCricketHeader } from '../../server/src/sports/open/cricket-live';
import { boutResult, boutState, parseMmaCard } from '../../server/src/sports/open/mma';
import { MEDAL_GAMES, parseLa28Calendar, parseMedalTable } from '../../server/src/sports/open/olympics';

const P = (n: string) => new URL(`../fixtures/open/${n}`, import.meta.url);
const txt = (n: string) => readFileSync(P(n), 'utf8');
const json = (n: string) => JSON.parse(txt(n));
const games = (id: string) => { const g = MEDAL_GAMES.find((x) => x.id === id)!; return { id: g.id, label: g.label, kind: g.kind, para: g.para, year: g.year }; };

const fetcher = (map: Record<string, () => Response>, calls: string[] = []) => (async (u: string | URL | Request) => {
  const url = String(u); calls.push(url);
  const k = Object.keys(map).find((x) => url.includes(x));
  if (!k) return new Response('nope', { status: 404 });
  return map[k]!();
}) as typeof fetch;
const od = (f: typeof fetch, health?: HealthBook, disk?: DiskCache, now?: () => number) => new OpenData(new OpenCtx({ f, health, disk, now }));

describe('cricket-live parser (real ESPN header answer)', () => {
  const r = parseCricketHeader(json('espn_cricket_header.json'));
  it('reads every event with its teams, score lines and state', () => {
    expect(r.matches.length).toBe(9);
    const m = r.matches.find((x) => x.id === '1553591')!;
    expect(m).toMatchObject({ state: 'in', status: 'Stumps', league: expect.stringContaining('Sri Lanka tour of Pakistan'), venue: 'Islamabad Club Cricket Oval, Islamabad' });
    expect(m.teams.map((t) => t.score)).toEqual(['151/8d', '223/7d & 121/6 (38 ov)']);
    expect(m.note).toContain('Sri Lanka lead by 193 runs');
  });
  it('live first, then scheduled by start time; counts what is in play', () => {
    expect(r.live).toBe(r.matches.filter((x) => x.state === 'in').length);
    expect(r.live).toBeGreaterThan(0);
    const states = r.matches.map((x) => x.state);
    expect(states.indexOf('pre')).toBeGreaterThan(states.lastIndexOf('in'));
    const pre = r.matches.filter((x) => x.state === 'pre');
    for (let i = 1; i < pre.length; i++) expect(pre[i - 1]!.start <= pre[i]!.start).toBe(true);
  });
  it('multi-day detail: match days and the last close-of-play line', () => {
    const m = r.matches.find((x) => x.id === '1561212')!;
    expect(m.matchDays).toContain('4-day match');
    expect(m.closeOfPlay).toContain('Dera Murad Jamali Region 2nd innings 134/5');
  });
  it('a feed that is not the expected shape is a shape error, not an empty list', () => {
    expect(() => parseCricketHeader({})).toThrow(/no leagues/);
    expect(() => parseCricketHeader({ sports: [{ id: '1' }] })).toThrow();
  });
});

describe('UFC round state', () => {
  it('real pre-card bouts: weight class and scheduled rounds, no live text', () => {
    const c = parseMmaCard(json('espn_ufc_pre.json'));
    expect(c.event.state).toBe('pre'); expect(c.bouts.length).toBe(14);
    expect(c.bouts[0]).toMatchObject({ id: '401928118', state: 'pre', weightClass: 'Welterweight', rounds: 3 });
    expect(c.bouts.some((b) => b.live)).toBe(false);
    expect(c.bouts.find((b) => b.id === '401932715')!.rounds).toBe(5);
  });
  it('real final card: round and clock the fight ended in', () => {
    const c = parseMmaCard(json('espn_ufc_post.json'), '600061420');
    expect(c.event).toMatchObject({ name: 'UFC Fight Night: Moicano vs. Nolan', state: 'post' });
    expect(c.bouts.find((b) => b.id === '401921310')).toMatchObject({ state: 'post', rounds: 5, round: 3, clock: '1:28', weightClass: 'Lightweight' });
  });
  it('the method comes from the core status: method, detail, round and time', () => {
    expect(boutResult(json('espn_ufc_status_final.json'))).toEqual({ method: 'KO/TKO', detail: 'Elbows', round: 3, time: '1:28' });
    expect(boutResult({ type: { state: 'post' } })).toBeUndefined();
  });
  it('SYNTHETIC (no card was live when this was written): an in-progress bout reads "Round 2 of 3 · 3:41" and makes the event live', () => {
    const j = json('espn_ufc_pre.json');
    const comp = j.events[0].competitions[0];
    comp.status = { clock: 221, displayClock: '3:41', period: 2, type: { id: '2', name: 'STATUS_IN_PROGRESS', state: 'in', completed: false, description: 'In Progress', detail: 'Round 2 - 3:41', shortDetail: 'Round 2 - 3:41' } };
    expect(boutState(comp)).toMatchObject({ state: 'in', round: 2, clock: '3:41', live: 'Round 2 of 3 · 3:41' });
    const c = parseMmaCard(j);
    expect(c.event.state).toBe('in');
    comp.status.period = 0; comp.status.displayClock = '-';
    expect(boutState(comp).live).toBe('Round 2 - 3:41');
  });
  it('an event that is not on that day is a shape error', () => {
    expect(() => parseMmaCard(json('espn_ufc_pre.json'), '1')).toThrow();
    expect(() => parseMmaCard({}, undefined)).toThrow();
  });
});

describe('Olympic medal tables (real Wikipedia wikitext)', () => {
  it('Paris 2024: IOC order, ties share a rank, totals add up, the neutral athletes are listed but unranked', () => {
    const t = parseMedalTable(txt('wikipedia_medals_2024s.txt'), games('paris-2024'));
    expect(t.rows[0]).toMatchObject({ code: 'USA', name: 'United States', gold: 40, silver: 44, bronze: 42, total: 126, rank: 1 });
    expect(t.rows[1]).toMatchObject({ code: 'CHN', gold: 40, rank: 2 });
    expect(t.rows.length).toBe(92);
    const ain = t.rows.find((r) => r.code === 'AIN')!;
    expect(ain.unofficial).toBe(true); expect(ain.rank).toBeUndefined();
    expect(t.rows[t.rows.length - 1]).toBe(ain);
    const ranked = t.rows.filter((r) => !r.unofficial);
    expect(t.totals.gold).toBe(ranked.reduce((a, r) => a + r.gold, 0));
    expect(t.totals.gold).toBe(328);
    for (let i = 1; i < ranked.length; i++) expect(ranked[i - 1]!.rank! <= ranked[i]!.rank!).toBe(true);
  });
  it('Milano Cortina 2026: Norway first with 18-12-11', () => {
    const t = parseMedalTable(txt('wikipedia_medals_2026w.txt'), games('milan-cortina-2026'));
    expect(t.rows[0]).toMatchObject({ code: 'NOR', gold: 18, silver: 12, bronze: 11, total: 41, rank: 1 });
    expect(t.totals.nocs).toBe(29);
  });
  it('equal records share a rank and the next rank skips', () => {
    const wt = ['A', 'B', 'C', 'D', 'E'].map((c, i) => `| gold_${c}${c}${c} = ${i < 2 ? 5 : 1} | silver_${c}${c}${c} = 1 | bronze_${c}${c}${c} = 1`).join('\n');
    const t = parseMedalTable(wt, games('paris-2024'));
    expect(t.rows.map((r) => r.rank)).toEqual([1, 1, 3, 3, 3]);
  });
  it('a page without a medal table is a shape error', () => {
    expect(() => parseMedalTable('== nothing ==', games('paris-2024'))).toThrow(/no medal table/);
  });
});

describe('LA 2028 schedule (real Wikipedia calendar)', () => {
  const s = parseLa28Calendar(txt('wikipedia_la28_calendar.txt'));
  it('351 gold-medal events over 21 days, July 10 to 30 Pacific time', () => {
    expect(s.totalEvents).toBe(351);
    expect(s.days.length).toBe(21);
    expect(s.days[0]!.date).toBe('2028-07-10'); expect(s.days[20]!.date).toBe('2028-07-30');
    expect(s.zone).toBe('America/Los_Angeles');
  });
  it('each sport total matches the calendar\'s own events column', () => {
    expect(s.sports.find((x) => x.name === 'Swimming')).toMatchObject({ events: 41 });
    expect(s.sports.find((x) => x.name === 'Athletics')).toMatchObject({ events: 48 });
    expect(s.sports.find((x) => x.name === 'Cricket')).toMatchObject({ events: 2 });
    const sum = s.sports.reduce((a, x) => a + x.events, 0);
    expect(sum).toBe(351);
  });
  it('a day lists the sports competing, finals first', () => {
    const d = s.days.find((x) => x.date === '2028-07-29')!;
    expect(d.gold).toBe(39);
    expect(d.sports[0]!.gold).toBeGreaterThanOrEqual(d.sports[d.sports.length - 1]!.gold);
  });
  it('a changed layout is a shape error', () => {
    expect(() => parseLa28Calendar('nothing here')).toThrow(/no calendar/);
    expect(() => parseLa28Calendar('<section begin="Calendar" />\n|x\n<section end="Calendar" />')).toThrow(/layout changed/);
  });
});

describe('contract: OpenData with a faked fetch', () => {
  const ESPN_HDR = 'scoreboard/header?sport=cricket';
  it('cricket-live answers source, credit and the matches', async () => {
    const o = od(fetcher({ [ESPN_HDR]: () => new Response(txt('espn_cricket_header.json')) }));
    const r: any = await o.handle('cricket-live', {});
    expect(r).toMatchObject({ available: true, source: 'espn', credit: expect.stringContaining('ESPN') });
    expect(r.data.live).toBeGreaterThan(0);
  });
  it('NEVER throws to the client: a 500, a 429, bad JSON and a wrong shape all answer available:false', async () => {
    for (const bad of [() => new Response('x', { status: 500 }), () => new Response('x', { status: 429 }), () => new Response('<html>'), () => new Response('{"sports":[]}')]) {
      const o = od(fetcher({ [ESPN_HDR]: bad, scoreboard: bad, 'index.php': bad }), new HealthBook());
      expect(await o.handle('cricket-live', {})).toMatchObject({ available: false });
      expect(await o.handle('mma-card', { date: '2026-11-07' })).toMatchObject({ available: false });
      expect(await o.handle('olympics-medals', {})).toMatchObject({ available: false });
      expect(await o.handle('olympics-schedule', {})).toMatchObject({ available: false });
    }
  });
  it('a network error (fetch rejects) is also just unavailable', async () => {
    const o = od((async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch);
    expect(await o.handle('cricket-live', {})).toMatchObject({ available: false, reason: expect.any(String) });
  });
  it('a request that hangs is cut off by the timeout and answers unavailable', async () => {
    const hang = ((_u: string, init?: RequestInit) => new Promise((_res, rej) => { init?.signal?.addEventListener('abort', () => rej(new DOMException('timeout', 'TimeoutError'))); })) as unknown as typeof fetch;
    const o = od(hang);
    const t = Date.now();
    expect(await o.handle('cricket-live', {})).toMatchObject({ available: false });
    expect(Date.now() - t).toBeLessThan(15_000);
  }, 20_000);
  it('the stored copy is served flagged stale when the source then fails', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'evsiu-gaps-')); let t = 5_000_000; const disk = new DiskCache(dir, 8 << 20, () => t);
    let mode: 'ok' | 'down' = 'ok';
    const f = (async () => { if (mode === 'down') throw new UpstreamError(503, 'site.api.espn.com'); return new Response(txt('espn_cricket_header.json')); }) as typeof fetch;
    const o = od(f, new HealthBook(() => t), disk, () => t);
    const a: any = await o.handle('cricket-live', {}); expect(a.stale).toBeUndefined();
    mode = 'down'; t += 60_000;
    const b: any = await o.handle('cricket-live', {});
    expect(b).toMatchObject({ available: true, stale: true }); expect(b.data.matches.length).toBe(9);
  });
  it('live answers are kept 20 s: a second call inside the window makes no request', async () => {
    const calls: string[] = []; let t = 1_000_000;
    const o = od(fetcher({ [ESPN_HDR]: () => new Response(txt('espn_cricket_header.json')) }, calls), undefined, undefined, () => t);
    await o.handle('cricket-live', {}); await o.handle('cricket-live', {});
    expect(calls.length).toBe(1);
    t += 25_000;
    await o.handle('cricket-live', {});
    expect(calls.length).toBe(2);
  });
  it('SRC_ESPN=off: nothing is fetched', async () => {
    process.env.SRC_ESPN = 'off';
    try { const calls: string[] = []; expect(await od(fetcher({}, calls)).handle('cricket-live', {})).toMatchObject({ available: false }); expect(calls.length).toBe(0); } finally { delete process.env.SRC_ESPN; }
  });
  it('SRC_WIKIPEDIA=off: no Olympics request', async () => {
    process.env.SRC_WIKIPEDIA = 'off';
    try { const calls: string[] = []; expect(await od(fetcher({}, calls)).handle('olympics-medals', {})).toMatchObject({ available: false }); expect(calls.length).toBe(0); } finally { delete process.env.SRC_WIKIPEDIA; }
  });

  const status = () => new Response(txt('espn_ufc_status_final.json'));
  it('mma-card: a final card gets each bout\'s method from the core status; one failed status only costs that bout its method', async () => {
    const calls: string[] = [];
    const o = od(fetcher({ '/competitions/401914105/status': () => new Response('x', { status: 500 }), '/status': status, 'mma/ufc/scoreboard': () => new Response(txt('espn_ufc_post.json')) }, calls));
    const r: any = await o.handle('mma-card', { date: '2026-10-31', id: '600061420' });
    expect(r).toMatchObject({ available: true, source: 'espn' });
    expect(r.data.bouts.length).toBe(12);
    expect(r.data.bouts.filter((b: any) => b.result).length).toBe(11);
    expect(r.data.bouts.find((b: any) => b.id === '401914105').result).toBeUndefined();
    expect(r.data.bouts.find((b: any) => b.id === '401921310').result).toMatchObject({ method: 'KO/TKO', detail: 'Elbows' });
    expect(calls[0]).toContain('dates=20261031');
  });
  it('mma-card: an upcoming card asks only for the scoreboard (no status requests)', async () => {
    const calls: string[] = [];
    const o = od(fetcher({ 'mma/ufc/scoreboard': () => new Response(txt('espn_ufc_pre.json')) }, calls));
    const r: any = await o.handle('mma-card', { date: '2026-11-07' });
    expect(r.data.event.state).toBe('pre'); expect(calls.length).toBe(1);
  });
  it('mma-card: bad input is a 400 before any request; an event that is not on that day is unavailable', async () => {
    const calls: string[] = []; const o = od(fetcher({ 'mma/ufc/scoreboard': () => new Response(txt('espn_ufc_pre.json')) }, calls));
    await expect(o.handle('mma-card', { date: 'tomorrow' })).rejects.toMatchObject({ status: 400 });
    await expect(o.handle('mma-card', { date: '2026-11-07', id: 'x;1' })).rejects.toMatchObject({ status: 400 });
    expect(calls.length).toBe(0);
    expect(await o.handle('mma-card', { date: '2026-11-07', id: '999' })).toMatchObject({ available: false });
  });
  it('olympics-medals: whitelisted Games only (unknown id -> 400, no request); the default is the most recent completed Games', async () => {
    const calls: string[] = []; const o = od(fetcher({ '2026_Winter_Olympics_medal_table': () => new Response(txt('wikipedia_medals_2026w.txt')), '2024_Summer_Olympics_medal_table': () => new Response(txt('wikipedia_medals_2024s.txt')) }, calls));
    await expect(o.handle('olympics-medals', { id: '../../etc/passwd' })).rejects.toMatchObject({ status: 400 });
    await expect(o.handle('olympics-medals', { id: 'atlantis-2040' })).rejects.toMatchObject({ status: 400 });
    expect(calls.length).toBe(0);
    const d: any = await o.handle('olympics-medals', {});
    expect(d.data.games.id).toBe('milan-cortina-2026'); expect(d.credit).toContain('Wikipedia');
    expect(d.data.options.length).toBe(MEDAL_GAMES.length);
    const p: any = await o.handle('olympics-medals', { id: 'paris-2024' });
    expect(p.data.rows[0].code).toBe('USA');
    expect(calls.every((c) => c.startsWith('https://en.wikipedia.org/w/index.php?action=raw&title='))).toBe(true);
  });
  it('olympics-schedule: parsed once and kept (a second call makes no request)', async () => {
    const calls: string[] = [];
    const page = `intro\n${txt('wikipedia_la28_calendar.txt')}\noutro`;
    const o = od(fetcher({ '2028_Summer_Olympics': () => new Response(page) }, calls));
    const a: any = await o.handle('olympics-schedule', {}); await o.handle('olympics-schedule', {});
    expect(a.data.totalEvents).toBe(351); expect(calls.length).toBe(1);
  });
  it('three layout failures hide the Wikipedia module (served as unavailable without a request)', async () => {
    const health = new HealthBook(); const calls: string[] = [];
    const o = od(fetcher({ index: () => new Response('== no table here ==') }, calls), health);
    for (let i = 0; i < 3; i++) await o.handle('olympics-medals', { id: i === 0 ? 'paris-2024' : i === 1 ? 'tokyo-2020' : 'beijing-2022' });
    expect(health.state('wikipedia')).toBe('hidden');
    const n = calls.length;
    expect(await o.handle('olympics-medals', {})).toMatchObject({ available: false });
    expect(calls.length).toBe(n);
  });
});
