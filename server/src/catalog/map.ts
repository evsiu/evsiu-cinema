// Jellyfin + Seerr DTOs → evsiu domain model (shared/types.ts).
import type { BaseItemDto, MediaSegmentDto, UserDto } from '@jellyfin/sdk/lib/generated-client/models/index.js';
import { availabilityFromSeerr } from '../../../shared/availability';
import { canonicalGenreNames, genresFromTmdb } from '../../../shared/genres';
import { ticksToSec } from '../../../shared/resume';
import { soundName } from '../../../shared/quality/audio';
import type { Credit, Episode, ImageRef, MediaSegment, Profile, TitleKind, TitleSummary, Track } from '../../../shared/types';
import type { SeerrCredit, SeerrMediaInfo, SeerrMovieResult, SeerrTvResult } from '../upstream/seerr';
import { recSource } from '../live/recstills';
import { tmdbUnreleased } from '../../../shared/release-gate';

// ---------- ids ----------
export type ParsedId = { src: 'tmdb'; kind: 'movie' | 'tv'; tmdbId: number } | { src: 'jf'; itemId: string };

export const tmdbTitleId = (kind: 'movie' | 'tv', id: number) => `tmdb-${kind}-${id}`;
const jfTitleId = (itemId: string) => `jf-${itemId}`;
export const tmdbPersonId = (id: number) => `tmdb-p-${id}`;
const jfPersonId = (id: string) => `jf-p-${id}`;

export function parseTitleId(id: string): ParsedId | null {
  let m = id.match(/^tmdb-(movie|tv)-(\d+)$/);
  if (m) return { src: 'tmdb', kind: m[1] as 'movie' | 'tv', tmdbId: Number(m[2]) };
  m = id.match(/^jf-([0-9a-f-]{32,36})$/i);
  if (m) return { src: 'jf', itemId: m[1] };
  return null;
}

export function parsePersonId(id: string): { src: 'tmdb'; tmdbId: number } | { src: 'jf'; itemId: string } | null {
  let m = id.match(/^tmdb-p-(\d+)$/);
  if (m) return { src: 'tmdb', tmdbId: Number(m[1]) };
  m = id.match(/^jf-p-([0-9a-f-]{32,36})$/i);
  if (m) return { src: 'jf', itemId: m[1] };
  return null;
}

// ---------- images (always via the BFF proxy) ----------
/**
 * The trailer among TMDB's videos (as Seerr passes them on): YouTube only; a Trailer before a Teaser; then a name that
 * says "Official", then the largest size. Seerr drops TMDB's language / official / published_at fields and asks TMDB in
 * the user's language (falling back to English), so "official, English, newest" can only be approximated by name and
 * TMDB's own order (which lists newest first within a type).
 */
export function pickTrailer(videos: { key?: string; name?: string; type?: string; site?: string; size?: number }[] | undefined): { kind: 'youtube'; key: string; name?: string; alts?: string[] } | undefined {
  const yt = (videos ?? []).filter((v) => v.site === 'YouTube' && !!v.key && /^[A-Za-z0-9_-]{6,20}$/.test(v.key));
  // a Trailer, else a Teaser, else whatever TMDB has (Clip, Featurette, Behind the Scenes, Opening Credits, Bloopers, untyped)
  const TYPE: Record<string, number> = { Trailer: 0, Teaser: 1, Clip: 2, Featurette: 3, 'Behind the Scenes': 4, 'Opening Credits': 5, Bloopers: 6 };
  const rank = (v: (typeof yt)[number]) => (TYPE[v.type ?? ''] ?? 7) * 10 + (/official/i.test(v.name ?? '') ? 0 : 1) * 2 + ((v.size ?? 0) >= 1080 ? 0 : 1);
  const seen = new Set<string>();
  const sorted = yt
    .map((v, i) => ({ v, r: rank(v) * 100 + i }))
    .sort((a, b) => a.r - b.r)
    .map((x) => x.v)
    .filter((v) => (seen.has(v.key!) ? false : (seen.add(v.key!), true)));
  const best = sorted[0];
  if (!best) return undefined;
  const alts = sorted.slice(1, 4).map((v) => v.key!);
  return { kind: 'youtube', key: best.key!, name: best.name || undefined, ...(alts.length ? { alts } : {}) };
}

/** a TMDB image path ("/abc.jpg"); Seerr sometimes hands over a full URL (".../t/p/original//abc.jpg") — keep only the file */
export function tmdbPath(path?: string | null): string | undefined {
  if (!path) return undefined;
  const m = /([A-Za-z0-9_-]+\.(?:jpg|jpeg|png|svg|webp))$/i.exec(path.trim());
  return m ? `/${m[1]}` : undefined;
}

export const tmdbImg = (size: 'w342' | 'w500' | 'w780' | 'w1280' | 'original' | 'w185' | 'h632', path?: string | null): ImageRef | undefined => {
  const p = tmdbPath(path);
  return p ? { kind: 'url', url: `/api/img?src=${encodeURIComponent(`tmdb:${size}:${p}`)}` } : undefined;
};

export const jfImg = (itemId: string | undefined, type: 'Primary' | 'Backdrop' | 'Thumb' | 'Logo', tag?: string | null, maxWidth = 800): ImageRef | undefined =>
  itemId && tag ? { kind: 'url', url: `/api/img?src=${encodeURIComponent(`jf:${itemId}:${type}:${tag}:${maxWidth}`)}` } : undefined;

/** a live channel's logo: served by the image proxy at its true pixel size and losslessly (see images.ts JFL_RE) */
export const jfChannelLogo = (itemId: string | undefined, tag?: string | null): ImageRef | undefined =>
  itemId && tag ? { kind: 'url', url: `/api/img?src=${encodeURIComponent(`jfl:${itemId}:${tag}`)}&lv=4` } : undefined; // lv: bump when the logo encoding changes (the image proxy answers immutable for a year, so a new URL is the only way past a browser / CDN copy)

/** a frame cut from a completed recording (see recstills.ts) */
export const recStillImg = (itemId: string | undefined | null, durationSec: number | undefined): ImageRef | undefined => {
  const src = recSource(itemId, durationSec);
  return src ? { kind: 'url', url: `/api/img?src=${encodeURIComponent(src)}` } : undefined;
};

const fallback = (seed: string, label: string, variant: 'poster' | 'backdrop' | 'person' | 'still'): ImageRef => ({ kind: 'proc', seed, label, variant });

// ---------- Seerr → TitleSummary ----------
const year = (d?: string | null) => (d ? Number(d.slice(0, 4)) || 0 : 0);

export function fromSeerr(r: SeerrMovieResult | SeerrTvResult | SeerrCredit, inLibrary: string | undefined): TitleSummary {
  const kind: TitleKind = r.mediaType === 'tv' ? 'show' : 'movie';
  const name = ('title' in r && r.title) || ('name' in r && r.name) || 'Untitled';
  const date = ('releaseDate' in r && r.releaseDate) || ('firstAirDate' in r && r.firstAirDate) || undefined;
  const mi: SeerrMediaInfo | undefined = r.mediaInfo;
  const jfId = inLibrary ?? (mi?.jellyfinMediaId && (mi.status === 4 || mi.status === 5) ? mi.jellyfinMediaId : undefined);
  const id = tmdbTitleId(r.mediaType === 'tv' ? 'tv' : 'movie', r.id);
  const availability = availabilityFromSeerr(mi, !!jfId, kind);
  // not out yet (a future TMDB date) and not on the NAS: Play / Get are disabled in the UI (Radarr's own verdict refines it: catalog.releaseGate)
  const unreleased = tmdbUnreleased(date, availability.state === 'ready' || availability.state === 'partial', Date.now());
  return {
    id,
    kind,
    tmdbId: r.id,
    ...(unreleased ? { unreleased } : {}),
    jellyfinId: jfId ?? undefined,
    title: name,
    year: year(date),
    ...(date && date.slice(0, 10) > new Date().toISOString().slice(0, 10) ? { releaseDate: date.slice(0, 10) } : {}),
    ...(date ? { released: date.slice(0, 10) } : {}),
    genres: genresFromTmdb(r.genreIds ?? []),
    score: r.voteAverage,
    popularity: r.popularity,
    overview: r.overview ?? '',
    poster: tmdbImg('w500', r.posterPath) ?? fallback(id, name, 'poster'),
    backdrop: tmdbImg('w1280', r.backdropPath) ?? fallback(id, name, 'backdrop'),
    availability,
    language: 'originalLanguage' in r ? r.originalLanguage : undefined,
  };
}

// ---------- Jellyfin → TitleSummary ----------
function badgesFor(it: BaseItemDto): string[] {
  const b = new Set<string>();
  const streams = it.MediaStreams ?? it.MediaSources?.[0]?.MediaStreams ?? [];
  for (const s of streams) {
    if (s.Type === 'Video') {
      if ((s.Width ?? 0) >= 3800) b.add('4K');
      const range = String(s.VideoRangeType ?? '');
      if (/DOVI/i.test(range)) b.add('Dolby Vision');
      if (/HDR10Plus/i.test(range)) b.add('HDR10+');
      else if (/HDR10|HLG/i.test(range) && !/DOVI/i.test(range)) b.add('HDR10');
    }
    if (s.Type === 'Audio' && /atmos/i.test(`${s.Profile ?? ''} ${s.DisplayTitle ?? ''}`)) b.add('Atmos');
    if (s.Type === 'Subtitle') b.add('CC');
  }
  if ((it.Width ?? 0) >= 3800) b.add('4K');
  return [...b];
}

export function fromJellyfin(it: BaseItemDto): TitleSummary {
  const kind: TitleKind = it.Type === 'Series' ? 'show' : 'movie';
  const tmdb = Number(it.ProviderIds?.Tmdb ?? 0) || undefined;
  const id = tmdb ? tmdbTitleId(kind === 'show' ? 'tv' : 'movie', tmdb) : jfTitleId(it.Id!);
  const name = it.Name ?? 'Untitled';
  const played = it.UserData?.PlayedPercentage;
  return {
    id,
    kind,
    tmdbId: tmdb,
    jellyfinId: it.Id,
    title: name,
    year: it.ProductionYear ?? year(it.PremiereDate),
    genres: canonicalGenreNames(it.Genres ?? []),
    cert: it.OfficialRating ?? undefined,
    runtimeMin: it.RunTimeTicks ? Math.round(ticksToSec(it.RunTimeTicks) / 60) : undefined,
    score: it.CommunityRating ?? undefined,
    overview: it.Overview ?? '',
    poster: jfImg(it.Id, 'Primary', it.ImageTags?.Primary, 500) ?? fallback(id, name, 'poster'),
    backdrop: jfImg(it.Id, 'Backdrop', it.BackdropImageTags?.[0], 1920) ?? jfImg(it.Id, 'Thumb', it.ImageTags?.Thumb, 1280) ?? fallback(id, name, 'backdrop'),
    availability: { state: 'ready' },
    badges: badgesFor(it),
    user: {
      progress: played ? played / 100 : undefined,
      positionSec: ticksToSec(it.UserData?.PlaybackPositionTicks),
      played: it.UserData?.Played ?? false,
      inMyList: it.UserData?.IsFavorite ?? false,
      rating: it.UserData?.Likes === true ? 'up' : it.UserData?.Likes === false ? 'down' : undefined,
    },
    addedOn: it.DateCreated ?? undefined,
  };
}

export function episodeFrom(ep: BaseItemDto, showId: string): Episode {
  const name = ep.Name ?? `Episode ${ep.IndexNumber ?? ''}`;
  return {
    id: `jfep-${ep.Id}`,
    jellyfinId: ep.Id,
    showId,
    season: ep.ParentIndexNumber ?? 1,
    number: ep.IndexNumber ?? 0,
    title: name,
    overview: ep.Overview ?? '',
    runtimeMin: ep.RunTimeTicks ? Math.round(ticksToSec(ep.RunTimeTicks) / 60) : 0,
    still: jfImg(ep.Id, 'Primary', ep.ImageTags?.Primary, 640) ?? jfImg(ep.Id, 'Thumb', ep.ImageTags?.Thumb, 640) ?? fallback(ep.Id ?? name, name, 'still'),
    availability: { state: ep.LocationType === 'Virtual' ? 'ondemand' : 'ready' },
    user: { progress: ep.UserData?.PlayedPercentage ? ep.UserData.PlayedPercentage / 100 : undefined, positionSec: ticksToSec(ep.UserData?.PlaybackPositionTicks), played: ep.UserData?.Played ?? false },
    airDate: ep.PremiereDate ?? undefined,
  };
}

export function creditsFromJellyfin(it: BaseItemDto): { cast: Credit[]; crew: Credit[] } {
  const cast: Credit[] = [];
  const crew: Credit[] = [];
  for (const p of it.People ?? []) {
    const c: Credit = {
      // BaseItemPerson carries no provider ids in 10.11, so library people get Jellyfin person ids
      personId: jfPersonId(p.Id!),
      name: p.Name ?? '',
      role: p.Role || p.Type || '',
      department: p.Type === 'Actor' || p.Type === 'GuestStar' ? 'Acting' : p.Type === 'Director' ? 'Directing' : p.Type === 'Writer' ? 'Writing' : p.Type === 'Producer' ? 'Production' : 'Other',
      photo: jfImg(p.Id, 'Primary', p.PrimaryImageTag, 300) ?? fallback(p.Id ?? p.Name ?? 'p', p.Name ?? '', 'person'),
    };
    (c.department === 'Acting' ? cast : crew).push(c);
  }
  return { cast, crew };
}

export function segmentsFrom(s: MediaSegmentDto[]): MediaSegment[] {
  return s
    .filter((x) => x.Type && x.Type !== 'Unknown')
    .map((x) => ({ type: x.Type as MediaSegment['type'], startSec: ticksToSec(x.StartTicks), endSec: ticksToSec(x.EndTicks) }));
}

/** a subtitle track's name without the file format Jellyfin appends ("English - SubRip" → "English"); Forced / SDH / Default stay */
const SUB_FORMAT = /^(subrip|srt|ass|ssa|substation alpha|advanced substation alpha|pgs|pgssub|hdmv pgs|vobsub|dvdsub|dvd subtitle|webvtt|vtt|mov_text|text|subtitle|subtitles|microdvd|sami|ttml|dvb_subtitle|dvbsub|unknown)$/i;
function subtitleLabel(displayTitle: string | null | undefined, language?: string | null): string {
  const parts = (displayTitle ?? '').split(' - ').map((x) => x.trim()).filter((x) => x && !SUB_FORMAT.test(x));
  const label = parts.join(' - ');
  return label || (language && language !== 'und' ? language : 'Subtitles');
}

// bibliographic ISO 639-2 codes Jellyfin sends ("fre", "ger", "chi") → the codes Intl knows
const LANG_B2T: Record<string, string> = { fre: 'fra', ger: 'deu', chi: 'zho', dut: 'nld', gre: 'ell', cze: 'ces', rum: 'ron', slo: 'slk', per: 'fas', may: 'msa', ice: 'isl', mac: 'mkd', bur: 'mya', tib: 'bod', wel: 'cym', baq: 'eus', arm: 'hye', geo: 'kat', alb: 'sqi' };
let dn: Intl.DisplayNames | undefined;
/** "eng" → "English", "fre" → "French"; undefined when the code is unknown ("und", "zxx") */
export function languageName(code?: string | null): string | undefined {
  const c = (code ?? '').toLowerCase().trim();
  if (!c || c === 'und' || c === 'zxx' || c === 'mis' || c === 'mul') return undefined;
  try {
    dn ??= new Intl.DisplayNames(['en'], { type: 'language' });
    const n = dn.of(LANG_B2T[c] ?? c);
    return n && n.toLowerCase() !== c && !/^[a-z]{2,3}$/i.test(n) ? n : undefined;
  } catch { return undefined; }
}
const QUALIFIER = (title?: string | null): string => (/forced/i.test(title ?? '') ? 'Forced' : /sdh|hearing|\bcc\b/i.test(title ?? '') ? 'SDH' : /commentary/i.test(title ?? '') ? 'Commentary' : '');

/** Audio and subtitle choices read as the language name only ("English", "Español" → "Spanish"); a qualifier (Forced, SDH, Commentary) or a number only where two tracks would otherwise read the same */
function plainLabels(list: Track[], titles: (string | null | undefined)[], fallback: string, sound?: (i: number) => string): void {
  const base = list.map((t, i) => languageName(t.language) ?? (titles[i] ? String(titles[i]).split(' - ')[0]!.trim() : '') ?? fallback);
  const count = new Map<string, number>();
  for (const b of base) count.set(b, (count.get(b) ?? 0) + 1);
  const n = new Map<string, number>();
  list.forEach((t, i) => {
    let l = base[i] || fallback;
    if ((count.get(l) ?? 0) > 1) {
      const q = QUALIFIER(titles[i]);
      if (q) l = `${l} (${q})`;
    }
    t.label = l;
  });
  // still two the same: audio says how each sounds ("English · Dolby Atmos" / "English · Dolby Digital 5.1"), a number only as a last resort
  if (sound) {
    const same = new Map<string, number>();
    for (const t of list) same.set(t.label, (same.get(t.label) ?? 0) + 1);
    list.forEach((t, i) => {
      if ((same.get(t.label) ?? 0) > 1) t.label = `${t.label} · ${sound(i)}`;
    });
  }
  const again = new Map<string, number>();
  for (const t of list) again.set(t.label, (again.get(t.label) ?? 0) + 1);
  for (const t of list) if ((again.get(t.label) ?? 0) > 1) t.label = `${t.label} ${n.set(t.label, (n.get(t.label) ?? 0) + 1).get(t.label)}`;
}

/** `keepAudio`: the audio tracks to list (distinctAudioTracks: one per language); labels are made over the listed ones only */
export function tracksFrom(it: BaseItemDto | undefined, streams: NonNullable<BaseItemDto['MediaStreams']>, streamUrl: (deliveryUrl: string) => string, msId?: string, keepAudio?: Set<number>): { audio: Track[]; subs: Track[] } {
  const audio: Track[] = [];
  const subs: Track[] = [];
  for (const s of streams) {
    if (s.Type === 'Audio' && (!keepAudio || keepAudio.has(s.Index ?? 0))) audio.push({ index: s.Index ?? 0, label: s.DisplayTitle ?? s.Language ?? 'Audio', language: s.Language ?? 'und', codec: s.Codec ?? undefined, isDefault: s.IsDefault ?? false });
    if (s.Type === 'Subtitle') {
      const codec = (s.Codec ?? '').toLowerCase();
      const format: Track['format'] = codec === 'pgssub' || codec === 'pgs' ? 'pgs' : codec === 'ass' || codec === 'ssa' ? 'ass' : s.IsTextSubtitleStream === false ? 'burn-in' : 'vtt';
      // Jellyfin only fills DeliveryUrl for the track the profile delivers External; others get the per-track URL
      // pattern so the player can switch tracks without a new PlaybackInfo
      const ext = format === 'pgs' ? 'pgssub' : format === 'ass' ? codec : 'vtt'; // StreamInfo.cs: Stream.{profile Format}
      const url = s.DeliveryUrl ? streamUrl(s.DeliveryUrl) : format !== 'burn-in' && it?.Id && msId ? streamUrl(`/Videos/${it.Id}/${msId}/Subtitles/${s.Index ?? 0}/0/Stream.${ext}`) : undefined;
      subs.push({ index: s.Index ?? 0, label: subtitleLabel(s.DisplayTitle, s.Language), language: s.Language ?? 'und', codec: s.Codec ?? undefined, isDefault: s.IsDefault ?? false, url, format });
    }
  }
  const streamsOf = (type: string) => streams.filter((x) => x.Type === type && (type !== 'Audio' || !keepAudio || keepAudio.has(x.Index ?? 0))).map((x) => x.DisplayTitle);
  const audioStreams = streams.filter((x) => x.Type === 'Audio' && (!keepAudio || keepAudio.has(x.Index ?? 0)));
  plainLabels(audio, streamsOf('Audio'), 'Audio', (i) => soundName({ codec: audioStreams[i]?.Codec ?? '', profile: audioStreams[i]?.Profile ?? undefined, channels: audioStreams[i]?.Channels ?? 2, title: [audioStreams[i]?.Title, audioStreams[i]?.DisplayTitle].filter(Boolean).join(' ') }));
  plainLabels(subs, streamsOf('Subtitle'), 'Subtitles');
  return { audio, subs };
}

// ---------- users → profiles ----------
export function profileFrom(u: UserDto, kidsMaxCert: string): Profile {
  const limited = u.Policy?.MaxParentalRating !== undefined && u.Policy?.MaxParentalRating !== null;
  const isKids = limited || /kid|child/i.test(u.Name ?? '');
  return {
    id: u.Id!,
    name: u.Name ?? 'User',
    avatarSeed: u.Name ?? u.Id ?? 'u',
    isAdmin: !!u.Policy?.IsAdministrator,
    isKids,
    maxCert: isKids ? kidsMaxCert : undefined,
    hasPin: !!u.HasPassword,
  };
}

// ---------- quality ----------
import type { SourceInfo } from '../../../shared/quality/path';

export function sourceInfoFrom(streams: NonNullable<BaseItemDto['MediaStreams']>, container?: string | null, bitrate?: number | null): SourceInfo | undefined {
  const v = streams.find((x) => x.Type === 'Video');
  const a = streams.find((x) => x.Type === 'Audio' && x.IsDefault) ?? streams.find((x) => x.Type === 'Audio');
  if (!v) return undefined;
  const atmos = /atmos/i.test(`${a?.Profile ?? ''} ${a?.DisplayTitle ?? ''} ${a?.Title ?? ''}`);
  return {
    container: (container ?? 'mkv').split(',')[0].toLowerCase(),
    video: { codec: (v.Codec ?? 'h264').toLowerCase(), width: v.Width ?? 1920, height: v.Height ?? undefined, range: String(v.VideoRangeType ?? 'SDR'), bitDepth: v.BitDepth ?? undefined },
    audio: { codec: (a?.Codec ?? 'aac').toLowerCase(), channels: a?.Channels ?? 2, atmos, title: a?.DisplayTitle ?? undefined },
    bitrateMbps: bitrate ? Math.round(bitrate / 1e5) / 10 : undefined,
  };
}
