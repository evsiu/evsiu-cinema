// Profile avatars: DiceBear Fun Emoji faces (ready-made, CC BY 4.0). The catalog is consistent, defaults are
// stable, unknown ids (including the old movie-poster ids) are rejected / fall back, and the tile uploaded to Jellyfin is the squircle.
import { describe, expect, it } from 'vitest';
import {
  AVATAR_CATALOG, AVATAR_CATEGORIES, AVATAR_COUNT, avatarBackground, avatarEntry, avatarFaceSvg, defaultAvatarFor, isAvatarId,
  normalizeAvatarInput, randomAvatarId, resolveAvatarId, searchAvatars,
} from '../../shared/avatars';
import { renderAvatarPng } from '../../server/src/profiles';

describe('avatar catalog', () => {
  it('icons in theme rows, unique ids / labels, sane fields', () => {
    expect(AVATAR_COUNT).toBeGreaterThanOrEqual(60);
    expect(AVATAR_CATEGORIES.length).toBeGreaterThanOrEqual(1);
    expect(new Set(AVATAR_CATALOG.map((e) => e.id)).size).toBe(AVATAR_COUNT);
    for (const c of AVATAR_CATEGORIES) expect(AVATAR_CATALOG.filter((e) => e.category === c).length, c).toBeGreaterThanOrEqual(8);
    for (const e of AVATAR_CATALOG) {
      expect(e.id).toMatch(/^d-[a-z0-9]+$/);
      expect(e.bg).toHaveLength(2);
      for (const c of e.bg) expect(c).toMatch(/^#[0-9a-f]{6}$/);
      expect(e.keywords.length).toBeGreaterThan(0);
      expect(avatarFaceSvg(e)).toContain('<svg');
    }
  });

  it('search matches labels, keywords and themes (every word a prefix)', () => {
    expect(searchAvatars('biscuit').map((e) => e.id)).toContain('d-biscuit');
    expect(searchAvatars('fun biscuit').map((e) => e.id)).toEqual(['d-biscuit']);
    expect(searchAvatars('zzzz-nothing')).toEqual([]);
    expect(searchAvatars('  ')).toHaveLength(AVATAR_COUNT);
  });

  it('the CSS background', () => {
    expect(avatarBackground(avatarEntry('d-biscuit')!)).toMatch(/^radial-gradient\(circle farthest-corner at 50% 30%, #[0-9a-f]{6} 0%, #[0-9a-f]{6} 100%\)$/);
  });

  it('defaults: deterministic by name, always a catalog id; writes accept catalog ids only', () => {
    expect(defaultAvatarFor('Mia')).toBe(defaultAvatarFor('Mia'));
    for (const n of ['Mia', 'Edison', 'Kids', 'Guest', 'Theo', 'Juniper', 'Ana', '']) expect(isAvatarId(defaultAvatarFor(n)), n).toBe(true);
    expect(resolveAvatarId(undefined, 'Mia')).toBe(defaultAvatarFor('Mia'));
    expect(resolveAvatarId('d-biscuit', 'Mia')).toBe('d-biscuit');
    expect(resolveAvatarId('shrek', 'Mia')).toBe(defaultAvatarFor('Mia')); // an old movie-poster id
    for (let i = 0; i < 20; i++) expect(isAvatarId(randomAvatarId())).toBe(true);
    expect(normalizeAvatarInput('d-biscuit')).toBe('d-biscuit');
    expect(normalizeAvatarInput('shrek')).toBeUndefined();
    expect(normalizeAvatarInput('<script>')).toBeUndefined();
    expect(normalizeAvatarInput(42)).toBeUndefined();
  });
});

describe('the Jellyfin user image is the app’s tile', () => {
  it('512 × 512 PNG, corners cut, the face drawn', async () => {
    const { default: sharp } = await import('sharp');
    const png = await renderAvatarPng('d-biscuit');
    const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height, info.channels]).toEqual([512, 512, 4]);
    expect(data[(1 * 512 + 1) * 4 + 3]).toBe(0); // corner: transparent
    expect(data[(8 * 512 + 256) * 4 + 3]).toBe(255); // top edge centre: the tile
    expect((await renderAvatarPng('d-biscuit')).equals(png)).toBe(true);
    expect((await renderAvatarPng('d-pepper')).equals(png)).toBe(false);
    await expect(renderAvatarPng('nonsense')).rejects.toThrow(/unknown avatar/);
  });
});
