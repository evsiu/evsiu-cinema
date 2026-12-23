import { describe, expect, it } from 'vitest';
import { playbackVolume, PLAYER_VOLUME_KEY, resolvePreviewVolume, splitPreviewVolume, withOwnPreviewVolume } from '../../shared/previewVolume';
import { playerGain, previewLevel } from '../../web/src/components/previewGain';
import { DEFAULT_SETTINGS } from '../../shared/types';

describe('playbackVolume: the one persisted value', () => {
  it('uses this device\'s saved player volume first', () => {
    expect(playbackVolume({ v: 35, muted: false })).toEqual({ v: 35, muted: false });
    expect(playbackVolume({ v: 35, muted: true })).toEqual({ v: 35, muted: true });
  });
  it('falls back to 100 (the player default); the level is per device', () => {
    expect(playbackVolume(null)).toEqual({ v: 100, muted: false });
    expect(playbackVolume(undefined)).toEqual({ v: 100, muted: false });
    expect(playbackVolume('junk')).toEqual({ v: 100, muted: false });
  });
  it('a phone, tablet or TV has no in-app level: always 100', () => {
    expect(playbackVolume({ v: 35, muted: true }, false)).toEqual({ v: 100, muted: false });
  });
  it('clamps', () => {
    expect(playbackVolume({ v: 250, muted: false }).v).toBe(100);
    expect(playbackVolume({ v: -4, muted: false }).v).toBe(0);
  });
  it('shares the player\'s key', () => expect(PLAYER_VOLUME_KEY).toBe('player.volume'));
});

describe('resolvePreviewVolume', () => {
  it('match (the default) is exactly the playback volume, silent while playback is muted', () => {
    expect(DEFAULT_SETTINGS.previewVolumeMode).toBe('match');
    expect(resolvePreviewVolume('match', 20, { v: 70, muted: false })).toBe(70);
    expect(resolvePreviewVolume(undefined, 20, { v: 70, muted: false })).toBe(70);
    expect(resolvePreviewVolume('match', 20, { v: 70, muted: true })).toBe(0);
  });
  it('custom is the chosen level but never above the playback volume', () => {
    expect(resolvePreviewVolume('custom', 40, { v: 70, muted: false })).toBe(40);
    expect(resolvePreviewVolume('custom', 100, { v: 50, muted: false })).toBe(50);
    expect(resolvePreviewVolume('custom', 40, { v: 70, muted: true })).toBe(40);
    expect(resolvePreviewVolume('custom', undefined, { v: 100, muted: false })).toBe(60);
  });
  it('the preview level never exceeds the level the player plays at, on web and TV', () => {
    for (const mode of ['match', 'custom'] as const)
      for (const custom of [0, 20, 60, 100])
        for (const v of [0, 10, 50, 100])
          for (const tv of [false, true]) {
            const pv = resolvePreviewVolume(mode, custom, { v, muted: false });
            expect(previewLevel(pv, tv)).toBeLessThanOrEqual(playerGain(v) + 1e-9);
          }
  });
  it('match plays at the same level as the player', () => expect(previewLevel(resolvePreviewVolume('match', 60, { v: 55, muted: false }), true)).toBeCloseTo(playerGain(55), 9));
});

describe('the preview level belongs to the device', () => {
  const profile = { ...DEFAULT_SETTINGS, previewVolumeMode: 'custom' as const, previewVolume: 26 };
  const level = (s: typeof profile | typeof DEFAULT_SETTINGS, slider: boolean) =>
    previewLevel(resolvePreviewVolume(s.previewVolumeMode, s.previewVolume, playbackVolume(null, slider)), !slider);
  it('a level dragged down on a computer never makes a TV or phone quiet', () => {
    expect(level(profile, false)).toBeLessThan(0.14); // what the Zidoo played before
    expect(level(withOwnPreviewVolume(profile, null, false), false)).toBe(1);
  });
  it('Custom picked on a TV starts at the normal step, not at the computer\'s level', () => expect(withOwnPreviewVolume(profile, null, false).previewVolume).toBe(60));
  it('the computer keeps the level it had', () => expect(withOwnPreviewVolume(profile, null, true)).toEqual(profile));
  it('a level chosen on the TV itself holds there', () => {
    const tv = withOwnPreviewVolume(profile, { mode: 'custom', v: 60 }, false);
    expect(tv).toMatchObject({ previewVolumeMode: 'custom', previewVolume: 60 });
  });
  it('a change stays on the device; the profile keeps its own', () => {
    const shown = withOwnPreviewVolume(profile, null, false);
    const r = splitPreviewVolume({ ...shown, previewVolumeMode: 'custom', previewVolume: 40, previewSound: false }, shown, profile);
    expect(r.own).toEqual({ mode: 'custom', v: 40 });
    expect(r.shared).toEqual({ ...profile, previewSound: false });
  });
  it('any other change leaves the level alone', () => {
    const shown = withOwnPreviewVolume(profile, null, false);
    const r = splitPreviewVolume({ ...shown, theme: 'day' }, shown, profile);
    expect(r.own).toBeNull();
    expect(r.shared).toEqual({ ...profile, theme: 'day' });
  });
});
