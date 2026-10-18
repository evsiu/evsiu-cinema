// Round 11: profile avatars are Microsoft Fluent Emoji 3D (shared/avatar-catalog.json + web/public/avatars/fluent/).
// The manifest is complete and consistent, every legacy id (28 art-glass motifs, round-9 library avatars) maps to the
// same Fluent avatar forever, and the tile the BFF uploads to Jellyfin is the tile the app draws.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  AVATAR_CATALOG, AVATAR_CATEGORIES, AVATAR_COUNT, FLUENT_EMOJI_COMMIT, LEGACY_MOTIFS, avatarBackground, avatarEntry, defaultAvatarFor, isAvatarId, legacyAvatarId,
  normalizeAvatarInput, randomAvatarId, resolveAvatarId, searchAvatars,
} from '../../shared/avatars';
import { renderAvatarPng } from '../../server/src/profiles';

const art = (f: string) => new URL(`../../web/public/avatars/fluent/${f}`, import.meta.url);

describe('avatar manifest', () => {
  it('≥ 200 avatars, unique ids / labels / files, every category ≥ 15, sane fields', () => {
    expect(AVATAR_COUNT).toBeGreaterThanOrEqual(200);
    expect(new Set(AVATAR_CATALOG.map((e) => e.id)).size).toBe(AVATAR_COUNT);
    expect(new Set(AVATAR_CATALOG.map((e) => e.label)).size).toBe(AVATAR_COUNT);
    expect(new Set(AVATAR_CATALOG.map((e) => e.file)).size).toBe(AVATAR_COUNT);
    for (const c of AVATAR_CATEGORIES) expect(AVATAR_CATALOG.filter((e) => e.category === c).length, c).toBeGreaterThanOrEqual(15);
    for (const e of AVATAR_CATALOG) {
      expect(AVATAR_CATEGORIES, e.id).toContain(e.category);
      expect(e.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(e.file).toBe(`${e.id}.webp`);
      expect(e.bg).toHaveLength(2);
      for (const c of e.bg) expect(c).toMatch(/^#[0-9a-f]{6}$/);
      expect(e.keywords.length).toBeGreaterThan(0);
      expect(e.label.trim()).toBe(e.label);
    }
  });

  it('every file exists and is a 256 px WebP with alpha', async () => {
    const { default: sharp } = await import('sharp');
    let bytes = 0;
    for (const e of AVATAR_CATALOG) {
      expect(existsSync(art(e.file)), e.file).toBe(true);
      const buf = readFileSync(art(e.file));
      bytes += buf.length;
      const m = await sharp(buf).metadata();
      expect([m.format, m.width, m.height, m.hasAlpha], e.file).toEqual(['webp', 256, 256, true]);
    }
    // the set stays small enough to ship with the app (offline)
    expect(bytes).toBeLessThan(2.5 * 1024 * 1024);
  });

  it('pinned to the upstream commit the fetch script uses, with the MIT license shipped', () => {
    expect(readFileSync(new URL('../../scripts/fetch-avatars.mjs', import.meta.url), 'utf8')).toContain(FLUENT_EMOJI_COMMIT);
    const lic = readFileSync(new URL('../../LICENSES/fluentui-emoji.txt', import.meta.url), 'utf8');
    expect(lic).toContain('MIT License');
    expect(lic).toContain('Copyright (c) Microsoft Corporation');
    expect(lic).toContain('Avatar artwork: Microsoft Fluent Emoji');
  });

  it('search matches labels, keywords and categories (every word a prefix)', () => {
    expect(searchAvatars('cat').map((e) => e.id)).toContain('cat-face');
    expect(searchAvatars('PIZ').map((e) => e.id)).toEqual(['pizza']);
    expect(searchAvatars('moon face').map((e) => e.id)).toEqual(expect.arrayContaining(['full-moon-face', 'new-moon-face']));
    expect(searchAvatars('zzzz-nothing')).toEqual([]);
    expect(searchAvatars('  ')).toHaveLength(AVATAR_COUNT);
  });

  it('the CSS background is a radial gradient of the two colours', () => {
    expect(avatarBackground(avatarEntry('fox')!)).toMatch(/^radial-gradient\(circle farthest-corner at 50% 30%, #[0-9a-f]{6} 0%, #[0-9a-f]{6} 100%\)$/);
  });
});

describe('legacy avatar ids → Fluent (stable)', () => {
  it('the 28 art-glass motifs (with or without a theme suffix)', () => {
    expect(Object.keys(LEGACY_MOTIFS)).toHaveLength(28);
    expect(LEGACY_MOTIFS).toEqual({
      crane: 'swan', owl: 'owl', fox: 'fox', koi: 'tropical-fish', saguaro: 'cactus', mesa: 'snow-capped-mountain', sunrise: 'sun',
      wave: 'water-wave', tree: 'deciduous-tree', prairie: 'sunflower', rings: 'ringed-planet', hummingbird: 'parrot', quail: 'baby-chick',
      butterfly: 'butterfly', jackrabbit: 'rabbit-face', moon: 'crescent-moon', lily: 'lotus', ginkgo: 'maple-leaf', pines: 'evergreen-tree',
      'prairie-window': 'artist-palette', turtle: 'turtle', hawk: 'eagle', agave: 'potted-plant', lantern: 'candle', dragonfly: 'lady-beetle',
      rain: 'cloud', cat: 'cat-face', elk: 'bison',
    });
    for (const [legacy, id] of Object.entries(LEGACY_MOTIFS)) {
      expect(isAvatarId(id), id).toBe(true);
      expect(legacyAvatarId(`${legacy}-night`)).toBe(id);
      expect(legacyAvatarId(`${legacy}-day`)).toBe(id);
      expect(resolveAvatarId(legacy, 'Anyone')).toBe(id);
    }
  });

  it('the round-9 library avatars: the 36 the picker offered, and any other seed of those styles', () => {
    const table: Record<string, string> = {
      'dicebear-notionists:taliesin': 'technologist', 'dicebear-notionists:prairie': 'cook',
      'dicebear-lorelei:ennis': 'woman-elf', 'dicebear-lorelei:coonley': 'princess',
      'dicebear-glass:imperial': 'gem-stone', 'dicebear-shapes:gordon': 'dizzy',
      'boring-bauhaus:jacobs': 'artist-palette', 'boring-marble:annunciation': 'snowflake',
    };
    for (const [legacy, id] of Object.entries(table)) expect(legacyAvatarId(legacy), legacy).toBe(id);
    const styles = ['dicebear-notionists', 'dicebear-lorelei', 'dicebear-glass', 'dicebear-shapes', 'boring-bauhaus', 'boring-marble'];
    for (const st of styles)
      for (const seed of ['taliesin', 'robie', 'coonley', 'unity', 'imperial', 'mia', 'x1', 'some-name']) {
        const id = legacyAvatarId(`${st}:${seed}`);
        expect(isAvatarId(id), `${st}:${seed}`).toBe(true);
        expect(legacyAvatarId(`${st}:${seed}`)).toBe(id); // deterministic
      }
    expect(legacyAvatarId('dicebear-lorelei:mia')).toBe(legacyAvatarId('dicebear-lorelei:mia'));
    expect(legacyAvatarId('unknown-style:x')).toBeUndefined();
    expect(legacyAvatarId('not an id')).toBeUndefined();
  });

  it('defaults: deterministic by name, always a catalog id; writes accept catalog and legacy ids only', () => {
    expect(defaultAvatarFor('Mia')).toBe(defaultAvatarFor('Mia'));
    for (const n of ['Mia', 'Edison', 'Kids', 'Guest', 'Theo', 'Juniper', 'Ana', '']) expect(isAvatarId(defaultAvatarFor(n)), n).toBe(true);
    expect(resolveAvatarId(undefined, 'Mia')).toBe(defaultAvatarFor('Mia'));
    expect(resolveAvatarId('rocket', 'Mia')).toBe('rocket');
    expect(resolveAvatarId('nonsense', 'Mia')).toBe(defaultAvatarFor('Mia'));
    for (let i = 0; i < 20; i++) expect(isAvatarId(randomAvatarId())).toBe(true);
    expect(normalizeAvatarInput('rocket')).toBe('rocket');
    expect(normalizeAvatarInput('koi-night')).toBe('tropical-fish');
    expect(normalizeAvatarInput('dicebear-lorelei:ennis')).toBe('woman-elf');
    expect(normalizeAvatarInput('nonsense')).toBeUndefined();
    expect(normalizeAvatarInput('<script>')).toBeUndefined();
    expect(normalizeAvatarInput(42)).toBeUndefined();
  });
});

describe('the Jellyfin user image is the app’s tile', () => {
  it('512 × 512 PNG: rounded-square corners cut away, the gradient behind the emoji, the emoji in the middle', async () => {
    const { default: sharp } = await import('sharp');
    const png = await renderAvatarPng('rocket');
    const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height, info.channels]).toEqual([512, 512, 4]);
    const px = (x: number, y: number) => [...data.subarray((y * 512 + x) * 4, (y * 512 + x) * 4 + 4)];
    expect(px(1, 1)[3]).toBe(0); // corner: transparent
    expect(px(256, 8)[3]).toBe(255); // top edge centre: the gradient
    // near the top edge (outside the emoji's 70 % box) the colour is the gradient's, between its two stops
    const e = avatarEntry('rocket')!;
    const [c0, c1] = e.bg.map((c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)));
    const top = px(256, 30);
    for (let k = 0; k < 3; k++) {
      expect(top[k]).toBeGreaterThanOrEqual(Math.min(c0[k], c1[k]) - 2);
      expect(top[k]).toBeLessThanOrEqual(Math.max(c0[k], c1[k]) + 2);
    }
    // deterministic (the contract test compares it with what reached Jellyfin)
    expect((await renderAvatarPng('rocket')).equals(png)).toBe(true);
    await expect(renderAvatarPng('nonsense')).rejects.toThrow(/unknown avatar/);
  });
});
