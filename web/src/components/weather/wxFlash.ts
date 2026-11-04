/**
 * Storm lightning timing, shared by the GLSL shader (renderer A) and the Canvas2D twin (renderer C).
 *
 * Photosensitivity: at most 2 pulses per 8 s loop, never 3 or more flashes in any one second (the WCAG 2.3.1 / Harding ceiling),
 * each pulse a single smooth rise and decay (no flicker term). Only the Full tier animates it: Lite, Off and
 * prefers-reduced-motion get no flash at all (the bolt shows as a still shape on the static frame).
 */
export const FLASH = {
  /** pulse start times as a fraction of the 8 s loop */
  at: [0.27, 0.69] as const,
  /** rise time (loop fraction): 0.006 = 48 ms */
  rise: 0.006,
  /** exponential decay rate per loop fraction: 45 = time constant 178 ms */
  decay: 45,
  /** strength of the full-frame wash, 0..1 */
  wash: 0.2,
};

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** one pulse, `ph` and `c` in loop fractions */
export function flashPulse(c: number, ph: number): number {
  const d = ph - c;
  return d < 0 ? 0 : smooth(0, FLASH.rise, d) * Math.exp(-d * FLASH.decay);
}

/** flash envelope at loop phase `ph` (0..1), 0..~0.76 */
export function flashEnv(ph: number): number {
  return Math.max(flashPulse(FLASH.at[0], ph), flashPulse(FLASH.at[1], ph));
}

/** the same two functions in GLSL, built from the constants above so the shader cannot drift from the tested curve */
export const FLASH_GLSL = [
  `float flash(float c){float d=ph-c;if(d<0.)return 0.;return smoothstep(0.,${FLASH.rise.toFixed(4)},d)*exp(-d*${FLASH.decay.toFixed(1)});}`,
  `float boltEnv(){float e=max(flash(${FLASH.at[0].toFixed(2)}),flash(${FLASH.at[1].toFixed(2)}));return u_c.z>.5?.85:(u_c.y>.5?e:0.);}`,
];

/** the flash runs only on the Full tier of a live (not still) frame */
export function flashAllowed(tier: 'full' | 'lite' | 'off', reducedMotion: boolean): boolean {
  return tier === 'full' && !reducedMotion;
}

/**
 * Count flashes in an envelope sampled over `seconds` of a looping scene: a flash is a rising crossing of `level`.
 * Returns the total and the worst count inside any sliding 1 s window.
 */
export function countFlashes(sample: (tSec: number) => number, seconds: number, step = 0.005, level = 0.1): { total: number; perSecondMax: number; per8sMax: number } {
  const edges: number[] = [];
  let prev = sample(0) > level;
  for (let t = step; t <= seconds; t += step) {
    const on = sample(t) > level;
    if (on && !prev) edges.push(t);
    prev = on;
  }
  const worst = (win: number): number => {
    let m = 0;
    for (let i = 0; i < edges.length; i++) {
      let n = 0;
      for (let j = i; j < edges.length && edges[j] - edges[i] < win - step; j++) n++;
      m = Math.max(m, n);
    }
    return m;
  };
  return { total: edges.length, perSecondMax: worst(1), per8sMax: worst(8) };
}
