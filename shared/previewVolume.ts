// Preview volume: previews (hero / title-page / tile trailers) default to the level the person's own content plays at.
// One shared persisted value: the player's saved volume (localStorage `evsiu.cinema.player.volume` = { v, muted }, this device only). Pure, so the player, the previews and the tests agree (tests/unit/art-volume.test.ts).

/** the key (under the app's localStorage prefix, data/store.ts) the player writes its volume to and the previews read */
export const PLAYER_VOLUME_KEY = 'player.volume';

export interface PlaybackVolume {
  /** 0-100, the player slider's position */
  v: number;
  muted: boolean;
}

export type PreviewVolumeMode = 'match' | 'custom';

const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));
const num = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);

/**
 * The playback volume: this device's saved value, else 100 (the player's own default). `slider` false = a phone, tablet or TV, which
 * has no in-app level: always 100 (its own volume is the knob). The profile's old playerVolume is not read: a level is per device.
 */
export function playbackVolume(stored: unknown, slider = true): PlaybackVolume {
  if (!slider) return { v: 100, muted: false };
  const s = stored as { v?: unknown; muted?: unknown } | null | undefined;
  const v = num(s?.v);
  if (s && typeof s === 'object' && v !== undefined) return { v: clamp(v), muted: !!s.muted };
  return { v: 100, muted: false };
}

/**
 * The slider position (0-100) a preview plays at, to be turned into a level by previewLevel() (the same taper the player uses).
 *  - match (default): exactly the playback volume; 0 while playback is muted
 *  - custom: the person's own preview level, never above the playback volume (a muted player does not silence a custom choice)
 */
export function resolvePreviewVolume(mode: PreviewVolumeMode | undefined, custom: number | undefined, playback: PlaybackVolume): number {
  if (mode === 'custom') return Math.min(clamp(num(custom) ?? 60), playback.v);
  return playback.muted ? 0 : playback.v;
}
