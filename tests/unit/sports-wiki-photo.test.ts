// Soccer player photos from Wikimedia (sports audit, Dec 2026): strict match on real recorded Wikidata / Commons answers.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { sameClub, WikiPhotos } from '../../server/src/sports/wikiPhoto';

const fx = JSON.parse(readFileSync(new URL('../fixtures/espn2/wikimedia-kane-dembele-2026-12-07.json', import.meta.url), 'utf8')) as { answers: Record<string, unknown> };
function fake(edit: (url: string, j: any) => any = (_u, j) => j) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const calls: string[] = [];
  const f = (async (url: string) => {
    calls.push(url);
    const j = fx.answers[url];
    if (!j) return new Response('{}', { status: 404 });
    return new Response(JSON.stringify(edit(url, structuredClone(j))), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe('Wikimedia soccer photos', () => {
  it('Harry Kane at Bayern Munich and Ousmane Dembélé at PSG: the Commons photo with its author and licence', async () => {
    const w = new WikiPhotos(fake().f, undefined, 0);
    const k = await w.find('Harry Kane', 'Bayern Munich');
    expect(k?.thumb).toMatch(/^https:\/\/thumb\.wikimedia\.org\/.*Harry_Kane/);
    expect(k?.credit).toBe('Photo: Bryan Berlin, CC BY-SA 4.0, Wikimedia Commons');
    expect((await w.find('Ousmane Dembélé', 'Paris Saint-Germain'))?.qid).toBe('Q20851003');
  });
  it('a former club, an unknown name, or a club that is not his: no photo', async () => {
    const w = new WikiPhotos(fake().f, undefined, 0);
    expect(await w.find('Harry Kane', 'Tottenham Hotspur')).toBeUndefined();
    expect(await w.find('Harry Kane', 'Bayer Leverkusen')).toBeUndefined();
    expect(await w.find('Nobody Atall', 'Arsenal')).toBeUndefined();
  });
  it('a licence that is not free: no photo', async () => {
    const { f } = fake((u, j) => { if (u.includes('commons')) for (const p of Object.values(j.query.pages) as any[]) p.imageinfo[0].extmetadata.LicenseShortName.value = 'All rights reserved'; return j; }); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(await new WikiPhotos(f, undefined, 0).find('Harry Kane', 'Bayern Munich')).toBeUndefined();
  });
  it('two people of that name at that club: no photo (no guessing)', async () => {
    const { f } = fake((u, j) => {
      if (u.includes('wbsearchentities')) j.search = [...j.search, { id: 'Q999999999' }];
      if (u.includes('props=claims')) j.entities.Q999999999 = structuredClone(j.entities.Q969725);
      return j;
    });
    const real = f;
    const f2 = (async (url: string, init?: RequestInit) => real(url.replace(/\|Q999999999/, ''), init)) as unknown as typeof fetch;
    expect(await new WikiPhotos(f2, undefined, 0).find('Harry Kane', 'Bayern Munich')).toBeUndefined();
  });
  it('a 429 stops all calls for ten minutes and is not remembered as "no photo"', async () => {
    let t = 0, n = 0, limited = true;
    const f = (async (url: string) => { n++; if (limited) return new Response('', { status: 429 }); return fake().f(url); }) as unknown as typeof fetch;
    const w = new WikiPhotos(f, undefined, 0, () => t);
    expect(await w.find('Harry Kane', 'Bayern Munich')).toBeUndefined();
    expect(n).toBe(1);
    limited = false;
    expect(await w.find('Harry Kane', 'Bayern Munich')).toBeUndefined();
    expect(n).toBe(1); // paused: no call
    t += 11 * 60_000;
    expect((await w.find('Harry Kane', 'Bayern Munich'))?.license).toBe('CC BY-SA 4.0');
  });
  it('club names: suffixes and accents do not matter; a short name never matches inside another', () => {
    expect(sameClub('Bayern Munich', 'FC Bayern Munich')).toBe(true);
    expect(sameClub('Paris Saint-Germain', 'Paris Saint-Germain F.C.')).toBe(true);
    expect(sameClub('Internazionale', 'FC Internazionale Milano')).toBe(true);
    expect(sameClub('Atlético Madrid', 'Atletico de Madrid')).toBe(true);
    expect(sameClub('Inter', 'Inter Miami CF')).toBe(false);
    expect(sameClub('Manchester City', 'Manchester United F.C.')).toBe(false);
  });
});
