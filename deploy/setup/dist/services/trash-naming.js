// TRaSH Guides naming schemes, Jellyfin variants, copied verbatim from
// TRaSH-Guides/Guides@14a4166673996301e588a4f70d03b9cfb760b50f docs/json/{radarr,sonarr}/naming/*-naming.json
// (radarr file/folder "jellyfin-tmdb", sonarr series "jellyfin-tvdb", episodes "default").
export const TRASH_NAMING = {
    radarr: {
        file: '{Movie CleanTitle} {(Release Year)} [tmdbid-{TmdbId}] - {{Edition Tags}} {[MediaInfo 3D]}{[Custom Formats]}{[Quality Full]}{[Mediainfo AudioCodec}{ Mediainfo AudioChannels]}{[MediaInfo VideoDynamicRangeType]}{[Mediainfo VideoCodec]}{-Release Group}',
        folder: '{Movie CleanTitle} ({Release Year}) [tmdbid-{TmdbId}]',
    },
    sonarr: {
        standard: '{Series CleanTitleWithoutYear} {(Series Year)} - S{season:00}E{episode:00} - {Episode CleanTitle:90} {[Custom Formats]}{[Quality Full]}{[Mediainfo AudioCodec}{ Mediainfo AudioChannels]}{[MediaInfo VideoDynamicRangeType]}{[Mediainfo VideoCodec]}{-Release Group}',
        daily: '{Series CleanTitleWithoutYear} {(Series Year)} - {Air-Date} - {Episode CleanTitle:90} {[Custom Formats]}{[Quality Full]}{[Mediainfo AudioCodec}{ Mediainfo AudioChannels]}{[MediaInfo VideoDynamicRangeType]}{[Mediainfo VideoCodec]}{-Release Group}',
        anime: '{Series CleanTitleWithoutYear} {(Series Year)} - S{season:00}E{episode:00} - {absolute:000} - {Episode CleanTitle:90} {[Custom Formats]}{[Quality Full]}{[Mediainfo AudioCodec}{ Mediainfo AudioChannels]}{MediaInfo AudioLanguages}{[MediaInfo VideoDynamicRangeType]}[{Mediainfo VideoCodec }{MediaInfo VideoBitDepth}bit]{-Release Group}',
        series: '{Series CleanTitleWithoutYear} {(Series Year)} [tvdbid-{TvdbId}]',
        season: 'Season {season:00}',
    },
};
