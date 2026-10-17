// A profile's picture — ONE component everywhere (picker, sidebar / top-bar corner, settings, manage profiles,
// invites, player): an uploaded image (Jellyfin user image), else the profile's library avatar (round 9: DiceBear /
// Boring Avatars, "<style>:<seed>", rendered locally in a lazy chunk and cached). Legacy art-glass ids map to a stable
// library default (shared/avatars.ts libraryAvatarFor).
import { memo, useEffect, useState } from 'react';
import { libraryAvatarFor } from '../../../shared/avatars';
import type { Profile } from '../../../shared/types';
import { load, save } from '../data/store';

const mem = new Map<string, string>();
const subs = new Map<string, Set<(u: string) => void>>();
let lib: Promise<typeof import('../art/libraryAvatars')> | null = null;

/** the cached data URL for an avatar id, if it has been drawn before (memory, then this browser's storage) */
export function cachedAvatar(id: string): string | undefined {
  let u = mem.get(id);
  if (!u) {
    u = load<string | null>(`avatar.v1.${id}`, null) ?? undefined;
    if (u) mem.set(id, u);
  }
  return u;
}

export function drawAvatar(id: string): Promise<string> {
  const hit = cachedAvatar(id);
  if (hit) return Promise.resolve(hit);
  lib ??= import('../art/libraryAvatars');
  return lib.then(async (m) => {
    const u = await m.renderLibraryAvatar(id);
    mem.set(id, u);
    try {
      save(`avatar.v1.${id}`, u);
    } catch {
      /* storage full: memory only */
    }
    subs.get(id)?.forEach((f) => f(u));
    return u;
  });
}

/** a neutral disc while the avatar chunk loads the first time */
const PLACEHOLDER = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#24252d"/></svg>')}`;

const idle = (f: () => void) => ((window as unknown as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => void }).requestIdleCallback ?? ((g: () => void) => setTimeout(g, 300)))(f, { timeout: 3000 });

/** `deferred`: not on the first screen's critical path (sidebar / top bar corner) — drawn at idle when not cached yet */
export const AvatarTile = memo(function AvatarTile({ id, className = '', label, deferred }: { id: string; theme?: 'night' | 'day'; className?: string; label?: string; deferred?: boolean }) {
  const [src, setSrc] = useState(() => cachedAvatar(id));
  useEffect(() => {
    const c = cachedAvatar(id);
    setSrc(c);
    if (c) return;
    let alive = true;
    const draw = () => void drawAvatar(id).then((u) => alive && setSrc(u));
    if (deferred) idle(draw);
    else draw();
    return () => {
      alive = false;
    };
  }, [id, deferred]);
  return <img className={`avatar-tile ${className}`} src={src ?? PLACEHOLDER} alt={label ?? ''} draggable={false} decoding="async" data-avatar={id} />;
});

export function ProfileAvatar({ p, className = '', deferred }: { p: Pick<Profile, 'name' | 'avatar' | 'image'>; className?: string; deferred?: boolean }) {
  if (p.image?.kind === 'url') return <img className={`avatar-tile avatar-img ${className}`} src={p.image.url} alt="" draggable={false} data-avatar="upload" />;
  return <AvatarTile id={libraryAvatarFor(p.avatar, p.name)} className={className} deferred={deferred} />;
}

/** kept for callers that only need the theme (the library art is the same by day and by night) */
export function useAvatarTheme(): 'night' | 'day' {
  return 'night';
}
