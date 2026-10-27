// Music tab backend: a thin, typed layer over the Jellyfin music library (albums, artists, playlists, mixes, lyrics, favourites).
// Audio and cover art are served through signed, header-less URLs (an <audio>/<img> can't send our session header); the signature
// binds the item and the user, so a link only plays that one thing for that one user.
import axios, { type AxiosInstance } from 'axios';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { Readable } from 'node:stream';
import { MUSIC_API, type LyricLine, type MusicAlbum, type MusicArtist, type MusicPlaylist, type MusicRow, type MusicTrack } from '../../shared/music';
import type { Session } from './catalog';
import type { Config } from './config';
import { HttpError } from './errors';
import type { JellyfinAdapter } from './jellyfin';
import type { Signer } from './security';

type J = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const TICKS = 10_000_000;
const ID = /^[0-9a-f]{32}$/i;
const idOf = (v: unknown): string => {
  const s = String(v ?? '').replace(/-/g, '');
  if (!ID.test(s)) throw new HttpError(400, 'Bad id');
  return s.toLowerCase();
};

export function registerMusic(app: FastifyInstance, o: { cfg: Config; jf: JellyfinAdapter; signer: Signer; session: (req: FastifyRequest) => Session }): void {
  const { cfg, jf, signer } = o;
  const http: AxiosInstance = axios.create({ baseURL: cfg.jellyfinUrl, timeout: 15_000 });
  const auth = (s: Session) => ({ Authorization: jf.authHeader(s.token) });
  const get = async <T = J>(s: Session, path: string, params: Record<string, unknown> = {}): Promise<T> => {
    try {
      return (await http.get<T>(path, { headers: auth(s), params })).data;
    } catch (e) {
      throw new HttpError(502, `Music library unavailable: ${(e as Error).message}`);
    }
  };
  const sigOf = (kind: string, id: string, uid: string) => signer.sign(`music:${kind}:${id}:${uid}`);
  const art = (s: Session, id: string | undefined, tag?: string) => (id ? `/api/music/art/${id}?u=${s.userId}&sig=${sigOf('art', id, s.userId)}${tag ? `&t=${encodeURIComponent(tag)}` : ''}` : '');
  const artFor = (s: Session, x: J) => {
    if (x.ImageTags?.Primary) return art(s, x.Id, x.ImageTags.Primary);
    if (x.AlbumPrimaryImageTag && x.AlbumId) return art(s, x.AlbumId, x.AlbumPrimaryImageTag);
    if (x.ParentPrimaryImageTag && x.ParentId) return art(s, x.ParentId, x.ParentPrimaryImageTag);
    return '';
  };
  const track = (s: Session, x: J): MusicTrack => {
    const ms = x.MediaSources?.[0] ?? {};
    const st = (ms.MediaStreams ?? []).find((m: J) => m.Type === 'Audio') ?? {};
    return {
      id: x.Id, title: x.Name ?? '', artist: x.Artists?.[0] ?? x.AlbumArtist ?? '', artistId: x.ArtistItems?.[0]?.Id ?? x.AlbumArtists?.[0]?.Id,
      album: x.Album ?? '', albumId: x.AlbumId, durationSec: Math.round((x.RunTimeTicks ?? 0) / TICKS), trackNo: x.IndexNumber, disc: x.ParentIndexNumber,
      year: x.ProductionYear, fav: !!x.UserData?.IsFavorite, plays: x.UserData?.PlayCount ?? 0, art: artFor(s, x),
      src: `/api/music/stream/${x.Id}?u=${s.userId}&sig=${sigOf('stream', x.Id, s.userId)}`,
      codec: st.Codec, bitrateKbps: st.BitRate ? Math.round(st.BitRate / 1000) : undefined,
    };
  };
  const album = (s: Session, x: J): MusicAlbum => ({
    id: x.Id, title: x.Name ?? '', artist: x.AlbumArtist ?? x.Artists?.[0] ?? '', artistId: x.AlbumArtists?.[0]?.Id ?? x.ArtistItems?.[0]?.Id, year: x.ProductionYear,
    trackCount: x.ChildCount ?? 0, durationSec: Math.round((x.RunTimeTicks ?? 0) / TICKS), art: artFor(s, x), genres: x.Genres ?? [], fav: !!x.UserData?.IsFavorite,
  });
  const artist = (s: Session, x: J): MusicArtist => ({ id: x.Id, name: x.Name ?? '', art: artFor(s, x), albumCount: x.AlbumCount, fav: !!x.UserData?.IsFavorite });
  const playlist = (s: Session, x: J): MusicPlaylist => ({ id: x.Id, name: x.Name ?? '', trackCount: x.ChildCount ?? 0, durationSec: Math.round((x.RunTimeTicks ?? 0) / TICKS), art: artFor(s, x) });

  const base = (s: Session) => ({ UserId: s.userId, Recursive: true, EnableTotalRecordCount: false });
  const FIELDS = 'Genres,ParentId,MediaSources,ChildCount,ProductionYear';
  const items = async (s: Session, q: Record<string, unknown>): Promise<J[]> => (await get<{ Items?: J[] }>(s, '/Items', { ...base(s), Fields: FIELDS, ...q })).Items ?? [];
  const tracks = (s: Session, q: Record<string, unknown>) => items(s, { IncludeItemTypes: 'Audio', ...q }).then((a) => a.map((x) => track(s, x)));
  const albums = (s: Session, q: Record<string, unknown>) => items(s, { IncludeItemTypes: 'MusicAlbum', ...q }).then((a) => a.map((x) => album(s, x)));
  const artistsOf = async (s: Session, q: Record<string, unknown>) => ((await get<{ Items?: J[] }>(s, '/Artists/AlbumArtists', { UserId: s.userId, Fields: 'ChildCount', ...q })).Items ?? []).map((x) => artist(s, x));

  app.get(MUSIC_API.home, async (req) => {
    const s = o.session(req);
    const [recent, newest, mostPlayed, faves, pls, artists, counts] = await Promise.all([
      tracks(s, { SortBy: 'DatePlayed', SortOrder: 'Descending', Filters: 'IsPlayed', Limit: 20 }),
      albums(s, { SortBy: 'DateCreated', SortOrder: 'Descending', Limit: 20 }),
      tracks(s, { SortBy: 'PlayCount', SortOrder: 'Descending', Filters: 'IsPlayed', Limit: 20 }),
      tracks(s, { Filters: 'IsFavorite', SortBy: 'DateCreated', SortOrder: 'Descending', Limit: 20 }),
      items(s, { IncludeItemTypes: 'Playlist', MediaTypes: 'Audio', Limit: 20 }).then((a) => a.map((x) => playlist(s, x))),
      artistsOf(s, { Limit: 24, SortBy: 'Random' }),
      get<J>(s, '/Items/Counts', { UserId: s.userId }).catch(() => ({})),
    ]);
    const rows: MusicRow[] = [];
    if (recent.length) rows.push({ id: 'recent', title: 'Jump back in', kind: 'tracks', tracks: recent });
    if (newest.length) rows.push({ id: 'new', title: 'Recently added', kind: 'albums', albums: newest });
    if (pls.length) rows.push({ id: 'playlists', title: 'Your playlists', kind: 'playlists', playlists: pls });
    if (mostPlayed.length) rows.push({ id: 'top', title: 'On repeat', kind: 'tracks', tracks: mostPlayed });
    if (artists.length) rows.push({ id: 'artists', title: 'Artists', kind: 'artists', artists });
    if (faves.length) rows.push({ id: 'faves', title: 'Liked songs', kind: 'tracks', tracks: faves });
    const c = counts as J;
    return { rows, empty: !newest.length && !artists.length, counts: { albums: c.AlbumCount ?? newest.length, artists: c.ArtistCount ?? artists.length, songs: c.SongCount ?? 0 } };
  });
  app.get<{ Querystring: { sort?: string; q?: string; start?: string; limit?: string; genre?: string } }>(MUSIC_API.albums, async (req) => {
    const s = o.session(req);
    const sort = { added: ['DateCreated', 'Descending'], name: ['SortName', 'Ascending'], year: ['ProductionYear,SortName', 'Descending'], artist: ['AlbumArtist,SortName', 'Ascending'] }[req.query.sort ?? 'name'] ?? ['SortName', 'Ascending'];
    return albums(s, { SortBy: sort[0], SortOrder: sort[1], SearchTerm: req.query.q || undefined, Genres: req.query.genre || undefined, StartIndex: Number(req.query.start) || 0, Limit: Math.min(200, Number(req.query.limit) || 120) });
  });
  app.get<{ Querystring: { q?: string; start?: string; limit?: string } }>(MUSIC_API.artists, async (req) => {
    const s = o.session(req);
    return artistsOf(s, { SortBy: 'SortName', SearchTerm: req.query.q || undefined, StartIndex: Number(req.query.start) || 0, Limit: Math.min(300, Number(req.query.limit) || 150) });
  });
  app.get<{ Querystring: { sort?: string; start?: string; limit?: string; fav?: string } }>(MUSIC_API.songs, async (req) => {
    const s = o.session(req);
    const sort = req.query.sort === 'plays' ? ['PlayCount', 'Descending'] : req.query.sort === 'added' ? ['DateCreated', 'Descending'] : ['SortName', 'Ascending'];
    return tracks(s, { SortBy: sort[0], SortOrder: sort[1], Filters: req.query.fav === '1' ? 'IsFavorite' : undefined, StartIndex: Number(req.query.start) || 0, Limit: Math.min(300, Number(req.query.limit) || 150) });
  });
  app.get<{ Params: { id: string } }>('/api/music/album/:id', async (req) => {
    const s = o.session(req);
    const id = idOf(req.params.id);
    const [a, ts] = await Promise.all([get<J>(s, `/Items/${id}`, { UserId: s.userId }), tracks(s, { ParentId: id, Recursive: false, SortBy: 'ParentIndexNumber,IndexNumber,SortName' })]);
    return { album: { ...album(s, a), trackCount: ts.length, durationSec: ts.reduce((n, t) => n + t.durationSec, 0) }, tracks: ts };
  });
  app.get<{ Params: { id: string } }>('/api/music/artist/:id', async (req) => {
    const s = o.session(req);
    const id = idOf(req.params.id);
    const [a, top, als, sim] = await Promise.all([
      get<J>(s, `/Items/${id}`, { UserId: s.userId }),
      tracks(s, { ArtistIds: id, SortBy: 'PlayCount,SortName', SortOrder: 'Descending', Limit: 10 }),
      albums(s, { ArtistIds: id, SortBy: 'ProductionYear,SortName', SortOrder: 'Descending' }),
      get<{ Items?: J[] }>(s, `/Items/${id}/Similar`, { UserId: s.userId, Limit: 12 }).then((r) => (r.Items ?? []).map((x) => artist(s, x))).catch(() => []),
    ]);
    return { artist: { ...artist(s, a), albumCount: als.length }, overview: a.Overview, top, albums: als, similar: sim };
  });
  app.get(MUSIC_API.playlists, async (req) => {
    const s = o.session(req);
    return (await items(s, { IncludeItemTypes: 'Playlist', MediaTypes: 'Audio', SortBy: 'SortName' })).map((x) => playlist(s, x));
  });
  app.get<{ Params: { id: string } }>('/api/music/playlist/:id', async (req) => {
    const s = o.session(req);
    const id = idOf(req.params.id);
    const [p, r] = await Promise.all([get<J>(s, `/Items/${id}`, { UserId: s.userId }), get<{ Items?: J[] }>(s, `/Playlists/${id}/Items`, { UserId: s.userId, Fields: FIELDS })]);
    const ts = (r.Items ?? []).map((x) => track(s, x));
    return { playlist: { ...playlist(s, p), trackCount: ts.length, durationSec: ts.reduce((n, t) => n + t.durationSec, 0) }, tracks: ts };
  });
  app.get<{ Querystring: { q?: string } }>(MUSIC_API.search, async (req) => {
    const s = o.session(req);
    const q = (req.query.q ?? '').trim().slice(0, 80);
    if (!q) return { tracks: [], albums: [], artists: [], playlists: [] };
    const [t, a, ar, p] = await Promise.all([
      tracks(s, { SearchTerm: q, Limit: 25 }),
      albums(s, { SearchTerm: q, Limit: 20 }),
      artistsOf(s, { SearchTerm: q, Limit: 20 }),
      items(s, { IncludeItemTypes: 'Playlist', MediaTypes: 'Audio', SearchTerm: q, Limit: 10 }).then((x) => x.map((y) => playlist(s, y))),
    ]);
    return { tracks: t, albums: a, artists: ar, playlists: p };
  });
  app.get(MUSIC_API.genres, async (req) => {
    const s = o.session(req);
    return ((await get<{ Items?: J[] }>(s, '/MusicGenres', { UserId: s.userId, SortBy: 'SortName' })).Items ?? []).map((g) => ({ id: g.Id as string, name: g.Name as string }));
  });
  // "radio": Jellyfin's instant mix from a song, album, artist, playlist or genre
  app.get<{ Params: { id: string } }>('/api/music/mix/:id', async (req) => {
    const s = o.session(req);
    const r = await get<{ Items?: J[] }>(s, `/Items/${idOf(req.params.id)}/InstantMix`, { UserId: s.userId, Limit: 60, Fields: FIELDS });
    return (r.Items ?? []).map((x) => track(s, x));
  });
  app.get<{ Params: { id: string } }>('/api/music/lyrics/:id', async (req) => {
    const s = o.session(req);
    try {
      const r = await get<J>(s, `/Audio/${idOf(req.params.id)}/Lyrics`);
      const lines: LyricLine[] = (r.Lyrics ?? []).map((l: J) => ({ t: typeof l.Start === 'number' ? l.Start / TICKS : undefined, text: String(l.Text ?? '') }));
      return { synced: lines.length > 0 && lines.every((l) => l.t !== undefined), lines };
    } catch {
      return { synced: false, lines: [] };
    }
  });
  app.post<{ Body: { id: string; on: boolean } }>(MUSIC_API.fav, async (req) => {
    const s = o.session(req);
    const id = idOf(req.body?.id);
    await (req.body?.on ? http.post(`/Users/${s.userId}/FavoriteItems/${id}`, null, { headers: auth(s) }) : http.delete(`/Users/${s.userId}/FavoriteItems/${id}`, { headers: auth(s) }));
    return { ok: true };
  });
  // a finished song counts as a play (feeds "On repeat", Jump back in and the Jellyfin play count)
  app.post<{ Body: { id: string } }>(MUSIC_API.played, async (req) => {
    const s = o.session(req);
    await http.post(`/Users/${s.userId}/PlayedItems/${idOf(req.body?.id)}`, null, { headers: auth(s) });
    return { ok: true };
  });

  const check = (kind: string, req: FastifyRequest<{ Params: { id: string }; Querystring: { u?: string; sig?: string } }>) => {
    const id = idOf(req.params.id);
    const u = req.query.u ?? '';
    if (!ID.test(u) || !signer.verify(`music:${kind}:${id}:${u}`, req.query.sig)) throw new HttpError(401, 'Link expired');
    return { id, u };
  };
  app.get<{ Params: { id: string }; Querystring: { u?: string; sig?: string; t?: string; w?: string } }>('/api/music/art/:id', async (req, reply: FastifyReply) => {
    const { id } = check('art', req);
    const w = Math.min(1200, Math.max(48, Number(req.query.w) || 400));
    const up = await http.get(`/Items/${id}/Images/Primary`, { params: { maxWidth: w, quality: 85, tag: req.query.t }, headers: { Authorization: jf.authHeader(cfg.jellyfinApiKey) }, responseType: 'stream', validateStatus: () => true });
    if (up.status !== 200) return reply.code(404).send({ error: 'No cover' });
    return reply.header('content-type', up.headers['content-type'] ?? 'image/jpeg').header('cache-control', 'public, max-age=604800, immutable').send(up.data as Readable);
  });
  app.get<{ Params: { id: string }; Querystring: { u?: string; sig?: string } }>('/api/music/stream/:id', async (req, reply: FastifyReply) => {
    const { id, u } = check('stream', req);
    const headers: Record<string, string> = { Authorization: jf.authHeader(cfg.jellyfinApiKey) };
    if (req.headers.range) headers.Range = String(req.headers.range);
    // universal: direct-plays what the browser can decode, else a 256 kbps AAC/MP3 transcode
    const up = await http.get(`/Audio/${id}/universal`, {
      params: { UserId: u, DeviceId: 'evsiu-music', audioCodec: 'aac,mp3,opus,flac', container: 'mp3,aac,m4a,flac,webma,webm,wav,ogg', transcodingContainer: 'mp3', transcodingProtocol: 'http', maxStreamingBitrate: 320000, enableRedirection: false },
      headers, responseType: 'stream', validateStatus: () => true, timeout: 0,
    });
    if (up.status >= 400) return reply.code(up.status === 404 ? 404 : 502).send({ error: 'Song unavailable' });
    reply.code(up.status);
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) if (up.headers[h]) reply.header(h, up.headers[h] as string);
    reply.header('cache-control', 'private, max-age=3600');
    req.raw.on('close', () => (up.data as Readable).destroy());
    return reply.send(up.data as Readable);
  });
}
