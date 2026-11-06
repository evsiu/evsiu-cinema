import { describe, expect, it } from 'vitest';
import { playbackVolume, PLAYER_VOLUME_KEY, resolvePreviewVolume } from '../../shared/previewVolume';
import { playerGain, previewLevel } from '../../web/src/components/previewGain';
import { DEFAULT_SETTINGS } from '../../shared/types';

describe('playbackVolume: the one persisted value', () => {
  it('uses this device\'s saved player volume first', () => {
    expect(playbackVolume({ v: 35, muted: false }, { playerVolume: 80 })).toEqual({ v: 35, muted: false });
    expect(playbackVolume({ v: 35, muted: true }, { playerVolume: 80, playerMuted: false })).toEqual({ v: 35, muted: true });
  });
  it('falls back to the profile setting, then to 100 (the player default)', () => {
    expect(playbackVolume(null, { playerVolume: 80, playerMuted: true })).toEqual({ v: 80, muted: true });
    expect(playbackVolume(undefined, {})).toEqual({ v: 100, muted: false });
    expect(playbackVolume('junk', { playerVolume: Number.NaN })).toEqual({ v: 100, muted: false });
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
