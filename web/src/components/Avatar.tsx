// A profile's picture — ONE component everywhere (picker, sidebar / top-bar corner, settings, manage profiles,
// invites, re-sign-in sheet): an uploaded photo (the Jellyfin user image), else the profile's avatar (round 11:
// Microsoft Fluent Emoji 3D, shared/avatar-catalog.json) drawn as a Netflix-style tile — the emoji at 70 % on its
// radial gradient, rounded-square. Legacy ids (art-glass motifs, round-9 library avatars) resolve to a stable Fluent
// avatar (shared/avatars.ts resolveAvatarId).
import { memo } from 'react';
import { avatarBackground, avatarEntry, resolveAvatarId } from '../../../shared/avatars';
import type { Profile } from '../../../shared/types';
import { avatarSrc } from '../art/avatarSrc';

export const AvatarTile = memo(function AvatarTile({ id, className = '', label, lazy }: { id: string; className?: string; label?: string; /** off-screen in a long grid */ lazy?: boolean; deferred?: boolean }) {
  const e = avatarEntry(id) ?? avatarEntry(resolveAvatarId(id, id))!;
  // the tile (its size comes from the caller's class) carries the gradient; the emoji sits at 70 % in the middle
  // (an inset, not padding: a percentage padding would follow the parent's width, not the tile's)
  return (
    <span className={`avatar-tile avatar-fluent ${className}`} style={{ background: avatarBackground(e) }} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <img src={avatarSrc(e.file)} alt="" draggable={false} decoding="async" loading={lazy ? 'lazy' : undefined} data-avatar={e.id} />
    </span>
  );
});

/** an uploaded photo's URL with the profile's avatar version (a new photo is never served from an old cache entry) */
function photoUrl(url: string, v: number | undefined): string {
  if (!v || url.startsWith('data:') || url.startsWith('blob:')) return url;
  return `${url}${url.includes('?') ? '&' : '?'}v=${v}`;
}

export function ProfileAvatar({ p, className = '' }: { p: Pick<Profile, 'name' | 'avatar' | 'image' | 'avatarVersion'>; className?: string; deferred?: boolean }) {
  if (p.image?.kind === 'url') return <img className={`avatar-tile avatar-img ${className}`} src={photoUrl(p.image.url, p.avatarVersion)} alt="" draggable={false} data-avatar="upload" />;
  return <AvatarTile id={resolveAvatarId(p.avatar, p.name)} className={className} />;
}
