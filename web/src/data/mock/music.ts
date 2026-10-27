// Demo music library (no real audio: each song is a quiet generated tone) so the Music tab can be shown and tested without a NAS.
import type { MusicAlbum, MusicArtist, MusicHome, MusicPlaylist, MusicTrack } from '../../../../shared/music';

const ARTISTS = ['Moss & Lantern', 'Paper Satellites', 'Juniper Hollow', 'The Quiet Engines', 'Marlow Vane', 'Tidepool Choir', 'Okapi Sunday', 'Velvet Cartographers'];
const WORDS = ['Glass', 'Orchard', 'Static', 'Harbor', 'Ember', 'Paper', 'Lowlight', 'Cedar', 'Meridian', 'Signal', 'Fable', 'Drift', 'Saffron', 'Tangent', 'Halcyon', 'Mirror'];
const TAIL = ['Hours', 'Weather', 'Season', 'Letters', 'Gardens', 'Echoes', 'Rooms', 'Tides'];
const hue = (s: string) => [...s].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 360, 7);
export function cover(seed: string): string {
  const h = hue(seed);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${h} 70% 55%)"/><stop offset="1" stop-color="hsl(${(h + 55) % 360} 65% 28%)"/></linearGradient></defs><rect width="200" height="200" fill="url(#g)"/><circle cx="${60 + (h % 80)}" cy="${70 + (h % 60)}" r="${40 + (h % 30)}" fill="hsl(${(h + 180) % 360} 80% 70%)" opacity=".35"/><circle cx="150" cy="150" r="34" fill="none" stroke="#fff" stroke-opacity=".45" stroke-width="3"/></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}
let wav = '';
function tone(): string {
  if (wav || typeof URL === 'undefined') return wav;
  const rate = 4000, n = rate * 40, b = new Uint8Array(44 + n), v = new DataView(b.buffer);
  const w = (o: number, t: string) => [...t].forEach((c, i) => b[o + i] = c.charCodeAt(0));
  w(0, 'RIFF'); v.setUint32(4, 36 + n, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true); w(36, 'data'); v.setUint32(40, n, true);
  for (let i = 0; i < n; i++) b[44 + i] = 128 + Math.round(Math.sin(i / 9) * 3);
  wav = URL.createObjectURL(new Blob([b], { type: 'audio/wav' }));
  return wav;
}
const rng = (s: string) => { let x = hue(s) + 1; return () => (x = (x * 9301 + 49297) % 233280) / 233280; };

const artists: MusicArtist[] = ARTISTS.map((name, i) => ({ id: `ar${i}`, name, art: cover(name), albumCount: 2, fav: i === 1 }));
const albums: MusicAlbum[] = [];
const tracks: MusicTrack[] = [];
ARTISTS.forEach((name, ai) => {
  for (let k = 0; k < 2; k++) {
    const r = rng(name + k);
    const title = `${WORDS[(ai * 2 + k) % WORDS.length]} ${TAIL[(ai + k * 3) % TAIL.length]}`;
    const id = `al${ai}${k}`;
    const n = 8 + Math.floor(r() * 4);
    const list: MusicTrack[] = [];
    for (let t = 0; t < n; t++) {
      const dur = 150 + Math.floor(r() * 140);
      list.push({ id: `${id}t${t}`, title: `${WORDS[Math.floor(r() * WORDS.length)]} ${WORDS[Math.floor(r() * WORDS.length)]}`, artist: name, artistId: `ar${ai}`, album: title, albumId: id, durationSec: dur, trackNo: t + 1, disc: 1, year: 2016 + ai + k * 3, fav: t === 2 && ai % 3 === 0, plays: Math.floor(r() * 40), art: cover(title), src: '', codec: t % 2 ? 'flac' : 'mp3', bitrateKbps: t % 2 ? 980 : 320 });
    }
    tracks.push(...list);
    albums.push({ id, title, artist: name, artistId: `ar${ai}`, year: 2016 + ai + k * 3, trackCount: n, durationSec: list.reduce((a, t) => a + t.durationSec, 0), art: cover(title), genres: [['Indie', 'Dream pop', 'Folk', 'Electronic'][ai % 4]!], fav: false });
  }
});
const playlists: MusicPlaylist[] = [
  { id: 'pl0', name: 'Late night drive', trackCount: 12, durationSec: 2900, art: cover('Late night drive') },
  { id: 'pl1', name: 'Sunday kitchen', trackCount: 14, durationSec: 3300, art: cover('Sunday kitchen') },
  { id: 'pl2', name: 'Focus', trackCount: 20, durationSec: 4700, art: cover('Focus') },
];
const plTracks = (id: string) => tracks.filter((_, i) => (i + Number(id.slice(2)) * 3) % 5 === 0).slice(0, 14);
const withSrc = (t: MusicTrack): MusicTrack => ({ ...t, src: tone() });
const favs = new Set(tracks.filter((t) => t.fav).map((t) => t.id));
const fix = (t: MusicTrack): MusicTrack => ({ ...withSrc(t), fav: favs.has(t.id) });
const LYRICS = ['Hold the lantern up a little higher', 'The river keeps a ledger of our names', 'Every window hums the same old chorus', 'And the morning comes in sideways, soft and plain', 'We were paper satellites', 'Circling something we could never say', 'Turn the static into weather', 'Let it rain on every wire'];

export async function mockMusicApi<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const [route, qs = ''] = path.split('?');
  const q = new URLSearchParams(qs);
  const m = (re: RegExp) => route!.match(re)?.[1];
  const out = (v: unknown) => v as T;
  if (route === '/api/music/home') {
    const home: MusicHome = {
      empty: false, counts: { albums: albums.length, artists: artists.length, songs: tracks.length },
      rows: [
        { id: 'recent', title: 'Jump back in', kind: 'tracks', tracks: tracks.filter((_, i) => i % 9 === 0).slice(0, 12).map(fix) },
        { id: 'new', title: 'Recently added', kind: 'albums', albums: albums.slice(0, 12) },
        { id: 'playlists', title: 'Your playlists', kind: 'playlists', playlists },
        { id: 'top', title: 'On repeat', kind: 'tracks', tracks: [...tracks].sort((a, b) => b.plays - a.plays).slice(0, 10).map(fix) },
        { id: 'artists', title: 'Artists', kind: 'artists', artists },
        { id: 'faves', title: 'Liked songs', kind: 'tracks', tracks: tracks.filter((t) => favs.has(t.id)).map(fix) },
      ],
    };
    return out(home);
  }
  if (route === '/api/music/albums') return out([...albums].sort((a, b) => (q.get('sort') === 'year' ? (b.year ?? 0) - (a.year ?? 0) : a.title.localeCompare(b.title))));
  if (route === '/api/music/artists') return out(artists);
  if (route === '/api/music/songs') return out(tracks.filter((t) => q.get('fav') !== '1' || favs.has(t.id)).slice(0, 150).map(fix));
  if (route === '/api/music/playlists') return out(playlists);
  if (route === '/api/music/genres') return out([{ id: 'g1', name: 'Indie' }, { id: 'g2', name: 'Dream pop' }, { id: 'g3', name: 'Folk' }, { id: 'g4', name: 'Electronic' }]);
  let id = m(/^\/api\/music\/album\/(.+)$/);
  if (id) { const a = albums.find((x) => x.id === id)!; return out({ album: a, tracks: tracks.filter((t) => t.albumId === id).map(fix) }); }
  id = m(/^\/api\/music\/artist\/(.+)$/);
  if (id) {
    const a = artists.find((x) => x.id === id)!;
    return out({ artist: a, overview: `${a.name} make quiet, handmade records about weather, rooms and the people in them. (Demo data.)`, top: tracks.filter((t) => t.artistId === id).sort((x, y) => y.plays - x.plays).slice(0, 5).map(fix), albums: albums.filter((x) => x.artistId === id), similar: artists.filter((x) => x.id !== id).slice(0, 6) });
  }
  id = m(/^\/api\/music\/playlist\/(.+)$/);
  if (id) return out({ playlist: playlists.find((p) => p.id === id)!, tracks: plTracks(id).map(fix) });
  id = m(/^\/api\/music\/mix\/(.+)$/);
  if (id) return out([...tracks].sort(() => Math.random() - 0.5).slice(0, 25).map(fix));
  if (route === '/api/music/search') {
    const s = (q.get('q') ?? '').toLowerCase();
    return out({ tracks: tracks.filter((t) => t.title.toLowerCase().includes(s) || t.artist.toLowerCase().includes(s)).slice(0, 15).map(fix), albums: albums.filter((a) => a.title.toLowerCase().includes(s) || a.artist.toLowerCase().includes(s)), artists: artists.filter((a) => a.name.toLowerCase().includes(s)), playlists: playlists.filter((p) => p.name.toLowerCase().includes(s)) });
  }
  id = m(/^\/api\/music\/lyrics\/(.+)$/);
  if (id) return out({ synced: true, lines: LYRICS.map((text, i) => ({ t: 4 + i * 5, text })) });
  if (route === '/api/music/fav') { const b = init.body as { id: string; on: boolean }; if (b.on) favs.add(b.id); else favs.delete(b.id); return out({ ok: true }); }
  return out({ ok: true });
}
