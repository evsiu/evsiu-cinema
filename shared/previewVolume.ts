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

/** the preview level chosen on one device (localStorage, per profile) */
export interface OwnPreviewVolume {
  mode: PreviewVolumeMode;
  v: number;
}
type PreviewSettings = { previewVolume: number; previewVolumeMode: PreviewVolumeMode };

export const previewVolumeKey = (profileId: string | undefined): string => `preview.volume.${profileId ?? ''}`;

/**
 * The settings as this device uses them. The preview level belongs to the device, like the player's: a level dragged to 26 % on a
 * computer used to follow the profile to the TV and play every banner trailer there 17 dB down (Edison, 23 Dec). A device that never
 * chose one keeps the profile's older value where there is a slider (that is where it was set), and plays at full where there is none.
 */
export function withOwnPreviewVolume<S extends PreviewSettings>(s: S, own: OwnPreviewVolume | null, slider: boolean): S {
  if (own) return { ...s, previewVolumeMode: own.mode, previewVolume: own.v };
  // (60: where "Custom" starts on a TV, not the computer's old level)
  return slider ? s : { ...s, previewVolumeMode: 'match', previewVolume: 60 };
}

/** A settings change made here: what is new for this device's own level (null = untouched) and the copy that goes to the profile, whose level stays as it was. */
export function splitPreviewVolume<S extends PreviewSettings>(next: S, shown: S, profile: S): { own: OwnPreviewVolume | null; shared: S } {
  const touched = next.previewVolumeMode !== shown.previewVolumeMode || next.previewVolume !== shown.previewVolume;
  return {
    own: touched ? { mode: next.previewVolumeMode, v: next.previewVolume } : null,
    shared: { ...next, previewVolumeMode: profile.previewVolumeMode, previewVolume: profile.previewVolume },
  };
}

/** Autoplay previews and Preview sound as chosen on one TV (localStorage, per profile); a key left out was never chosen there */
export type OwnPreviewSwitches = Partial<PreviewSwitches>;
type PreviewSwitches = { autoplayPreviews: boolean; previewSound: boolean };
const SWITCHES = ['autoplayPreviews', 'previewSound'] as const;

export const previewSwitchesKey = (profileId: string | undefined): string => `preview.on.${profileId ?? ''}`;

/**
 * On a TV previews play, with sound, until someone turns them off on that TV: turning them off on a computer or phone used to switch
 * them off on every TV of the profile too (Edison, 28 Dec). Computers, phones and tablets keep sharing the profile's switches.
 */
export function withOwnPreviewSwitches<S extends PreviewSwitches>(s: S, own: OwnPreviewSwitches | null, tv: boolean): S {
  return tv ? { ...s, autoplayPreviews: own?.autoplayPreviews ?? true, previewSound: own?.previewSound ?? true } : s;
}

/** A settings change made here: the TV's own switches when one was touched (null = untouched), and the copy that goes to the profile, whose switches a TV leaves alone. */
export function splitPreviewSwitches<S extends PreviewSwitches>(next: S, shown: S, profile: S, own: OwnPreviewSwitches | null, tv: boolean): { own: OwnPreviewSwitches | null; shared: S } {
  if (!tv) return { own: null, shared: next };
  const touched = SWITCHES.filter((k) => next[k] !== shown[k]);
  return {
    own: touched.length ? { ...own, ...Object.fromEntries(touched.map((k) => [k, next[k]])) } : null,
    shared: { ...next, autoplayPreviews: profile.autoplayPreviews, previewSound: profile.previewSound },
  };
}
