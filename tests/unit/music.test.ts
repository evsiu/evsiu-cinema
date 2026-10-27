import Fastify from 'fastify';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerMusic } from '../../server/src/music';
import { Signer } from '../../server/src/security';

const UID = 'a'.repeat(32);
const ALB = 'b'.repeat(32);
const SONG = 'c'.repeat(32);
let jf: Server;
const seen: string[] = [];
beforeAll(async () => {
  jf = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    const u = req.url ?? '';
    res.setHeader('content-type', 'application/json');
    if (u.startsWith('/Items?') && u.includes('Audio')) return res.end(JSON.stringify({ Items: [{ Id: SONG, Name: 'Song', Artists: ['Band'], ArtistItems: [{ Id: 'd'.repeat(32) }], Album: 'Rec', AlbumId: ALB, AlbumPrimaryImageTag: 'tag', RunTimeTicks: 2_000_000_000, UserData: { IsFavorite: true, PlayCount: 3 }, MediaSources: [{ MediaStreams: [{ Type: 'Audio', Codec: 'flac', BitRate: 900000 }] }] }] }));
    if (u.startsWith('/Items?')) return res.end(JSON.stringify({ Items: [] }));
    if (u.startsWith(`/Audio/${SONG}/universal`)) { res.setHeader('content-type', 'audio/mpeg'); return res.end('AUDIO'); }
    if (u.startsWith(`/Items/${ALB}/Images/Primary`)) { res.setHeader('content-type', 'image/jpeg'); return res.end('IMG'); }
    res.end('{}');
  });
  await new Promise<void>((r) => jf.listen(0, r));
});
afterAll(() => jf.close());

async function app() {
  const a = Fastify();
  const signer = new Signer(Buffer.from('secret'));
  registerMusic(a, {
    cfg: { jellyfinUrl: `http://127.0.0.1:${(jf.address() as AddressInfo).port}`, jellyfinApiKey: 'k' } as never,
    jf: { authHeader: () => 'MediaBrowser Token="t"' } as never,
    signer,
    session: ((req: { headers: Record<string, unknown> }) => { if (!req.headers['x-s']) throw Object.assign(new Error('no'), { statusCode: 401 }); return { token: 't', userId: UID }; }) as never,
  });
  await a.ready();
  return a;
}

describe('music routes', () => {
  it('maps songs, signs stream and art links, and refuses bad or foreign signatures', async () => {
    const a = await app();
    const r = await a.inject({ url: '/api/music/songs', headers: { 'x-s': '1' } });
    const [t] = r.json() as { title: string; src: string; art: string; fav: boolean; durationSec: number; codec: string }[];
    expect(t).toMatchObject({ title: 'Song', fav: true, durationSec: 200, codec: 'flac' });
    expect(t!.src).toMatch(/^\/api\/music\/stream\/c{32}\?u=a{32}&sig=/);
    expect(t!.art).toMatch(/^\/api\/music\/art\/b{32}\?u=/);
    expect((await a.inject({ url: t!.src })).body).toBe('AUDIO'); // header-less: the signature is the credential
    expect((await a.inject({ url: t!.art })).body).toBe('IMG');
    expect((await a.inject({ url: t!.src.replace(/sig=.*/, 'sig=nope') })).statusCode).toBe(401);
    expect((await a.inject({ url: t!.src.replace(SONG, 'e'.repeat(32)) })).statusCode).toBe(401); // a link plays only its own song
    expect((await a.inject({ url: '/api/music/songs' })).statusCode).toBeGreaterThanOrEqual(400); // the data routes need a session
  });
  it('rejects ids that are not Jellyfin ids (no path smuggling)', async () => {
    const a = await app();
    expect((await a.inject({ url: '/api/music/album/..%2F..%2FUsers', headers: { 'x-s': '1' } })).statusCode).toBe(400);
    expect((await a.inject({ method: 'POST', url: '/api/music/fav', payload: { id: '../x', on: true }, headers: { 'x-s': '1' } })).statusCode).toBe(400);
  });
  it('likes and reports plays against the signed-in user', async () => {
    const a = await app();
    seen.length = 0;
    await a.inject({ method: 'POST', url: '/api/music/fav', payload: { id: SONG, on: true }, headers: { 'x-s': '1' } });
    await a.inject({ method: 'POST', url: '/api/music/fav', payload: { id: SONG, on: false }, headers: { 'x-s': '1' } });
    await a.inject({ method: 'POST', url: '/api/music/played', payload: { id: SONG }, headers: { 'x-s': '1' } });
    expect(seen).toEqual([`POST /Users/${UID}/FavoriteItems/${SONG}`, `DELETE /Users/${UID}/FavoriteItems/${SONG}`, `POST /Users/${UID}/PlayedItems/${SONG}`]);
  });
});
