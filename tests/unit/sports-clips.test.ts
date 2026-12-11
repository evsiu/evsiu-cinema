// Sports › Leagues rework (11 Dec 2026): the silent footage clips (server/src/sports/clips.ts) graded on REAL ESPN news (tests/fixtures/espn-clips/,
// trimmed from live ESPN on 2026-12-11 via local\sports\clips-fixture.mjs), the hide-scores age rule, the sport fallback, and the row order helpers.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { clipFromRecord, footageCandidates, footageScore, SETTLED_MS, settledClips } from '../../server/src/sports/clips';
import { EspnSports } from '../../server/src/sports/espn';
import { SwrCache } from '../../shared/swr';
import { moveRow, orderRows } from '../../shared/league-order';
import { LEAGUES } from '../../shared/sports';

const fx = (n: string) => JSON.parse(readFileSync(new URL(`../fixtures/espn-clips/${n}.json`, import.meta.url), 'utf8'));
const news = fx('espn-news-media');
const media = (l: string) => (news[l].articles as { type: string; headline: string }[]).filter((a) => a.type === 'Media');
const graded = (l: string) => media(l).map((a) => [a.headline, footageScore(a)] as const);

describe('footage grading on real ESPN news', () => {
  it('every NBA "Game Highlights" item is top grade', () => {
    const hl = graded('nba').filter(([h]) => /Game Highlights/.test(h));
    expect(hl.length).toBeGreaterThan(5);
    expect(hl.every(([, s]) => s === 3)).toBe(true);
  });
  it('studio talking heads and vertical phone clips are never picked', () => {
    for (const [h, s] of [...graded('nfl'), ...graded('nba'), ...graded('esp.1'), ...graded('ufc')]) {
      if (/^(Skip Bayless|Stephen A\.|Why |Orlovsky|SVP |Mourinho|García|Was |Jonny Parsons)/.test(h)) expect(s, h).toBe(0);
    }
  });
  it('result / play headlines count as footage', () => {
    const g = new Map([...graded('esp.1'), ...graded('ufc')]);
    for (const h of ['Real Betis wins 6-5 thriller over Atlético Madrid', "Stirling's superstar ascension continues with Prochazka KO", 'Walker wins by KO in the third round']) expect(g.get(h), h).toBeGreaterThan(0);
  });
  it('NFL: the only footage among the talking heads is the game highlight', () => {
    const c = footageCandidates(news.nfl);
    expect(c.length).toBe(1);
    expect(news.nfl.articles.find((a: { id: number }) => String(a.id) === c[0]!.id).headline).toMatch(/Game Highlights/);
  });
  it('candidates: highlights first, newest first, capped', () => {
    const c = footageCandidates(news['esp.1'], 6);
    expect(c.length).toBe(6);
    expect(c.slice(0, 4).every((x) => x.score === 3)).toBe(true);
    for (let i = 1; i < c.length; i++) if (c[i]!.score === c[i - 1]!.score) expect(Date.parse(c[i]!.published)).toBeLessThanOrEqual(Date.parse(c[i - 1]!.published));
  });
});

describe('clip record → playable clip', () => {
  it('takes the HLS master on the allowed host', () => {
    const c = clipFromRecord(fx('espn-clip'), 'nba', '2026-12-11T06:11:58Z')!;
    expect(c.hls).toMatch(/^https:\/\/cmp-espn\.media\.dssott\.com\/.+\/playlist\.m3u8$/);
    expect(c.duration).toBeGreaterThan(10);
    expect(c.league).toBe('nba');
  });
  it('drops any other host, a premium clip and a vertical one', () => {
    const rec = fx('espn-clip');
    const v = rec.videos[0];
    expect(clipFromRecord({ videos: [{ ...v, links: { source: { HLS: { href: 'https://evil.example/x.m3u8' } } } }] }, 'nba', '')).toBeUndefined();
    expect(clipFromRecord({ videos: [{ ...v, premium: true }] }, 'nba', '')).toBeUndefined();
    expect(clipFromRecord({ videos: [{ ...v, videoRatio: '9:16' }] }, 'nba', '')).toBeUndefined();
    expect(clipFromRecord({ videos: [{ ...v, videoRatio: '16:9,9:16' }] }, 'nba', '')).toBeDefined();
  });
});

describe('hide-scores rule: only footage at least a day old', () => {
  const now = Date.parse('2026-12-11T16:00:00Z');
  const at = (h: number) => new Date(now - h * 3600_000).toISOString();
  const c = (id: string, h: number) => ({ id, league: 'nba', hls: `${'https://cmp-espn.media.dssott.com'}/${id}.m3u8`, published: at(h) });
  it('keeps 24 h and older, drops last night', () => {
    expect(SETTLED_MS).toBe(24 * 3600_000);
    expect(settledClips([c('a', 10), c('b', 23.9), c('c', 24), c('d', 60)], now).map((x) => x.id)).toEqual(['c', 'd']);
  });
});

describe('EspnSports.clips (stub fetch)', () => {
  const now = Date.parse('2026-12-11T16:00:00Z');
  const rec = fx('espn-clip');
  const calls: string[] = [];
  const stub = (async (url: string) => {
    const u = String(url);
    calls.push(u);
    const body = u.includes('/basketball/nba/news') ? news.nba : u.includes('/news') ? { articles: [] } : u.includes('/video/clips/') ? rec : {};
    return { ok: true, status: 200, headers: new Headers(), json: async () => body } as unknown as Response;
  }) as unknown as typeof fetch;
  const e = new EspnSports(new SwrCache(() => now), stub, () => now);
  it('a league with footage gets its own clips', async () => {
    const c = await e.clips('nba', false);
    expect(c.length).toBeGreaterThan(0);
    expect(c.every((x) => x.league === 'nba')).toBe(true);
  });
  it('a league with none borrows its sport (WNBA → NBA); nothing from another sport', async () => {
    expect((await e.clips('wnba', false))[0]?.league).toBe('nba');
    expect(await e.clips('ufc', false)).toEqual([]);
  });
  it('hidden scores: last night is not sent', async () => {
    // the stub's clip record is dated 2026-12-11 06:11 (10 h before `now`)
    expect(await e.clips('nba', true)).toEqual([]);
  });
  it('the news feed is read once per league (cached)', async () => {
    const before = calls.filter((u) => u.includes('/nba/news')).length;
    await e.clips('nba', false);
    expect(calls.filter((u) => u.includes('/nba/news')).length).toBe(before);
  });
});

describe('EspnSports.clips keeps day-old footage for hidden scores', () => {
  const now = Date.parse('2026-12-11T16:00:00Z');
  const ages = [2, 4, 6, 8, 10, 12, 30, 40, 50, 60, 70];
  const at = (h: number) => new Date(now - h * 3600_000).toISOString();
  const articles = ages.map((h, i) => ({ id: 9000 + i, type: 'Media', headline: `Game ${i}: Game Highlights`, published: at(h), premium: false }));
  const rec = (id: number) => ({ videos: [{ id, premium: false, videoRatio: '16:9,9:16', duration: 60, originalPublishDate: at(ages[id - 9000]!), links: { source: { HLS: { href: `https://cmp-espn.media.dssott.com/x/${id}.m3u8` } } } }] });
  const stub = (async (url: string) => {
    const u = String(url);
    const m = /video\/clips\/(\d+)/.exec(u);
    const body = u.includes('/basketball/nba/news') ? { articles } : u.includes('/news') ? { articles: [] } : m ? rec(Number(m[1])) : {};
    return { ok: true, status: 200, headers: new Headers(), json: async () => body } as unknown as Response;
  }) as unknown as typeof fetch;
  const e = new EspnSports(new SwrCache(() => now), stub, () => now);
  it('scores shown: the 4 newest', async () => {
    expect((await e.clips('nba', false)).map((c) => c.id)).toEqual(['9000', '9001', '9002', '9003']);
  });
  it('scores hidden: up to 4 clips a day old or more, even when the 4 newest are all from last night', async () => {
    const c = await e.clips('nba', true);
    expect(c.map((x) => x.id)).toEqual(['9006', '9007', '9008', '9009']);
    expect(c.every((x) => now - Date.parse(x.published) >= SETTLED_MS)).toBe(true);
  });
});

describe('row order', () => {
  it('default: followed leagues first, then the standard order, then Olympics and Cricket', () => {
    const o = orderRows(undefined, new Set(['nhl']));
    expect(o[0]).toBe('nhl');
    expect(o.length).toBe(LEAGUES.length + 2);
    expect(o.slice(-2)).toEqual(['olympics', 'cricket']);
  });
  it('a saved order wins; unknown and duplicate ids are dropped; new leagues are appended', () => {
    const o = orderRows(['nba', 'gone', 'nba', 'eng.1'], new Set());
    expect(o.slice(0, 2)).toEqual(['nba', 'eng.1']);
    expect(new Set(o).size).toBe(o.length);
    expect(o).toContain('nfl');
  });
  it('moveRow stops at the ends', () => {
    expect(moveRow(['a', 'b', 'c'], 'b', -1)).toEqual(['b', 'a', 'c']);
    expect(moveRow(['a', 'b', 'c'], 'a', -1)).toEqual(['a', 'b', 'c']);
    expect(moveRow(['a', 'b', 'c'], 'c', 1)).toEqual(['a', 'b', 'c']);
  });
});
