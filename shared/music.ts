// Music (evsiu Media): the shapes the BFF sends and the web reads. Backed by the Jellyfin music library.
export const MUSIC_API = {
  home: '/api/music/home',
  albums: '/api/music/albums',
  artists: '/api/music/artists',
  album: (id: string) => `/api/music/album/${encodeURIComponent(id)}`,
  artist: (id: string) => `/api/music/artist/${encodeURIComponent(id)}`,
  playlists: '/api/music/playlists',
  playlist: (id: string) => `/api/music/playlist/${encodeURIComponent(id)}`,
  songs: '/api/music/songs',
  search: '/api/music/search',
  mix: (id: string) => `/api/music/mix/${encodeURIComponent(id)}`,
  lyrics: (id: string) => `/api/music/lyrics/${encodeURIComponent(id)}`,
  fav: '/api/music/fav',
  played: '/api/music/played',
  genres: '/api/music/genres',
} as const;

export interface MusicTrack {
  id: string;
  title: string;
  artist: string;
  artistId?: string;
  album: string;
  albumId?: string;
  durationSec: number;
  trackNo?: number;
  disc?: number;
  year?: number;
  fav: boolean;
  plays: number;
  art: string;
  /** signed, header-less audio URL for <audio> */
  src: string;
  codec?: string;
  bitrateKbps?: number;
}
export interface MusicAlbum { id: string; title: string; artist: string; artistId?: string; year?: number; trackCount: number; durationSec: number; art: string; genres: string[]; fav: boolean }
export interface MusicArtist { id: string; name: string; art: string; albumCount?: number; fav: boolean }
export interface MusicPlaylist { id: string; name: string; trackCount: number; durationSec: number; art: string }
export interface MusicRow { id: string; title: string; kind: 'albums' | 'tracks' | 'artists' | 'playlists'; albums?: MusicAlbum[]; tracks?: MusicTrack[]; artists?: MusicArtist[]; playlists?: MusicPlaylist[] }
export interface MusicHome { rows: MusicRow[]; empty: boolean; counts: { albums: number; artists: number; songs: number } }
export interface MusicAlbumPage { album: MusicAlbum; tracks: MusicTrack[] }
export interface MusicArtistPage { artist: MusicArtist; overview?: string; top: MusicTrack[]; albums: MusicAlbum[]; similar: MusicArtist[] }
export interface MusicPlaylistPage { playlist: MusicPlaylist; tracks: MusicTrack[] }
export interface MusicSearch { tracks: MusicTrack[]; albums: MusicAlbum[]; artists: MusicArtist[]; playlists: MusicPlaylist[] }
export interface LyricLine { t?: number; text: string }
export interface MusicLyrics { synced: boolean; lines: LyricLine[] }
