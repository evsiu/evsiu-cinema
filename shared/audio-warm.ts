/**
 * Audio switch without a wait (10 Dec 2026): the server makes each other language of an HLS session on demand
 * (server/src/playback/audiohls.ts), and a first switch waited ~4 s for that. When the audio menu opens, the player asks the server
 * to start every OTHER language at the playhead (`?warm=1`, answered at once with 204), so it is running by the time one is
 * picked. Never the language playing now (a second request on its track would restart its job and stall the sound). Only the
 * server's own sidecar master ('.../evsiu/master.m3u8'). The Fire TV app has the same rule (core/AudioWarm.kt).
 */
export const WARM_SEG_SEC = 3.84;
export const WARM_MAX = 3;

export function audioWarmUrls(masterUrl: string, offered: readonly number[], playing: number | null | undefined, positionSec: number): string[] {
  if (playing === null || playing === undefined) return [];
  const path = masterUrl.split('?')[0];
  if (!path.endsWith('/evsiu/master.m3u8')) return [];
  const base = path.slice(0, -'master.m3u8'.length);
  const seg = Math.floor(Math.max(0, positionSec) / WARM_SEG_SEC);
  return [...new Set(offered)].filter((i) => i !== playing && i >= 0).slice(0, WARM_MAX).map((i) => `${base}a/${i}/${seg}.m4s?warm=1`);
}
