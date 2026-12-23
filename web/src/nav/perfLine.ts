// The navigation measurement in words (Settings > About > Device details). Its own file: only Settings needs it, so it stays out of the first load.
import { perfSnapshot } from './perfProbe';

export function perfLine(): string {
  const s = perfSnapshot();
  if (!s.frames) return 'no navigation measured yet (hold an arrow key on Home, then come back here)';
  return `${s.frames} frames, p50 ${s.p50} ms, p95 ${s.p95} ms, worst ${s.max} ms, ${s.slow} over 33 ms; ${s.long} long tasks (worst ${s.longMax} ms); key to picture p95 ${s.keyToPaintP95} ms over ${s.keys} keys`;
}
