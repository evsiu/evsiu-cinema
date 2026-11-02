/**
 * The Settings slider is linear, ears are not: at 10 % a linear gain is still only ~20 dB down, and trailers are mastered loud, so a
 * slider "almost at zero" stayed loud. A square-law taper (-40 dB at 10 %, -20 dB at 30 %) with 0.8 headroom puts the default 60 %
 * at about -11 dB and the bottom of the slider close to silence. 0 is exactly silent.
 */
export const previewGain = (volume: number): number => 0.8 * Math.pow(Math.max(0, Math.min(100, volume)) / 100, 2);

/** The main player's slider: gentler than the preview taper (full level stays full), but still perceptual — 50 % is about -9 dB, 20 % about -21 dB. */
export const playerGain = (volume: number): number => Math.pow(Math.max(0, Math.min(100, volume)) / 100, 1.5);
