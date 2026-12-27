// Radarr's own searches get the app's rule against cinema recordings: same tags, every profile, put back when a sync resets it
import { describe, expect, it } from 'vitest';
import { ensureTheatreFormat, THEATRE_FORMAT, THEATRE_REGEX } from '../../server/src/arr/theatre-format';
import { theatreCopy } from '../../server/src/pipeline/release-rank';

describe('the rule in Radarr', () => {
  it.each([
    ['Paper.Moths.2011.1080p.HDCAM.x264-GRP', true], ['Paper.Moths.2011.CAM.x264-GRP', true], ['Paper Moths (2011) HDTS 720p', true], ['Paper.Moths.2011.TS.XviD-GRP', true],
    ['Paper.Moths.2011.TELESYNC-GRP', true], ['Paper.Moths.2011.HDTC.x264', true], ['Paper.Moths.2011.DVDSCR.x264-GRP', true], ['Paper_Moths_2011_CAM_x264', true], ['paper.moths.2011.camrip-grp', true],
    ['Cam.2018.1080p.WEB-DL.DDP5.1-GRP', false], ['TS.2019.1080p.WEB-DL-GRP', false], ['Paper.Moths.2011.1080p.BluRay.DTS.x264-GRP', false], ['Harbour.Fog.1938.1080p.BluRay.FLAC.1.0.x264-GRP', false], ['Camp.Lantern.1994.DVDRip.x264-GRP', false], ['Glass.2049.TS.Orchard.2017.1080p.WEB-DL-GRP', false],
  ])('%s → %s, the same as the app', (title, bad) => {
    expect(new RegExp(THEATRE_REGEX, 'i').test(title)).toBe(bad);
    expect(theatreCopy({ title } as never)).toBe(bad);
  });

  const radarr = () => {
    const db = { formats: [] as { id: number; name: string }[], profiles: [{ id: 1, name: 'A', minFormatScore: 0, formatItems: [{ format: 3, name: 'LQ', score: -10000 }] }, { id: 2, name: 'B', formatItems: [] as { format: number; name: string; score: number }[] }] };
    const writes: string[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const p = new URL(url).pathname.replace('/api/v3/', '');
      const m = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (m !== 'GET') writes.push(`${m} ${p}`);
      if (m === 'POST') { db.formats.push({ ...body, id: 9 }); for (const q of db.profiles) q.formatItems.push({ format: 9, name: body.name, score: 0 }); return new Response(JSON.stringify(db.formats.at(-1))); }
      if (m === 'PUT' && p.startsWith('qualityprofile')) db.profiles = db.profiles.map((q) => (q.id === body.id ? body : q));
      if (m === 'PUT' && p.startsWith('customformat')) db.formats = [body];
      return new Response(JSON.stringify(p === 'customformat' ? db.formats : p === 'qualityprofile' ? db.profiles : {}));
    }) as unknown as typeof fetch;
    return { db, writes, run: () => ensureTheatreFormat(fetchImpl, { url: 'http://r', apiKey: 'k' }) };
  };

  it('adds it to every profile, keeps the other scores, and then has nothing to do', async () => {
    const r = radarr();
    expect(await r.run()).toEqual(['format added', 'profile A', 'profile B']);
    expect(r.db.profiles[0]!.formatItems).toEqual([{ format: 3, name: 'LQ', score: -10000 }, { format: 9, name: THEATRE_FORMAT, score: -10000 }]);
    r.writes.length = 0;
    expect(await r.run()).toEqual([]);
    expect(r.writes).toEqual([]);
  });
  it('puts a reset score back, leaves a chosen one', async () => {
    const r = radarr();
    await r.run();
    r.db.profiles[0]!.formatItems[1]!.score = 0;
    r.db.profiles[1]!.formatItems[0]!.score = -50;
    expect(await r.run()).toEqual(['profile A']);
    expect(r.db.profiles[1]!.formatItems[0]!.score).toBe(-50);
  });
});
