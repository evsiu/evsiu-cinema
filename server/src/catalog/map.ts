// Jellyfin + Seerr DTOs → evsiu domain model (shared/types.ts).
import type { BaseItemDto, MediaSegmentDto, UserDto } from '@jellyfin/sdk/lib/generated-client/models/index.js';
import { availabilityFromSeerr } from '../../../shared/availability';
import { canonicalGenreNames, genresFromTmdb } from '../../../shared/genres';
import { ticksToSec } from '../../../shared/resume';
import { soundName } from '../../../shared/quality/audio';
import { variantLabel } from '../../../shared/langvariant';
import { trackVariant } from '../../../shared/langdetect';
import { langRank } from '../../../shared/trailer-lang';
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
/** a video as TMDB lists it (Seerr's relatedVideos carry only key / name / type / site / size; TMDB's own /videos adds the rest) */
export interface TrailerVideo { key?: string; name?: string; type?: string; site?: string; size?: number; official?: boolean; iso_639_1?: string | null; published_at?: string }

/** a name that says the video is not the film's main trailer, whatever TMDB typed it (TV spots, dubs, reactions … are often typed "Trailer") */
const NOT_MAIN = /\b(teaser|tv[\s-]*spot|spot|clip|featurette|sneak|first look|reaction|recap|review|explained|breakdown|behind|interview|promo|announce|reveal|vignette|preview|fan[\s-]*made|concept|parody|dub(bed)?|doblad[oa]|subtitulad[oa]|legendad[oa]|sub(titled)?|espa[ñn]ol|latino|castellano|hindi|tamil|telugu|french|fran[cç]ais|german|deutsch|italian|italiano|japanese|korean|portugu[eê]s|russian|chinese|mandarin|cantonese|asl|audio described|imax|dolby|screenx|4dx)\b/i;
/** what is left of a trailer's name once the quality / "official" words are gone: two uploads of one trailer share it */
export const trailerCore = (name?: string): string => (name ?? '').toLowerCase()
  .replace(/\b(official|main|hd|uhd|hdr|4k|8k|2160p|1440p|1080p|60fps|remastered|full)\b/g, ' ')
  .replace(/\(.*?\)|\[.*?\]/g, ' ')
  .replace(/[^a-z0-9]+/g, ' ').trim();
/** the film's own name in a trailer title ("Spider-Man: Brand New Day | Official Trailer") says nothing about which trailer it is */
const ownName = (name: string | undefined, title?: string) => {
  let n = name ?? '';
  if (title) {
    const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    for (const part of [title, ...title.split(/\s*[:|–—]\s*/)]) {
      const t = part.trim();
      if (t.length >= 4) n = n.replace(new RegExp(esc(t), 'gi'), ' ');
    }
  }
  return n;
};
/** 0 = the plain main trailer ("Official Trailer", "Trailer", "Main Trailer"); 1 = numbered or "final" (a later cut); 2 = anything else */
const mainness = (core: string) => (/^(trailer|us trailer|international trailer)$/.test(core) ? (core === 'trailer' ? 0 : 1) : /^(final trailer|trailer\s*(#?\s*\d+|ii|iii)|(new|second|third|2nd|3rd) trailer)$/.test(core) ? 1 : 2);

/**
 * The title's MAIN trailer (Edison, 14 Dec: "it should be showing the main trailer, best quality, for all titles"), the same pick
 * every time for the same list: a Trailer before a Teaser before anything else; not one TMDB marks unofficial; English (or untagged)
 * first; then the plain "Official Trailer" before a numbered / final / international cut and before anything whose name says it is a
 * spot, a dub, a reaction or a format version (IMAX); then an official upload, a 1080p+ one, the oldest (the original, not a
 * re-upload) and TMDB's order.
 * Quality never changes WHICH trailer: `peers` are only other uploads of that same trailer (same name once "official / 4K / HD" are
 * dropped), from which the preview takes the sharpest. `alts` are the next picks, used only when the main one can't be played.
 */
export function pickTrailer(videos: TrailerVideo[] | undefined, title?: string, lang?: { want?: string; original?: string }): { kind: 'youtube'; key: string; name?: string; alts?: string[]; peers?: string[] } | undefined {
  const yt = (videos ?? []).filter((v) => v.site === 'YouTube' && !!v.key && /^[A-Za-z0-9_-]{6,20}$/.test(v.key));
  // a Trailer, else a Teaser, else whatever TMDB has (Clip, Featurette, Behind the Scenes, Opening Credits, Bloopers, untyped)
  const TYPE: Record<string, number> = { Trailer: 0, Teaser: 1, Clip: 2, Featurette: 3, 'Behind the Scenes': 4, 'Opening Credits': 5, Bloopers: 6 };
  const core = (v: TrailerVideo) => trailerCore(ownName(v.name, title));
  const rank = (v: TrailerVideo): number[] => {
    const nm = ownName(v.name, title);
    const c = trailerCore(nm);
    const type = TYPE[v.type ?? ''] ?? 7;
    return [
      // with a wanted language (shared/trailer-lang.ts, Edison 14 Dec: previews follow the language rule), a trailer or teaser heard in
      // it comes first, then one in the original language, before any main-trailer rule: an anime's Japanese PV (often typed Teaser)
      // beats the English-market "Official Trailer [Subtitled]" (burned-in text) and the English dub
      // a known sub-720p upload never wins on language alone (One Piece's only Japanese PV is 480p, 14 Dec): no quality loss for language
      ...(lang ? [type <= 1 ? 0 : type, v.size && v.size < 720 ? 1 : 0, langRank(v, lang.want, lang.original)] : []),
      type,
      v.official === false ? 1 : 0, // TMDB's own flag (only its /videos list has it)
      !lang && v.iso_639_1 && v.iso_639_1 !== 'en' ? 1 : 0,
      NOT_MAIN.test(nm) ? 3 : mainness(c),
      v.official === true || /official/i.test(v.name ?? '') ? 0 : 1, // Seerr's list has no flag: the name says it
      (v.size ?? 0) >= 1080 ? 0 : 1,
      v.published_at ? Date.parse(v.published_at) || 0 : 0,
    ];
  };
  const seen = new Set<string>();
  const sorted = yt
    .map((v, i) => ({ v, r: [...rank(v), i] }))
    .sort((a, b) => { for (let k = 0; k < a.r.length; k++) if (a.r[k] !== b.r[k]) return a.r[k]! - b.r[k]!; return 0; })
    .map((x) => x.v)
    .filter((v) => (seen.has(v.key!) ? false : (seen.add(v.key!), true)));
  const best = sorted[0];
  if (!best) return undefined;
  const alts = sorted.slice(1, 4).map((v) => v.key!);
  // other uploads of the very same trailer ("Official Trailer" + "Official 4K Trailer"): the preview may take the sharpest of them,
  // never a different trailer (before 14 Dec it took any 4K Trailer, so the banner switched trailers once a 4K one had been looked up)
  const bc = core(best);
  const peers = bc ? sorted.slice(1).filter((v) => (v.type ?? '') === (best.type ?? '') && core(v) === bc && !(v.iso_639_1 && v.iso_639_1 !== (best.iso_639_1 ?? 'en'))).slice(0, 3).map((v) => v.key!) : [];
  return { kind: 'youtube', key: best.key!, name: best.name || undefined, ...(alts.length ? { alts } : {}), ...(peers.length ? { peers } : {}) };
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

/**
 * @param inLibrary the title's Jellyfin item from the library index. `null`: the index was read and the title is NOT on the
 * NAS — the index is the truth (it already drops Jellyfin ghosts and files missing on disk), so Seerr's own "available" record
 * (which lags removals) is not believed. `undefined`: nobody checked the index, Seerr's record is the best guess.
 */
export function fromSeerr(r: SeerrMovieResult | SeerrTvResult | SeerrCredit, inLibrary: string | null | undefined): TitleSummary {
  const kind: TitleKind = r.mediaType === 'tv' ? 'show' : 'movie';
  const name = ('title' in r && r.title) || ('name' in r && r.name) || 'Untitled';
  const date = ('releaseDate' in r && r.releaseDate) || ('firstAirDate' in r && r.firstAirDate) || undefined;
  const mi: SeerrMediaInfo | undefined = r.mediaInfo;
  const jfId = inLibrary === null ? undefined : (inLibrary ?? (mi?.jellyfinMediaId && (mi.status === 4 || mi.status === 5) ? mi.jellyfinMediaId : undefined));
  // the index says it is not on the NAS while Seerr still says available: Seerr is stale (a removal it hasn't synced yet)
  const seerrStale = inLibrary === null && (mi?.status === 4 || mi?.status === 5);
  const id = tmdbTitleId(r.mediaType === 'tv' ? 'tv' : 'movie', r.id);
  const availability = seerrStale ? ({ state: 'ondemand' } as const) : availabilityFromSeerr(mi, !!jfId, kind);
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
    ...(typeof r.voteCount === 'number' ? { votes: r.voteCount } : {}),
    overview: r.overview ?? '',
    poster: tmdbImg('w500', r.posterPath) ?? fallback(id, name, 'poster'),
    backdrop: tmdbImg('w1280', r.backdropPath) ?? fallback(id, name, 'backdrop'),
    availability,
    language: 'originalLanguage' in r ? r.originalLanguage : undefined,
    ...((): { originalTitle?: string } => {
      const o = ('originalTitle' in r && r.originalTitle) || ('originalName' in r && r.originalName) || undefined;
      return o && o !== name ? { originalTitle: o } : {};
    })(),
  };
}

// ---------- Jellyfin → TitleSummary ----------
/** Sound labels, best first. 'Atmos' reads "Dolby Atmos" on the page. */
const AUDIO_RANK = ['Atmos', 'DTS:X', 'DTS-HD MA', 'TrueHD'] as const;
type AudioLabel = (typeof AUDIO_RANK)[number];
/** The label for one audio track from its codec / profile / display title, or null for ordinary sound (AAC, AC-3, E-AC-3, DTS core). */
export function audioLabel(text: string): AudioLabel | null {
  if (/atmos/i.test(text)) return 'Atmos';
  if (/dts[:\s-]?x\b/i.test(text)) return 'DTS:X';
  if (/dts-?hd[\s-]*(ma|master)/i.test(text)) return 'DTS-HD MA';
  if (/truehd/i.test(text)) return 'TrueHD';
  return null;
}

function badgesFor(it: BaseItemDto): string[] {
  const b = new Set<string>();
  let best: AudioLabel | null = null;
  const streams = it.MediaStreams ?? it.MediaSources?.[0]?.MediaStreams ?? [];
  for (const s of streams) {
    if (s.Type === 'Video') {
      if ((s.Width ?? 0) >= 3800) b.add('4K');
      const range = String(s.VideoRangeType ?? '');
      if (/DOVI/i.test(range)) b.add('Dolby Vision');
      if (/HDR10Plus/i.test(range)) b.add('HDR10+');
      else if (/HDR10|HLG/i.test(range) && !/DOVI/i.test(range)) b.add('HDR10');
    }
    if (s.Type === 'Audio') {
      const a = audioLabel(`${s.Codec ?? ''} ${s.Profile ?? ''} ${s.DisplayTitle ?? ''}`);
      if (a && (!best || AUDIO_RANK.indexOf(a) < AUDIO_RANK.indexOf(best))) best = a;
    }
    if (s.Type === 'Subtitle') b.add('CC');
  }
  if ((it.Width ?? 0) >= 3800) b.add('4K');
  // one sound label, the best track the copy has (no busy row of every format)
  if (best) b.add(best);
  return [...b];
}

/** Radarr / Sonarr's read of a file (movieFile.mediaInfo, episodefile.mediaInfo) */
export interface ArrMediaInfo {
  audioCodec?: string;
  videoDynamicRangeType?: string;
  resolution?: string;
  subtitles?: string;
}

/**
 * The same labels as a Jellyfin read ([badgesFor]) from Radarr / Sonarr's file info: on-demand copies live on the streaming
 * mount, and Jellyfin never probes them (0 media streams), so their pages had no 4K / Dolby Vision / Atmos label. Radarr's
 * names: audioCodec "TrueHD Atmos" | "EAC3 Atmos" | "DTS-HD MA" | "DTS-X" ..., videoDynamicRangeType "DV HDR10" | "HDR10Plus" | "HLG" ...
 */
export function badgesFromArr(mi: ArrMediaInfo | undefined): string[] {
  if (!mi) return [];
  const b: string[] = [];
  const width = Number(/^(\d+)x/.exec(mi.resolution ?? '')?.[1] ?? 0);
  if (width >= 3800) b.push('4K');
  const range = mi.videoDynamicRangeType ?? '';
  if (/\bDV\b|DOVI|Dolby ?Vision/i.test(range)) b.push('Dolby Vision');
  if (/HDR10(Plus|\+)/i.test(range)) b.push('HDR10+');
  else if (/HDR10|HLG/i.test(range) && !/\bDV\b|DOVI|Dolby ?Vision/i.test(range)) b.push('HDR10');
  if ((mi.subtitles ?? '').trim()) b.push('CC');
  const a = audioLabel(mi.audioCodec ?? '');
  if (a) b.push(a);
  return b;
}

/** a show's labels from its episode files: the ones most files share (one odd episode neither adds nor removes a label) */
export function showBadgesFromArr(files: (ArrMediaInfo | undefined)[]): string[] {
  const read = files.filter((m): m is ArrMediaInfo => !!m);
  if (!read.length) return [];
  const count = new Map<string, number>();
  for (const m of read) for (const x of badgesFromArr(m)) count.set(x, (count.get(x) ?? 0) + 1);
  return [...count].filter(([, n]) => n * 2 >= read.length).map(([x]) => x);
}

/** true when a Jellyfin read says nothing about the picture or sound (no streams probed): only CC, or nothing */
export function noQualityBadges(b: string[] | undefined): boolean {
  return !(b ?? []).some((x) => x !== 'CC' && x !== 'SDH' && x !== 'AD');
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
  const base = list.map((t, i) => variantLabel(t.variant) ?? languageName(t.language) ?? (titles[i] ? String(titles[i]).split(' - ')[0]!.trim() : '') ?? fallback);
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
    const variant = s.Type === 'Audio' || s.Type === 'Subtitle' ? trackVariant(s.Language, [s.Title, s.DisplayTitle].filter(Boolean).join(' '), s.Type === 'Audio' ? 'audio' : 'sub') : undefined;
    if (s.Type === 'Audio' && (!keepAudio || keepAudio.has(s.Index ?? 0))) audio.push({ index: s.Index ?? 0, label: s.DisplayTitle ?? s.Language ?? 'Audio', language: s.Language ?? 'und', codec: s.Codec ?? undefined, isDefault: s.IsDefault ?? false, ...(variant ? { variant } : {}) });
    if (s.Type === 'Subtitle') {
      const codec = (s.Codec ?? '').toLowerCase();
      const format: Track['format'] = codec === 'pgssub' || codec === 'pgs' ? 'pgs' : codec === 'ass' || codec === 'ssa' ? 'ass' : s.IsTextSubtitleStream === false ? 'burn-in' : 'vtt';
      // Jellyfin only fills DeliveryUrl for the track the profile delivers External; others get the per-track URL
      // pattern so the player can switch tracks without a new PlaybackInfo
      const ext = format === 'pgs' ? 'pgssub' : format === 'ass' ? codec : 'vtt'; // StreamInfo.cs: Stream.{profile Format}
      const url = s.DeliveryUrl ? streamUrl(s.DeliveryUrl) : format !== 'burn-in' && it?.Id && msId ? streamUrl(`/Videos/${it.Id}/${msId}/Subtitles/${s.Index ?? 0}/0/Stream.${ext}`) : undefined;
      subs.push({ index: s.Index ?? 0, label: subtitleLabel(s.DisplayTitle, s.Language), language: s.Language ?? 'und', codec: s.Codec ?? undefined, isDefault: s.IsDefault ?? false, url, format, ...(variant ? { variant } : {}) });
    }
  }
  const streamsOf = (type: string) => streams.filter((x) => x.Type === type && (type !== 'Audio' || !keepAudio || keepAudio.has(x.Index ?? 0))).map((x) => x.DisplayTitle);
  const audioStreams = streams.filter((x) => x.Type === 'Audio' && (!keepAudio || keepAudio.has(x.Index ?? 0)));
  plainLabels(audio, streamsOf('Audio'), 'Audio', (i) => soundName({ codec: audioStreams[i]?.Codec ?? '', profile: audioStreams[i]?.Profile ?? undefined, channels: audioStreams[i]?.Channels ?? 2, title: [audioStreams[i]?.Title, audioStreams[i]?.DisplayTitle].filter(Boolean).join(' ') }));
  // one subtitle per language, kind and regional variant: a release often carries the same English track as SRT and PGS
  // (plus UK and US copies), which read as "English 1 / 2 / 3". The best of each group is offered, the rest are marked dup.
  // Real variants stay (Chinese Simplified / Traditional / Cantonese, Brazilian / European Portuguese).
  const subStreams = streams.filter((x) => x.Type === 'Subtitle');
  const keep = distinctSubtitles(subs, subStreams);
  subs.forEach((t) => {
    if (!keep.has(t.index)) t.dup = true;
  });
  subtitleLabels(subs.filter((t) => !t.dup), subStreams);
  // a dup reads as its kept twin (a client that doesn't know dup yet still shows a sensible name)
  const labelOf = new Map(subs.filter((t) => !t.dup).map((t) => [subtitleGroup(t, subStreams), t.label]));
  for (const t of subs) if (t.dup) t.label = labelOf.get(subtitleGroup(t, subStreams)) ?? t.label;
  return { audio, subs };
}

type SubStream = NonNullable<BaseItemDto['MediaStreams']>[number];
const streamOf = (t: Track, streams: SubStream[]) => streams.find((x) => (x.Index ?? 0) === t.index);
/** Forced / SDH / Commentary / plain, from Jellyfin's flags and the track's own title */
function subtitleKind(s: SubStream | undefined): string {
  if (!s) return '';
  if (s.IsForced) return 'Forced';
  if (s.IsHearingImpaired) return 'SDH';
  return QUALIFIER([s.Title, s.DisplayTitle].filter(Boolean).join(' '));
}
const subLang = (l?: string | null): string => {
  const c = (l ?? 'und').toLowerCase().trim();
  return languageName(c) ?? c;
};
const VARIANT_NOISE = /\b(forced|sdh|cc|hearing impaired|commentary|default|external|full|subtitles?|subs?|subrip|srt|pgs|pgssub|hdmv|ass|ssa|vtt|webvtt|text|international sort)\b/gi;
/** the regional / script variant a subtitle's title names ("Simplified", "Brazil", "Cantonese"); English variants (UK / US) read the same */
function subtitleVariant(t: Track, s: SubStream | undefined): string {
  const name = subLang(t.language);
  if (name === 'English') return '';
  const raw = `${s?.Title ?? ''}`.replace(new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), ' ').replace(VARIANT_NOISE, ' ');
  return raw.replace(/[()[\],\-–:|]/g, ' ').replace(/\s+/g, ' ').trim();
}
function subtitleGroup(t: Track, streams: SubStream[]): string {
  const s = streamOf(t, streams);
  return `${subLang(t.language)}|${subtitleKind(s)}|${t.variant ?? subtitleVariant(t, s).toLowerCase()}`;
}
/** text renders on every player without a re-encode; bitmaps (PGS) need a canvas or an embedded read; burn-in needs a transcode */
const SUB_RANK: Record<string, number> = { vtt: 0, ass: 1, pgs: 2, 'burn-in': 3 };
/** the subtitle tracks to offer: one per group, the lightest format first, then the file's default, then file order */
export function distinctSubtitles(subs: Track[], streams: SubStream[]): Set<number> {
  const best = new Map<string, Track>();
  const r = (x: Track) => SUB_RANK[x.format ?? 'vtt'] ?? 3;
  for (const t of subs) {
    const g = subtitleGroup(t, streams);
    const b = best.get(g);
    if (!b || r(t) < r(b) || (r(t) === r(b) && t.isDefault && !b.isDefault)) best.set(g, t);
  }
  return new Set([...best.values()].map((t) => t.index));
}
/** "English", then "English (SDH)" / "Chinese (Simplified)" only where two would read the same, a number only as a last resort */
function subtitleLabels(list: Track[], streams: SubStream[]): void {
  const base = list.map((t) => variantLabel(t.variant, 'sub') ?? languageName(t.language) ?? subtitleLabel(streamOf(t, streams)?.DisplayTitle, t.language).split(' - ')[0]!.trim() ?? 'Subtitles');
  const count = (xs: string[]) => xs.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map<string, number>());
  let labels = base.slice();
  const c1 = count(labels);
  labels = labels.map((l, i) => {
    if ((c1.get(l) ?? 0) < 2) return l;
    const s = streamOf(list[i]!, streams);
    const extra = [list[i]!.variant ? '' : subtitleVariant(list[i]!, s), subtitleKind(s)].filter(Boolean).join(', ');
    return extra ? `${l} (${extra})` : l;
  });
  const c2 = count(labels);
  const n = new Map<string, number>();
  labels = labels.map((l) => ((c2.get(l) ?? 0) > 1 ? `${l} ${n.set(l, (n.get(l) ?? 0) + 1).get(l)}` : l));
  list.forEach((t, i) => (t.label = labels[i]!));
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
