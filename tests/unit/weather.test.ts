// Venue weather (server/src/sports/weather.ts, venues.ts): the 28 Open-Meteo WMO codes, units, stale-on-error, 429 back-off, kill switch, venue resolution.
import { describe, expect, it } from 'vitest';
import { SwrCache } from '../../shared/swr';
import { ATTRIBUTION, WMO, Weather, mapWmo, shapeWeather, weatherUrl } from '../../server/src/sports/weather';
import { HealthBook } from '../../server/src/sports/source-health';
import { UpstreamError } from '../../server/src/sports/sports-infra';
import { resolveVenue, venueCount, venuesNeedingReview, wantsWeather } from '../../server/src/sports/venues';
import venuesJson from '../../server/src/sports/data/venues.json';

const DOC_CODES = [0, 1, 2, 3, 45, 48, 51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 71, 73, 75, 77, 80, 81, 82, 85, 86, 95, 96, 99];
const CONDITIONS = ['clear', 'partly', 'cloudy', 'rain', 'storm', 'snow', 'fog'];
const payload = (code = 61, extra: Record<string, unknown> = {}) => ({
  current: { weather_code: code, is_day: 1, temperature_2m: 61.4, wind_speed_10m: 12.6, precipitation: 0.034, ...extra },
  daily: { temperature_2m_max: [70.2], temperature_2m_min: [48.7], sunrise: ['2026-11-04T06:40'], sunset: ['2026-11-04T16:55'] },
});

describe('WMO code mapping', () => {
  it('covers all 28 documented codes with one of the seven conditions', () => {
    for (const c of DOC_CODES) { const m = mapWmo(c, 1); expect(CONDITIONS).toContain(m.cond); expect(m.label).not.toMatch(/Unknown/); expect([1, 2, 3]).toContain(m.intensity); }
    expect(DOC_CODES.length).toBe(28);
    for (const c of DOC_CODES) expect(WMO[c]).toBeDefined();
  });
  it('groups codes the way the scene expects', () => {
    expect(mapWmo(0, 1).cond).toBe('clear'); expect(mapWmo(2, 1).cond).toBe('partly'); expect(mapWmo(3, 1).cond).toBe('cloudy');
    expect(mapWmo(45, 1).cond).toBe('fog'); expect(mapWmo(63, 1).cond).toBe('rain'); expect(mapWmo(75, 1).cond).toBe('snow'); expect(mapWmo(95, 1).cond).toBe('storm');
  });
  it('intensity grows with the code (light < moderate < heavy)', () => { expect(mapWmo(61, 1).intensity).toBeLessThan(mapWmo(65, 1).intensity); expect(mapWmo(71, 1).intensity).toBeLessThan(mapWmo(75, 1).intensity); });
  it('freezing rain / drizzle and rime fog carry the icy flag; plain rain does not', () => {
    for (const c of [48, 56, 57, 66, 67]) expect(mapWmo(c, 1).icy).toBe(true);
    for (const c of [51, 61, 63, 65, 71]) expect(mapWmo(c, 1).icy).toBe(false);
  });
  it('is_day 0 -> night, absent -> day; an unknown code is cloudy, never a crash', () => {
    expect(mapWmo(0, 0).isDay).toBe(false); expect(mapWmo(0, 1).isDay).toBe(true); expect(mapWmo(0, undefined).isDay).toBe(true);
    expect(mapWmo(1234, 1).cond).toBe('cloudy');
  });
});

describe('shapeWeather', () => {
  it('rounds to whole F / mph, keeps hundredths of an inch, reads today\'s high and low and sun times', () => {
    const w = shapeWeather(payload(), 1000)!;
    expect(w).toMatchObject({ cond: 'rain', tempF: 61, windMph: 13, precipIn: 0.03, hiF: 70, loF: 49, source: 'open-meteo', attribution: 'Weather data by Open-Meteo.com', at: 1000 });
    expect(w.sunrise).toBe('2026-11-04T06:40');
  });
  it('a payload without current or without a weather code is rejected', () => { expect(shapeWeather({}, 1)).toBeUndefined(); expect(shapeWeather({ current: {} }, 1)).toBeUndefined(); });
  it('missing numbers are left out, not zero', () => { const w = shapeWeather({ current: { weather_code: 0 } }, 1)!; expect(w.tempF).toBeUndefined(); expect(w.windMph).toBeUndefined(); expect('hiF' in w).toBe(false); });
  it('the request asks for Fahrenheit, mph and inches', () => { const u = weatherUrl(39.2780123, -76.6227); expect(u).toMatch(/temperature_unit=fahrenheit/); expect(u).toMatch(/wind_speed_unit=mph/); expect(u).toMatch(/precipitation_unit=inch/); expect(u).toMatch(/latitude=39\.2780/); });
  it('attribution string', () => expect(ATTRIBUTION).toBe('Weather data by Open-Meteo.com'));
});

describe('Weather source', () => {
  const ok = (body: unknown, calls: string[] = []) => (async (u: string | URL | Request) => { calls.push(String(u)); return new Response(JSON.stringify(body), { status: 200 }); }) as typeof fetch;
  const fail = (status: number) => (async () => new Response('x', { status })) as typeof fetch;
  it('reads, caches for 15 minutes per venue (one upstream call for two reads)', async () => {
    const calls: string[] = []; let t = 1_000_000;
    const w = new Weather(new SwrCache(() => t), ok(payload(), calls), undefined, undefined, () => t);
    const a = await w.at(39.278, -76.623); await w.at(39.2780004, -76.6230004); // same venue to 3 dp
    expect(a?.cond).toBe('rain'); expect(calls.length).toBe(1);
  });
  it('serves the last good reading flagged stale when the source then fails', async () => {
    let t = 1_000_000; let mode: 'ok' | 'bad' = 'ok';
    const f = (async () => (mode === 'ok' ? new Response(JSON.stringify(payload(0)), { status: 200 }) : new Response('x', { status: 500 }))) as typeof fetch;
    const w = new Weather(new SwrCache(() => t), f, undefined, undefined, () => t);
    expect((await w.at(40, -75))?.stale).toBeUndefined();
    mode = 'bad'; t += 16 * 60_000;
    const s = await w.at(40, -75);
    expect(s).toMatchObject({ cond: 'clear', stale: true });
  });
  it('nothing cached and the call fails -> undefined (the module is simply absent)', async () => {
    const w = new Weather(new SwrCache(), fail(500)); expect(await w.at(1, 2)).toBeUndefined();
  });
  it('a 429 backs off without counting towards hidden, and a bad shape twice hides the module', async () => {
    let t = 1_000_000; const book = new HealthBook(() => t);
    const throw429 = (async () => { throw new UpstreamError(429, 'api.open-meteo.com'); }) as typeof fetch;
    const w = new Weather(new SwrCache(() => t), throw429, book, undefined, () => t);
    for (let i = 0; i < 5; i++) { t += 16 * 60_000; await w.at(10 + i, 10); }
    expect(book.state('open-meteo')).toBe('ok'); expect(book.backedOff('open-meteo')).toBe(true);
    const book2 = new HealthBook(() => t); const bad = new Weather(new SwrCache(() => t), ok({ nope: 1 }), book2, undefined, () => t);
    await bad.at(1, 1); await bad.at(2, 2);
    expect(book2.state('open-meteo')).toBe('hidden');
    expect(await bad.at(3, 3)).toBeUndefined();
  });
  it('SRC_OPEN_METEO=off switches it off with no network call', async () => {
    const calls: string[] = []; process.env.SRC_OPEN_METEO = 'off';
    try { expect(await new Weather(new SwrCache(), ok(payload(), calls)).at(1, 2)).toBeUndefined(); expect(calls.length).toBe(0); } finally { delete process.env.SRC_OPEN_METEO; }
  });
});

describe('venues', () => {
  const all = (venuesJson as { venues: Array<Record<string, any>> }).venues;
  it('every venue has plausible coordinates and a roof', () => {
    expect(venueCount()).toBeGreaterThan(100);
    for (const v of all) { expect(v.lat).toBeGreaterThan(-90); expect(v.lat).toBeLessThan(90); expect(v.lon).toBeGreaterThan(-180); expect(v.lon).toBeLessThan(180); expect(['open', 'retractable', 'dome']).toContain(v.roof); }
  });
  it('hand-entered venues (EPL, MLS) are all flagged needsReview', () => { for (const v of all.filter((x) => x.league === 'eng.1' || x.league === 'usa.1')) expect(v.needsReview).toBe(true); expect(venuesNeedingReview().length).toBeGreaterThan(40); });
  it('resolves by ESPN id, by name, and by a unique city', () => {
    expect(resolveVenue('nfl', { name: 'whatever', espnId: '3883' })?.name).toMatch(/Highmark/);
    expect(resolveVenue('eng.1', { name: 'Anfield' })?.city).toBe('Liverpool');
    expect(resolveVenue('mlb', { name: 'Fenway Park' })?.roof).toBe('open');
    expect(resolveVenue('nfl', { name: 'Nowhere Field', city: 'Atlantis' })).toBeUndefined();
  });
  it('a name from another league does not leak into an NFL / MLB lookup', () => { expect(resolveVenue('mlb', { name: 'Anfield' })).toBeUndefined(); });
  it('weather only for open-air venues that ESPN does not mark indoor; domes and retractable roofs never get it', () => {
    const open = resolveVenue('mlb', { name: 'Fenway Park' }); const retr = all.find((v) => v.league === 'mlb' && v.roof === 'retractable') as any; const dome = all.find((v) => v.league === 'nfl' && v.roof === 'dome') as any;
    expect(wantsWeather(open, undefined)).toBe(true); expect(wantsWeather(open, true)).toBe(false);
    expect(wantsWeather(retr, undefined)).toBe(false); expect(wantsWeather(dome, undefined)).toBe(false); expect(wantsWeather(undefined, undefined)).toBe(false);
  });
});
