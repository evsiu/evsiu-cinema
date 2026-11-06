// Preview volume: previews (hero / title-page / tile trailers) default to the level the person's own content plays at.
// One shared persisted value: the player's saved volume (localStorage `evsiu.cinema.player.volume` = { v, muted }, mirrored to
// the profile settings playerVolume / playerMuted). Pure, so the player, the previews and the tests agree (tests/unit/art-volume.test.ts).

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

/** the playback volume: this device's saved value first, else the profile setting, else 100 (the player's own default) */
export function playbackVolume(stored: unknown, profile: { playerVolume?: number; playerMuted?: boolean } = {}): PlaybackVolume {
  const s = stored as { v?: unknown; muted?: unknown } | null | undefined;
  const v = num(s?.v);
  if (s && typeof s === 'object' && v !== undefined) return { v: clamp(v), muted: !!s.muted };
  return { v: clamp(num(profile.playerVolume) ?? 100), muted: !!profile.playerMuted };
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
