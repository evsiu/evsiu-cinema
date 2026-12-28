// Which parts of the loader's canvas hold any bubble at all. The shader adds up every ball for every pixel it is asked for, and only
// 7 to 16 % of the canvas is bubble: on a 4K TV box the empty rest took most of the frame. The canvas is cut into GRID x GRID squares and
// only the squares the outline can reach are drawn. Nothing that is visible is left out (tests/unit/swarm-tiles.test.ts compares pixel by pixel).
import type { Ball } from './swarmScenes';

export const GRID = 28;
/** below this many device pixels the whole square is drawn: it costs nothing, and the soft rim is wide against the bubbles */
const MIN_PX = 160;
/** the largest buffer `coverage` fills: one strip (two triangles) per square of a checkerboard */
export const MAX_FLOATS = (GRID * GRID * 12) / 2 + GRID * 12;

/** Writes triangles (clip space, y up) that cover every pixel with some bubble in it into `out`; returns how many vertices. */
export function coverage(balls: Ball[], px: number, whole: boolean, out: Float32Array): number {
  let n = 0;
  const rect = (x0: number, y0: number, x1: number, y1: number) => {
    // unit coords (-0.5..0.5, y down) -> clip space
    const l = x0 * 2, r = x1 * 2, t = -y0 * 2, b = -y1 * 2;
    out.set([l, t, r, t, l, b, l, b, r, t, r, b], n * 2);
    n += 6;
  };
  let small = 1;
  for (const b of balls) if (b.r > 0.0005 && b.r < small) small = b.r;
  // the rim is drawn to about half a pixel outside the line where the field is 1; so far out the field is still above this
  const least = 1 - (2 / Math.max(0.01, small)) * (1.2 / px);
  if (whole || px < MIN_PX || least < 0.3) {
    rect(-0.5, -0.5, 0.5, 0.5);
    return n;
  }
  const half = Math.SQRT1_2 / GRID;
  for (let j = 0; j < GRID; j++) {
    const cy = (j + 0.5) / GRID - 0.5;
    let from = -1;
    for (let i = 0; i <= GRID; i++) {
      let on = false;
      if (i < GRID) {
        const cx = (i + 0.5) / GRID - 0.5;
        let s = 0; // the field can't be stronger than this anywhere in the square
        for (const b of balls) {
          if (b.r <= 0.0005) continue;
          let x = cx - b.x, y = cy - b.y;
          if (b.x2 != null && b.y2 != null) {
            const sx = b.x2 - b.x, sy = b.y2 - b.y, L = sx * sx + sy * sy;
            if (L > 1e-8) {
              const u = Math.max(0, Math.min(1, (x * sx + y * sy) / L));
              x -= u * sx;
              y -= u * sy;
            }
          }
          const d = Math.max(0, Math.sqrt(x * x + y * y) - half);
          s += (b.r * b.r) / (d * d + 0.0001);
          if (s >= least) break;
        }
        on = s >= least;
      }
      if (on && from < 0) from = i;
      else if (!on && from >= 0) {
        rect(from / GRID - 0.5, j / GRID - 0.5, i / GRID - 0.5, (j + 1) / GRID - 0.5);
        from = -1;
      }
    }
  }
  return n;
}
