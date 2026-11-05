// Jellyfin 10.11 fixtures typed against @jellyfin/sdk models (tsc checks them). All titles/people fictional.
import type {
  AuthenticationResult, BaseItemDto, BaseItemDtoQueryResult, MediaSegmentDtoQueryResult, PlaybackInfoResponse, UserDto,
} from '@jellyfin/sdk/lib/generated-client/models/index.js';

export const IDS = {
  edison: '11111111222233334444555555550001',
  kids: '11111111222233334444555555550003',
  meridian: 'aaaaaaaabbbbccccddddeeeeeeee0001',
  /** the same film imported by Seerr's 4K server (Radarr-4K) into its own library: a second item, same TMDB id */
  meridian4k: 'aaaaaaaabbbbccccddddeeeeeeee4001',
  lowtide: 'aaaaaaaabbbbccccddddeeeeeeee0101',
  lowtideS1: 'aaaaaaaabbbbccccddddeeeeeeee0110',
  ep1: 'aaaaaaaabbbbccccddddeeeeeeee0111',
  ep2: 'aaaaaaaabbbbccccddddeeeeeeee0112',
  ep3: 'aaaaaaaabbbbccccddddeeeeeeee0113',
  ashfall: 'aaaaaaaabbbbccccddddeeeeeeee0002',
  hana: 'ccccccccbbbbccccddddeeeeeeee0004',
};

export const users: UserDto[] = [
  { Id: IDS.edison, Name: 'Edison', HasPassword: true, HasConfiguredPassword: true, Policy: { IsAdministrator: true, AuthenticationProviderId: 'Default', PasswordResetProviderId: 'Default' } },
  { Id: IDS.kids, Name: 'Kids', HasPassword: false, HasConfiguredPassword: false, Policy: { IsAdministrator: false, MaxParentalRating: 10, AuthenticationProviderId: 'Default', PasswordResetProviderId: 'Default' } },
];

export const authResult: AuthenticationResult = { AccessToken: 'user-token-edison', ServerId: 'srv1', User: users[0] };

/** played-at times are relative to now: a fixed date drifts out of every "idle for N hours" window (the janitor keeps what was played in the last 12 h) */
const hoursAgo = (h: number): string => new Date(Date.now() - h * 3_600_000).toISOString();

export const meridian: BaseItemDto = {
  Id: IDS.meridian, Name: 'The Long Meridian', Type: 'Movie', ProductionYear: 2026, OfficialRating: 'PG-13', RunTimeTicks: 134 * 60 * 10_000_000,
  Overview: 'A retired surveyor and his estranged son walk the length of an abandoned orbital tether line.', Genres: ['Drama', 'Science Fiction'],
  CommunityRating: 8.6, ProviderIds: { Tmdb: '900001', Imdb: 'tt0000001' }, ImageTags: { Primary: 'p1' }, BackdropImageTags: ['b1'], DateCreated: '2026-10-10T10:00:00Z',
  UserData: { PlaybackPositionTicks: 1800 * 10_000_000, PlayedPercentage: 22.4, Played: false, IsFavorite: true, Key: 'k', ItemId: IDS.meridian, LastPlayedDate: hoursAgo(3) },
  MediaStreams: [
    { Type: 'Video', Index: 0, Codec: 'hevc', Width: 3840, Height: 2160, VideoRangeType: 'DOVIWithHDR10', DisplayTitle: '4K Dolby Vision HEVC' },
    { Type: 'Audio', Index: 1, Codec: 'truehd', Language: 'eng', Profile: 'Dolby TrueHD + Dolby Atmos', DisplayTitle: 'English - Dolby TrueHD Atmos 7.1', IsDefault: true },
    { Type: 'Audio', Index: 2, Codec: 'aac', Language: 'spa', DisplayTitle: 'Spanish - AAC Stereo' },
    { Type: 'Subtitle', Index: 3, Codec: 'subrip', Language: 'eng', DisplayTitle: 'English - SUBRIP', IsExternal: true },
  ],
  Chapters: [{ Name: 'Opening', StartPositionTicks: 0 }, { Name: 'The Tether', StartPositionTicks: 600 * 10_000_000 }],
  Trickplay: { ms1: { '320': { Width: 320, Height: 180, TileWidth: 10, TileHeight: 10, ThumbnailCount: 804, Interval: 10000, Bandwidth: 100000 } } },
  People: [
    { Id: IDS.hana, Name: 'Hana Morikawa', Role: 'Ren', Type: 'Actor', PrimaryImageTag: 'h1' },
    { Id: 'ccccccccbbbbccccddddeeeeeeee0001', Name: 'Mara Okonkwo-Reyes', Type: 'Director' },
  ],
  MediaSources: [{ Id: 'ms1', Container: 'mkv', Size: 52_000_000_000, Bitrate: 52_000_000, Path: '/mnt/media/movies/The Long Meridian (2026)/The Long Meridian.mkv' }],
};

export const meridian4k: BaseItemDto = {
  ...meridian,
  Id: IDS.meridian4k,
  UserData: { ...meridian.UserData!, ItemId: IDS.meridian4k },
  MediaStreams: [
    { Type: 'Video', Index: 0, Codec: 'hevc', Width: 3840, Height: 2160, VideoRangeType: 'DOVIWithHDR10', BitDepth: 10, DisplayTitle: '4K Dolby Vision HEVC (remux)' },
    { Type: 'Audio', Index: 1, Codec: 'truehd', Channels: 8, Language: 'eng', Profile: 'Dolby TrueHD + Dolby Atmos', DisplayTitle: 'English - Dolby TrueHD Atmos 7.1', IsDefault: true },
    { Type: 'Subtitle', Index: 2, Codec: 'PGSSUB', Language: 'eng', DisplayTitle: 'English - PGS', IsTextSubtitleStream: false },
  ],
  MediaSources: [{ Id: 'ms4k', Container: 'mkv', Size: 66_000_000_000, Bitrate: 65_000_000, Path: '/mnt/media/movies-4k/The Long Meridian (2026)/The Long Meridian - Remux-2160p.mkv' }],
};

export const lowtide: BaseItemDto = {
  Id: IDS.lowtide, Name: 'Low Tide', Type: 'Series', ProductionYear: 2024, OfficialRating: 'TV-MA', Genres: ['Crime', 'Drama'], ProviderIds: { Tmdb: '900101' },
  ImageTags: { Primary: 'p2' }, BackdropImageTags: ['b2'], Overview: 'The sea keeps giving back things people buried.', UserData: { IsFavorite: false, Played: false, Key: 'k2', ItemId: IDS.lowtide },
};

const ep = (id: string, n: number, extra: Partial<BaseItemDto> = {}): BaseItemDto => ({
  Id: id, Name: ['Undertow', 'Sea Wall', 'Low Water'][n - 1], Type: 'Episode', SeriesId: IDS.lowtide, SeriesName: 'Low Tide', SeasonId: IDS.lowtideS1, ParentIndexNumber: 1, IndexNumber: n,
  RunTimeTicks: 52 * 60 * 10_000_000, ImageTags: { Primary: `e${n}` }, Overview: `Episode ${n}.`, UserData: { Played: n < 3, Key: `ek${n}`, ItemId: id }, ...extra,
});
export const episodes = [ep(IDS.ep1, 1), ep(IDS.ep2, 2), ep(IDS.ep3, 3, { UserData: { PlaybackPositionTicks: 600 * 10_000_000, PlayedPercentage: 19, Played: false, Key: 'ek3', ItemId: IDS.ep3, LastPlayedDate: hoursAgo(2) } })];

export const resume: BaseItemDtoQueryResult = { Items: [meridian, episodes[2]], TotalRecordCount: 2, StartIndex: 0 };
export const nextUp: BaseItemDtoQueryResult = { Items: [episodes[2]], TotalRecordCount: 1, StartIndex: 0 };
export const latest: BaseItemDto[] = [meridian, lowtide];
export const favorites: BaseItemDtoQueryResult = { Items: [meridian], TotalRecordCount: 1, StartIndex: 0 };
export const seasons: BaseItemDtoQueryResult = { Items: [{ Id: IDS.lowtideS1, Name: 'Season 1', Type: 'Season', IndexNumber: 1, SeriesId: IDS.lowtide }], TotalRecordCount: 1, StartIndex: 0 };

export const ashfallItem: BaseItemDto = {
  Id: IDS.ashfall, Name: 'Ashfall', Type: 'Movie', ProductionYear: 2024, OfficialRating: 'R', RunTimeTicks: 118 * 60 * 10_000_000, ProviderIds: { Tmdb: '900002' },
  ImageTags: { Primary: 'p3' }, Genres: ['Thriller'], UserData: { Played: false, IsFavorite: false, Key: 'k3', ItemId: IDS.ashfall },
  MediaStreams: [{ Type: 'Video', Index: 0, Codec: 'h264', Width: 1920, Height: 1080, VideoRangeType: 'SDR' }, { Type: 'Audio', Index: 1, Codec: 'eac3', Language: 'eng', IsDefault: true }],
};

export const playbackInfoDirect: PlaybackInfoResponse = {
  PlaySessionId: 'ps-1',
  MediaSources: [{ Id: 'ms1', Container: 'mp4', SupportsDirectPlay: true, SupportsDirectStream: true, SupportsTranscoding: true, RunTimeTicks: meridian.RunTimeTicks, MediaStreams: meridian.MediaStreams?.map((s) => (s.Type === 'Subtitle' ? { ...s, DeliveryUrl: `/Videos/${IDS.meridian}/ms1/Subtitles/3/0/Stream.vtt?ApiKey=SECRET` } : s)) }],
};

export const playbackInfoDirect4k: PlaybackInfoResponse = {
  PlaySessionId: 'ps-4k',
  MediaSources: [{ ...meridian4k.MediaSources![0], SupportsDirectPlay: true, SupportsDirectStream: true, SupportsTranscoding: true, RunTimeTicks: meridian.RunTimeTicks, MediaStreams: meridian4k.MediaStreams }],
};

export const playbackInfoTranscode: PlaybackInfoResponse = {
  PlaySessionId: 'ps-2',
  MediaSources: [{ Id: 'ms3', Container: 'mkv', SupportsDirectPlay: false, SupportsDirectStream: false, SupportsTranscoding: true, RunTimeTicks: ashfallItem.RunTimeTicks, TranscodingUrl: `/videos/${IDS.ashfall}/master.m3u8?DeviceId=evsiu-cinema-bff&MediaSourceId=ms3&PlaySessionId=ps-2&ApiKey=SECRET&VideoCodec=h264&AudioCodec=aac`, TranscodingSubProtocol: 'hls', MediaStreams: ashfallItem.MediaStreams }],
};

export const segments: MediaSegmentDtoQueryResult = {
  Items: [
    { Id: 's1', ItemId: IDS.meridian, Type: 'Intro', StartTicks: 30 * 10_000_000, EndTicks: 95 * 10_000_000 },
    { Id: 's2', ItemId: IDS.meridian, Type: 'Outro', StartTicks: 7800 * 10_000_000, EndTicks: 8040 * 10_000_000 },
  ],
  TotalRecordCount: 2,
  StartIndex: 0,
};

// ---------- round 5 ----------
/** a short film (60 s, like the test reel) that Maintainerr evicts and the app re-requests: a new item id each import */
export const HARBOR_TMDB = 900033;
export const harborId = (generation: number) => `aaaaaaaabbbbccccddddeeeeee${String(generation).padStart(2, '0')}0003`;
export function harborItem(generation: number, path = '/mnt/media/movies/Quiet Harbor (2025)/Quiet Harbor.mkv', size = 60 * 1_000_000): BaseItemDto {
  const id = harborId(generation);
  return {
    Id: id, Name: 'Quiet Harbor', Type: 'Movie', ProductionYear: 2025, OfficialRating: 'PG', RunTimeTicks: 60 * 10_000_000, ProviderIds: { Tmdb: String(HARBOR_TMDB) }, ImageTags: { Primary: 'ph' }, Genres: ['Drama'],
    Overview: 'A lighthouse keeper’s last winter.', UserData: { Played: false, IsFavorite: false, Key: `kh${generation}`, ItemId: id },
    MediaStreams: [{ Type: 'Video', Index: 0, Codec: 'vp9', Width: 480, Height: 270, VideoRangeType: 'SDR' }, { Type: 'Audio', Index: 1, Codec: 'opus', Language: 'eng', IsDefault: true, Channels: 2 }],
    MediaSources: [{ Id: `msh${generation}`, Container: 'webm', Size: size, Bitrate: 8_000_000, Path: path, RunTimeTicks: 60 * 10_000_000 }],
  };
}

export const CHANNEL_IDS = { desert3: 'cccc0000bbbbccccddddeeeeeeee0301', canyon12: 'cccc0000bbbbccccddddeeeeeeee1201', racing: 'cccc0000bbbbccccddddeeeeeeee1002' };
export const channels: BaseItemDto[] = [
  { Id: CHANNEL_IDS.desert3, Name: 'Desert 3', Type: 'TvChannel', ChannelNumber: '3.1', IsHD: true, ImageTags: { Primary: 'l3' }, UserData: { IsFavorite: false, Played: false, Key: 'c3', ItemId: CHANNEL_IDS.desert3 } },
  { Id: CHANNEL_IDS.canyon12, Name: 'Canyon 12', Type: 'TvChannel', ChannelNumber: '12.1', IsHD: true, ImageTags: {}, UserData: { IsFavorite: true, Played: false, Key: 'c12', ItemId: CHANNEL_IDS.canyon12 } },
  { Id: CHANNEL_IDS.racing, Name: 'Racing Live', Type: 'TvChannel', ChannelNumber: '1002', ImageTags: {}, UserData: { IsFavorite: false, Played: false, Key: 'c1002', ItemId: CHANNEL_IDS.racing } },
];

/** three channels' programmes around `now`: half-hour news, a sports event on Racing Live now, football later */
export function programs(now: number): BaseItemDto[] {
  const slot = 30 * 60_000;
  const t0 = Math.floor(now / slot) * slot - 2 * slot;
  const out: BaseItemDto[] = [];
  for (let i = 0; i < 52; i++) {
    const s = t0 + i * slot;
    out.push({ Id: `pd3${i}`, ChannelId: CHANNEL_IDS.desert3, Name: i % 2 ? 'Desert Evening News' : 'Quiz Canyon', Type: 'Program', StartDate: new Date(s).toISOString(), EndDate: new Date(s + slot).toISOString(), IsNews: i % 2 === 1, IsSeries: true, SeriesId: i % 2 ? 'sr-news' : 'sr-quiz', EpisodeTitle: i % 2 ? undefined : `Round ${i}`, ParentIndexNumber: 2, IndexNumber: i });
  }
  out.push({ Id: 'pr-race', ChannelId: CHANNEL_IDS.racing, Name: 'Night Race · Harbour Circuit', Type: 'Program', StartDate: new Date(t0 + slot).toISOString(), EndDate: new Date(t0 + 6 * slot).toISOString(), IsSports: true, IsLive: true, SeriesId: 'sr-race' });
  out.push({ Id: 'pc-foot', ChannelId: CHANNEL_IDS.canyon12, Name: 'Coastal Football League: Harbour City vs Lakeshore', Type: 'Program', StartDate: new Date(t0 + 6 * slot).toISOString(), EndDate: new Date(t0 + 12 * slot).toISOString(), IsSports: true, SeriesId: 'sr-foot' });
  return out;
}
