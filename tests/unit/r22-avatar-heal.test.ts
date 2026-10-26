import { describe, expect, it } from 'vitest';
import { AvatarArt } from '../../server/src/avatarart';
import { AVATAR_CATALOG } from '../../shared/avatars';

const mkState = () => ({ kvAll: () => [], kvPut: () => undefined }) as never;

describe('AvatarArt self-heal', () => {
  const e = AVATAR_CATALOG.find((x) => x.id === 'veep')!;
  const f = (async (url: string) => {
    const u = String(url);
    if (u.includes(`/tv/${e.tmdb}`)) return new Response(JSON.stringify({ name: 'Planet Earth II', poster_path: '/wrong.jpg' }));
    if (u.includes('/search/tv')) return new Response(JSON.stringify({ results: [{ name: 'Planet Earth', poster_path: '/no.jpg' }, { name: 'Veep', poster_path: '/right.jpg' }] }));
    return new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
  it('uses the searched title when the catalog id points at something else', async () => {
    const a = new AvatarArt(mkState(), 'tok', 'https://x/3', f);
    expect(await a.poster('tv', e.tmdb)).toBe('/right.jpg');
  });
  it('heals a 404 too', async () => {
    const f404 = (async (url: string) => (String(url).includes('/search/') ? new Response(JSON.stringify({ results: [{ name: 'Veep', poster_path: '/r2.jpg' }] })) : new Response('', { status: 404 }))) as unknown as typeof fetch;
    expect(await new AvatarArt(mkState(), 'tok', 'https://x/3', f404).poster('tv', e.tmdb)).toBe('/r2.jpg');
  });
});
