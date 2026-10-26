// A profile's picture — ONE component everywhere (picker, sidebar / top-bar corner, settings, manage profiles,
// invites, re-sign-in sheet): an uploaded photo (the Jellyfin user image), else the profile's avatar (round 20: a title's
// TMDB poster from shared/avatar-catalog.json, filling a rounded square — the way streaming apps do it). The tile's
// gradient and the title's initials sit underneath, so a poster that is slow, missing or offline never leaves a hole.
import { memo, useState } from 'react';
import { avatarArtPath, avatarBackground, avatarEntry, avatarInitials, resolveAvatarId } from '../../../shared/avatars';
import type { Profile } from '../../../shared/types';

const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined)?.replace(/\/$/, '') ?? '';

export const AvatarTile = memo(function AvatarTile({ id, className = '', label, lazy }: { id: string; className?: string; label?: string; /** off-screen in a long grid */ lazy?: boolean; deferred?: boolean }) {
  const e = avatarEntry(id) ?? avatarEntry(resolveAvatarId(id, id))!;
  const [failed, setFailed] = useState(false);
  return (
    <span data-avatar={e.id} className={`avatar-tile avatar-poster ${className}`} style={{ background: avatarBackground(e) }} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <span className="avatar-initials" aria-hidden="true">{avatarInitials(e.label)}</span>
      {!failed && <img src={`${API_BASE}${avatarArtPath(e)}`} alt="" draggable={false} decoding="async" loading={lazy ? 'lazy' : undefined} onError={() => setFailed(true)} />}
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
