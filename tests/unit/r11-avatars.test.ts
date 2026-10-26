// Round 20: profile avatars are TMDB title posters grouped by series (shared/avatar-catalog.json — ids only, nothing stored).
// The catalog is consistent, defaults are stable, unknown ids are rejected, the poster-path resolver guards against a wrong id,
// and the tile uploaded to Jellyfin is the squircle (poster when there is one, else gradient + initials).
import { describe, expect, it } from 'vitest';
import {
  AVATAR_CATALOG, AVATAR_CATEGORIES, AVATAR_COUNT, avatarArtPath, avatarBackground, avatarEntry, avatarInitials, defaultAvatarFor, isAvatarId,
  normalizeAvatarInput, randomAvatarId, resolveAvatarId, searchAvatars,
} from '../../shared/avatars';
import { renderAvatarPng } from '../../server/src/profiles';
import { titleMatches } from '../../server/src/avatarart';

describe('avatar catalog', () => {
  it('hundreds of titles in series rows, unique ids / labels / TMDB ids, sane fields', () => {
    expect(AVATAR_COUNT).toBeGreaterThanOrEqual(300);
    expect(AVATAR_CATEGORIES.length).toBeGreaterThanOrEqual(15);
    expect(new Set(AVATAR_CATALOG.map((e) => e.id)).size).toBe(AVATAR_COUNT);
    expect(new Set(AVATAR_CATALOG.map((e) => e.label)).size).toBe(AVATAR_COUNT);
    expect(new Set(AVATAR_CATALOG.map((e) => `${e.kind}:${e.tmdb}`)).size).toBe(AVATAR_COUNT);
    for (const c of AVATAR_CATEGORIES) expect(AVATAR_CATALOG.filter((e) => e.category === c).length, c).toBeGreaterThanOrEqual(7);
    for (const e of AVATAR_CATALOG) {
      expect(e.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(['movie', 'tv']).toContain(e.kind);
      expect(Number.isInteger(e.tmdb) && e.tmdb > 0).toBe(true);
      expect(e.bg).toHaveLength(2);
      for (const c of e.bg) expect(c).toMatch(/^#[0-9a-f]{6}$/);
      expect(e.keywords.length).toBeGreaterThan(0);
      expect(e.label.trim()).toBe(e.label);
    }
  });

  it('the catalog is ids only — a few tens of KB, no pictures', async () => {
    const { readFileSync } = await import('node:fs');
    expect(readFileSync(new URL('../../shared/avatar-catalog.json', import.meta.url)).length).toBeLessThan(150 * 1024);
  });

  it('search matches labels, keywords and series (every word a prefix)', () => {
    expect(searchAvatars('mandalorian').map((e) => e.id)).toContain('the-mandalorian');
    expect(searchAvatars('ghibli totoro').map((e) => e.id)).toEqual(['my-neighbor-totoro']);
    expect(searchAvatars('zzzz-nothing')).toEqual([]);
    expect(searchAvatars('  ')).toHaveLength(AVATAR_COUNT);
  });

  it('art path, initials and the CSS background', () => {
    expect(avatarArtPath(avatarEntry('the-mandalorian')!)).toBe('/api/avatar-art/tv/82856');
    expect(avatarInitials('The Lion King')).toBe('LK');
    expect(avatarInitials('Up')).toBe('U');
    expect(avatarBackground(avatarEntry('shrek')!)).toMatch(/^radial-gradient\(circle farthest-corner at 50% 30%, #[0-9a-f]{6} 0%, #[0-9a-f]{6} 100%\)$/);
  });

  it('defaults: deterministic by name, always a catalog id; writes accept catalog ids only', () => {
    expect(defaultAvatarFor('Mia')).toBe(defaultAvatarFor('Mia'));
    for (const n of ['Mia', 'Edison', 'Kids', 'Guest', 'Theo', 'Juniper', 'Ana', '']) expect(isAvatarId(defaultAvatarFor(n)), n).toBe(true);
    expect(resolveAvatarId(undefined, 'Mia')).toBe(defaultAvatarFor('Mia'));
    expect(resolveAvatarId('shrek', 'Mia')).toBe('shrek');
    expect(resolveAvatarId('rocket', 'Mia')).toBe(defaultAvatarFor('Mia')); // an old emoji id
    for (let i = 0; i < 20; i++) expect(isAvatarId(randomAvatarId())).toBe(true);
    expect(normalizeAvatarInput('shrek')).toBe('shrek');
    expect(normalizeAvatarInput('rocket')).toBeUndefined();
    expect(normalizeAvatarInput('<script>')).toBeUndefined();
    expect(normalizeAvatarInput(42)).toBeUndefined();
  });
});

describe('poster guard', () => {
  it('a TMDB title must plausibly be the catalog label', () => {
    expect(titleMatches('Iron Man', 'Iron Man', 'Iron Man')).toBe(true);
    expect(titleMatches('Spirited Away', '千と千尋の神隠し', 'Spirited Away')).toBe(true);
    expect(titleMatches('Iron Man', 'Casablanca', 'Casablanca')).toBe(false);
    expect(titleMatches('Up', 'Up')).toBe(true);
  });
});

describe('the Jellyfin user image is the app’s tile', () => {
  it('512 × 512 PNG, corners cut: gradient + initials without a poster', async () => {
    const { default: sharp } = await import('sharp');
    const png = await renderAvatarPng('shrek');
    const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height, info.channels]).toEqual([512, 512, 4]);
    expect(data[(1 * 512 + 1) * 4 + 3]).toBe(0); // corner: transparent
    expect(data[(8 * 512 + 256) * 4 + 3]).toBe(255); // top edge centre: the tile
    expect((await renderAvatarPng('shrek')).equals(png)).toBe(true);
    await expect(renderAvatarPng('nonsense')).rejects.toThrow(/unknown avatar/);
  });

  it('with a poster: the picture fills the tile', async () => {
    const { default: sharp } = await import('sharp');
    const red = await sharp({ create: { width: 200, height: 300, channels: 3, background: '#ff0000' } }).png().toBuffer();
    const { data } = await sharp(await renderAvatarPng('shrek', async () => red)).raw().toBuffer({ resolveWithObject: true });
    const i = (256 * 512 + 256) * 4;
    expect([data[i], data[i + 1], data[i + 2]]).toEqual([255, 0, 0]);
  });
});
