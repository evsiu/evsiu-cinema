import { describe, expect, it } from 'vitest';
import { tracksFrom } from '../../server/src/catalog/map';

// the subtitle list of Spider-Man: Brand New Day (2160p UHD BluRay remux, 9 Dec 2026): 50 tracks, English five times
const S = (Index: number, Language: string, Title: string, Codec: 'subrip' | 'PGSSUB', extra: Record<string, unknown> = {}) => ({
  Type: 'Subtitle', Index, Language, Title, Codec, IsTextSubtitleStream: Codec === 'subrip', DisplayTitle: `${Title} - ${Codec === 'subrip' ? 'SUBRIP' : 'PGSSUB'}`, ...extra,
});
const spider = [
  { Type: 'Audio', Index: 3, Language: 'eng', DisplayTitle: 'English - TrueHD - 7.1' },
  S(6, 'eng', 'English (United Kingdom)', 'subrip'),
  S(7, 'eng', 'English (United States)', 'subrip'),
  S(8, 'eng', 'English (United States)', 'PGSSUB'),
  S(9, 'eng', 'English SDH', 'subrip', { IsHearingImpaired: true }),
  S(10, 'eng', 'English SDH', 'PGSSUB', { IsHearingImpaired: true }),
  S(12, 'zho', 'Chinese (Cantonese)', 'subrip'),
  S(13, 'zho', 'Chinese (Cantonese)', 'PGSSUB'),
  S(14, 'zho', 'Chinese (Simplified)', 'subrip'),
  S(15, 'zho', 'Chinese (Simplified)', 'PGSSUB'),
  S(16, 'zho', 'Chinese (Traditional)', 'subrip'),
  S(17, 'zho', 'Chinese (Traditional)', 'PGSSUB'),
  S(24, 'fre', 'French', 'subrip'),
  S(25, 'fre', 'French', 'PGSSUB'),
  S(40, 'por', 'Portuguese (Brazil)', 'subrip'),
  S(41, 'por', 'Portuguese (Portugal)', 'subrip'),
];

describe('subtitles: one per language, kind and real variant', () => {
  const { subs } = tracksFrom({ Id: 'x' } as never, spider as never, (u) => u, 'ms');
  const shown = subs.filter((t) => !t.dup);
  it('offers each once, text before PGS', () => {
    expect(shown.map((t) => t.label)).toEqual(['English', 'English (SDH)', 'Chinese (Cantonese)', 'Chinese (Simplified)', 'Chinese (Traditional)', 'French', 'Portuguese (Brazil)', 'Portuguese (Portugal)']);
    expect(shown.every((t) => t.format === 'vtt')).toBe(true);
    expect(new Set(shown.map((t) => t.label)).size).toBe(shown.length);
  });
  it('keeps every track in the list (native players map by position) and names a dup like its kept twin', () => {
    expect(subs).toHaveLength(15);
    expect(subs.find((t) => t.index === 8)).toMatchObject({ dup: true, label: 'English' });
    expect(subs.find((t) => t.index === 10)).toMatchObject({ dup: true, label: 'English (SDH)' });
  });
  it('a lone PGS track is still offered', () => {
    const { subs: s2 } = tracksFrom({ Id: 'x' } as never, [S(3, 'kor', 'Korean', 'PGSSUB')] as never, (u) => u, 'ms');
    expect(s2).toMatchObject([{ index: 3, label: 'Korean', format: 'pgs' }]);
    expect(s2[0]!.dup).toBeUndefined();
  });
});
