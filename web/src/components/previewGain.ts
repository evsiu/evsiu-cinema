/**
 * The Settings slider is linear, ears are not, so the preview level follows a taper. Round 33 made it square-law with 0.8 headroom
 * (default 60 % -> 0.29); on a TV that was then scaled by 0.4 again (-> 0.115, about -19 dB): "previews are too quiet". Now a 1.5 power
 * with no headroom loss: 60 % -> 0.46, 100 % -> 1.0, 20 % -> 0.09 (-21 dB), 10 % -> 0.03 (-30 dB), 0 exactly silent.
 */
export const previewGain = (volume: number): number => Math.pow(Math.max(0, Math.min(100, volume)) / 100, 1.5);

/** The main player's slider: gentler than the preview taper (full level stays full), but still perceptual — 50 % is about -9 dB, 20 % about -21 dB. */
export const playerGain = (volume: number): number => Math.pow(Math.max(0, Math.min(100, volume)) / 100, 1.5);

/** TV preview level scale. It was 0.6 (default 60 % setting -> 0.28), which was still too quiet on a Fire TV; now 1.0: the default 60 % setting
 *  gives 0.46 (about +4 dB), 100 % gives 1.0 (never above it), 0 stays silent, and the Settings slider is still honoured step by step. */
export const TV_VOLUME_SCALE = 1.0;
/** the level a preview plays at for a Settings volume (0-100): the taper x the device scale, always within 0..1 */
export const previewLevel = (volume: number, tv: boolean): number => Math.min(1, previewGain(volume) * (tv ? TV_VOLUME_SCALE : 1));

/** The settings change a click on the speaker button makes. Turning sound ON while the level is 0 (the slider was dragged to 0, or playback is muted) would stay silent, so it comes back at the default 60 % (custom). */
export const soundTogglePatch = (sound: boolean, volume: number): { previewSound: boolean; previewVolume?: number; previewVolumeMode?: 'custom' } => {
  const on = !sound;
  return on && volume <= 0 ? { previewSound: true, previewVolume: 60, previewVolumeMode: 'custom' } : { previewSound: on };
};
