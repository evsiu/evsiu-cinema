// A profile's picture — ONE component everywhere (picker, top-bar corner, settings, manage profiles, invites, re-sign-in sheet):
// an uploaded photo (the Jellyfin user image), else the profile's avatar — one of the ready-made Fun Emoji faces (DiceBear, CC BY 4.0).
import { memo, useEffect, useState } from 'react';
import { avatarBackground, avatarEntry, avatarFaceSvgSync, loadAvatarFace, resolveAvatarId } from '../../../shared/avatars';
import type { Profile } from '../../../shared/types';

export const AvatarTile = memo(function AvatarTile({ id, className = '', label }: { id: string; className?: string; label?: string; /** off-screen in a long grid */ lazy?: boolean; deferred?: boolean }) {
  const e = avatarEntry(id) ?? avatarEntry(resolveAvatarId(id, id))!;
  const [svg, setSvg] = useState<string | undefined>(() => avatarFaceSvgSync(e));
  useEffect(() => {
    let live = true;
    const hit = avatarFaceSvgSync(e);
    if (hit) setSvg(hit);
    else void loadAvatarFace(e).then((v) => live && setSvg(v)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [e.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <span data-avatar={e.id} className={`avatar-tile avatar-poster ${className}`} style={{ background: avatarBackground(e) }} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <span className="avatar-face" aria-hidden="true" dangerouslySetInnerHTML={{ __html: svg ?? '' }} />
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
