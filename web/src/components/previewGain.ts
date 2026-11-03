/**
 * The Settings slider is linear, ears are not, so the preview level follows a taper. Round 33 made it square-law with 0.8 headroom
 * (default 60 % -> 0.29); on a TV that was then scaled by 0.4 again (-> 0.115, about -19 dB): "previews are too quiet". Now a 1.5 power
 * with no headroom loss: 60 % -> 0.46, 100 % -> 1.0, 20 % -> 0.09 (-21 dB), 10 % -> 0.03 (-30 dB), 0 exactly silent.
 */
export const previewGain = (volume: number): number => Math.pow(Math.max(0, Math.min(100, volume)) / 100, 1.5);

/** The main player's slider: gentler than the preview taper (full level stays full), but still perceptual — 50 % is about -9 dB, 20 % about -21 dB. */
export const playerGain = (volume: number): number => Math.pow(Math.max(0, Math.min(100, volume)) / 100, 1.5);
